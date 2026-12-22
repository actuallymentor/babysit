import { lstatSync, realpathSync } from 'fs'
import { basename, isAbsolute, sep } from 'path'

import { add_ask, dismiss_ask, repo_key_for } from '../asks/store.js'
import { is_admin } from '../users/store.js'
import { copy_from_container } from '../artifacts/container.js'
import { ARTIFACT_QUOTA, classify, index_fits, mutate_artifact_index, new_artifact_id, read_answers, read_artifact_index, remove_answers, remove_tree, stage_tree } from '../artifacts/store.js'
import { copy_tree } from '../artifacts/tree.js'
import { format_bytes } from '../disk.js'
import { control_dir } from '../runtime/host/layout.js'
import { read_private_file } from '../runtime/host/private_fs.js'
import { is_host_session, session_original_workspace, session_workspace } from '../sessions/store.js'
import { append_journal } from '../threads/journal.js'
import { log } from '../utils/log.js'
import { web_bridge_initialized } from '../web_bridge/bridge.js'
import { WEB_BRIDGE_DIR, web_bridge_paths } from '../web_bridge/paths.js'

/**
 * `babysit artifact <path> [--title T] [--ask]` → control op `artifact` → here.
 *
 * Docker sessions: the path is streamed out of the container as the agent's
 * user (tar → strict reader). Host sessions: read directly, but only inside
 * the session's workspace, clone, scratch or control dir, never through a
 * link. Either way the tree lands atomically in state/artifacts/<id>/, the
 * host index records it, and the thread journal gets an `artifact` card.
 * Publishing the same absolute path again in the same thread replaces the
 * previous artifact (new id; the old one, its files and its ask go).
 */

const MAX_ANSWERS_CHARACTERS = 32_000

const plural = ( count, noun ) => `${ count } ${ noun }${ count === 1 ? `` : `s` }`

// An http(s) origin, or null. `strict` (the companion's note): the value must
// already be the exact origin. Otherwise (the host env) URL normalizes case
// and default ports, but nothing beyond the origin may follow: no
// credentials, path, `?` or `#` (href catches even a bare one).
const as_origin = ( value, { strict = false } = {} ) => {
    try {
        const url = new URL( strict ? value : value.trim() )
        if( ![ `https:`, `http:` ].includes( url.protocol ) ) return null
        if( strict ) return url.origin === value ? url.origin : null
        return url.href === `${ url.origin }/` ? url.origin : null
    } catch {
        return null
    }
}

// What the web companion reported in requests/origin.json. It is the less
// trusted side and owns that dir: read through one no-follow, non-blocking
// descriptor (no link, FIFO or device swap after a check), ≤1 KiB, origin only.
const announced_origin = bridge_dir => {
    try {
        const content = read_private_file( web_bridge_paths( bridge_dir ).origin, { max_bytes: 1_024 } )
        return content ? as_origin( JSON.parse( content ).origin, { strict: true } ) : null
    } catch {
        return null
    }
}

/**
 * Where Babysit Web is reachable: the host env when set (an explicit override
 * that fails closed), else what the companion announced.
 * @param {Object} [env=process.env] - Reads BABYSIT_WEB_PUBLIC_ORIGIN
 * @param {string} [bridge_dir=WEB_BRIDGE_DIR] - Web bridge root
 * @returns {string|null} e.g. `https://babysit.example.com`
 */
export const public_origin = ( env = process.env, bridge_dir = WEB_BRIDGE_DIR ) => {

    // A set override decides alone, even when malformed: falling back to the
    // less trusted companion would defeat the point of pinning the domain
    const override = env.BABYSIT_WEB_PUBLIC_ORIGIN
    if( override ) {
        const origin = as_origin( override )
        if( !origin ) log.warn( `Ignoring BABYSIT_WEB_PUBLIC_ORIGIN (${ JSON.stringify( override ).slice( 0, 120 ) }): not a bare http(s) origin; printing relative artifact links` )
        return origin
    }

    return announced_origin( bridge_dir )

}

const inside = ( path, root ) => path === root || path.startsWith( root.endsWith( sep ) ? root : `${ root }${ sep }` )

/**
 * Host mode: resolve the path and require it inside a directory this session
 * owns. A symlink as the path itself is refused (its target is not what the
 * agent named); links inside are refused by the copy.
 * @param {Object} session - Stored session
 * @param {string} path - Absolute path the agent gave
 * @returns {string} Real path to copy from
 */
export const host_source = ( session, path ) => {

    let real
    try {
        if( lstatSync( path ).isSymbolicLink() ) throw new Error( `Refusing to publish ${ path }: it is a symlink` )
        real = realpathSync( path )
    } catch ( error ) {
        if( error.code === `ENOENT` ) throw new Error( `No such file or directory: ${ path }` )
        throw error
    }

    // Restricted host launches (mudbox/sandbox) may only publish from their
    // scratch dir: the monitor reads as you, so it must not reach further
    // than the agent's own sandbox does
    const restricted = typeof session.run_workspace === `string`
    const roots = ( restricted ? [ session.run_workspace ] : [ session_workspace( session ), session_original_workspace( session ) ] )
        .concat( control_dir( session.control_id ) )
        .filter( root => typeof root === `string` && isAbsolute( root ) )
        .flatMap( root => {
            try {
                return [ realpathSync( root ) ]
            } catch {
                return []
            }
        } )
    if( !roots.some( root => inside( real, root ) ) ) throw new Error( restricted
        ? `Refusing to publish ${ path }: this sandboxed session can only publish from its working directory (copy the files there first)`
        : `Refusing to publish ${ path }: only files inside this session's workspace can be published` )

    return real

}

/**
 * @param {Object} session - Stored session (babysit_id, agent, container_id, runtime)
 * @param {Object} options
 * @param {string} options.thread_id - Thread the artifact belongs to
 * @param {Function} [options.on_publish] - ( artifact ) => void, after it was stored
 * @param {string} [options.bridge_dir=WEB_BRIDGE_DIR] - Web bridge root
 * @param {Object} [options.stores] - `{ artifacts: { root }, asks: { root }, threads: { root } }` (tests)
 * @param {Function} [options.spawn_fn] - Process seam for the container copy (tests)
 * @param {Function} [options.now=Date.now] - Clock seam
 * @param {Object} [options.env=process.env] - Reads BABYSIT_WEB_PUBLIC_ORIGIN (else the companion's requests/origin.json)
 * @returns {Function} Control handler: async ( request ) => message
 */
export const create_artifact_handler = ( session, { thread_id, on_publish = () => {}, bridge_dir = WEB_BRIDGE_DIR, stores = {}, spawn_fn, now = Date.now, env = process.env } ) => async request => {

    const source = request?.path
    if( typeof source !== `string` || !isAbsolute( source ) ) throw new Error( `babysit artifact needs an absolute path` )
    const ask = request.value === `ask`
    const title = ( request.text || basename( source ) ).trim().slice( 0, 200 ) || `Artifact`

    // Nothing could serve it: say so instead of filling a bridge nobody reads
    if( !web_bridge_initialized( bridge_dir ) ) throw new Error( `Babysit Web is not set up on this host (babysit web init), so there is nowhere to publish` )

    const { artifacts: private_root } = web_bridge_paths( bridge_dir )
    const id = new_artifact_id()
    const host = is_host_session( session )
    const tree = await stage_tree( private_root, id, writer => host
        ? copy_tree( host_source( session, source ), writer )
        : copy_from_container( { container_id: session.container_id, path: source, writer, ...spawn_fn ? { spawn_fn } : {} } ) )

    const { kind, entry } = classify( tree.root_type, tree.files )
    const created_at = new Date( now() ).toISOString()
    const repo = session_original_workspace( session )
    let ask_id = null

    // Undo on any failure below: no orphan tree on disk, no ask for a page that never landed
    const undo = () => {
        remove_tree( private_root, id )
        if( ask_id && repo ) {
            try {
                dismiss_ask( repo_key_for( repo ), ask_id, stores.asks )
            } catch {
                // Already gone
            }
        }
    }

    try {
        if( ask && kind === `file` ) throw new Error( `--ask needs a page: publish an .html file or a folder with index.html` )
        if( ask ) ask_id = add_ask( { repo, thread_id, babysit_id: session.babysit_id, agent: session.agent, text: `Answer the page: ${ title }`, artifact_id: id, owner: session.owner }, stores.asks ).id
    } catch ( error ) {
        undo()
        throw error
    }

    const artifact = {
        id, thread_id, babysit_id: session.babysit_id, agent: session.agent || null,
        title, kind, entry,
        files: tree.files.map( ( { path, size } ) => ( { path, size } ) ),
        bytes: tree.bytes, version: tree.version, created_at,
        ask_id, repo_key: repo ? repo_key_for( repo ) : null, source,
        // The publishing thread's owner (multi-user; missing = admin)
        ...!is_admin( session.owner ) && { owner: session.owner },
    }

    // Latest only: the same path from the same thread replaces what it published before
    let replaced = []
    try {
        mutate_artifact_index( document => {
            replaced = document.artifacts.filter( item => item.thread_id === thread_id && item.source === source )
            const kept = [ artifact, ...document.artifacts.filter( item => !replaced.includes( item ) ) ]
            const files = kept.reduce( ( total, item ) => total + item.files.length, 0 )
            const bytes = kept.reduce( ( total, item ) => total + item.bytes, 0 )
            if( kept.length > ARTIFACT_QUOTA.artifacts || files > ARTIFACT_QUOTA.files || bytes > ARTIFACT_QUOTA.bytes || !index_fits( kept, document.public ) ) {
                throw new Error( `Artifact storage is full (${ kept.length - 1 } artifacts, ${ format_bytes( bytes - artifact.bytes ) }). Ask the user to delete old ones in Babysit Web, or run babysit prune` )
            }
            document.artifacts = kept
        }, stores.artifacts )
    } catch ( error ) {
        undo()
        throw error
    }

    for( const old of replaced ) {
        remove_tree( private_root, old.id )
        remove_answers( old.id, stores.artifacts )
        if( old.ask_id && old.repo_key ) {
            try {
                dismiss_ask( old.repo_key, old.ask_id, stores.asks )
            } catch {
                // Already answered or dismissed
            }
        }
    }

    try {
        append_journal( thread_id, [ { kind: `artifact`, text: title, source_id: `artifact:${ id }`, at: created_at, meta: { artifact_id: id, kind, entry, bytes: tree.bytes } } ], stores.threads )
    } catch ( error ) {
        log.debug( `Could not journal artifact ${ id }: ${ error.message }` )
    }

    on_publish( artifact )
    log.info( `Artifact ${ id } published for ${ thread_id }: ${ plural( tree.files.length, `file` ) }, ${ tree.bytes } bytes` )

    // Full URL when the domain is known; else a path relative to Babysit Web
    const origin = public_origin( env, bridge_dir )
    return [
        `Published "${ title }" (${ plural( tree.files.length, `file` ) }, ${ format_bytes( tree.bytes ) }). Open it in Babysit Web → this thread → Artifacts.`,
        // An answer page opens in the viewer: on its own it has nothing to submit through
        `Link: ${ origin || `` }${ ask ? `/?artifact=${ id }` : `/a/${ id }/` }`,
        ...replaced.length ? [ `Replaced the previous version of ${ source }.` ] : [],
        ...ask ? [ `Answers: babysit artifact answers ${ id } (you will be told when they arrive)` ] : [],
    ].join( `\n` )

}

/**
 * `babysit artifact answers [id]` → JSON of what the person submitted.
 * Only this thread's artifacts; without an id, its newest --ask page.
 * @param {Object} session - Stored session (unused; symmetry with the other handlers)
 * @param {Object} options - `{ thread_id, stores }`
 * @returns {Function} Control handler
 */
export const create_artifact_answers_handler = ( session, { thread_id, stores = {} } ) => request => {

    const id = request?.value
    const artifacts = read_artifact_index( stores.artifacts ).artifacts.filter( item => item.thread_id === thread_id )
    const artifact = id
        ? artifacts.find( item => item.id === id )
        : artifacts.filter( item => item.ask_id ).sort( ( a, b ) => b.created_at.localeCompare( a.created_at ) )[0]

    if( !artifact ) throw new Error( id ? `No artifact ${ id } in this thread` : `No --ask artifact in this thread yet` )

    const answers = artifact.ask_id ? read_answers( artifact.id, stores.artifacts ) : null
    const submitted = answers?.status === `submitted`
    const body = {
        id: artifact.id,
        title: artifact.title,
        status: !artifact.ask_id ? `none` : submitted ? `submitted` : `waiting`,
        payload: submitted ? answers.payload ?? null : null,
        submitted_at: submitted ? answers.submitted_at || null : null,
    }

    // Pretty when it fits the control result; compact otherwise (payload ≤16 KiB)
    const pretty = JSON.stringify( body, null, 2 )
    return pretty.length <= MAX_ANSWERS_CHARACTERS ? pretty : JSON.stringify( body )

}

