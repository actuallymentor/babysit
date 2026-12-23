import { createHash, randomBytes } from 'crypto'
import { existsSync, mkdirSync, readFileSync, renameSync, rmSync } from 'fs'
import { join } from 'path'

import { ARTIFACTS_DIR } from '../utils/paths.js'
import { write_atomic_json } from '../web_bridge/files.js'
import { ARTIFACT_ID, LINK_LOCK } from '../web_bridge/protocol.js'
import { mutate_json_store, read_json_store } from '../web_host/json_store.js'
import { create_tree_writer } from './tree.js'

/**
 * Artifacts: pages and files an agent publishes with `babysit artifact`.
 * Host-only stores (never mounted):
 *
 *   artifacts/index.json         { rev, artifacts: [artifact], public: [link], locked: [link] }
 *   artifacts/answers/<id>.json  { id, status: submitted, payload, submitted_at }
 *
 *   artifact: { id, thread_id, babysit_id, agent, title, kind, entry, files: [{ path, size }],
 *               bytes, version, created_at, ask_id, repo_key, source }
 *   link:     { public_id, artifact_id, thread_id, title, kind, entry, files, bytes, version,
 *               created_at, expires_at, lock? }
 *
 * Links behind a password (`lock`, link_lock.js) sit in `locked` on disk only:
 * a dispatcher from before passwords reads just `public`, so it can't publish
 * them as open ones. Everyone here sees one `public` list.
 *
 * The files live in the web bridge state (read-only for the companion):
 * state/artifacts/<id>/ (private) and state/public/<public_id>/ (a frozen
 * copy). Both are written to a `.tmp-<id>` sibling and renamed into place,
 * so the companion never sees a half-written tree.
 */

const empty = () => ( { artifacts: [], public: [] } )
const index_path = root => join( root, `index.json` )
const answers_path = ( id, root ) => join( root, `answers`, `${ id }.json` )

/** The fixed text the agent hears when answers arrive. Never page-controlled. */
// Host-wide quota. Every artifact's file list rides in the one published
// index the companion reads, so unbounded publishing would push it past its
// size cap and take every artifact (and public link) offline. Refuse instead.
export const ARTIFACT_QUOTA = { artifacts: 300, files: 20_000, bytes: 2 * 1_024 ** 3, index_bytes: 8 * 1_024 ** 2 }

/**
 * Serialized size of what the publisher will ship (file lists dominate;
 * public links repeat theirs). Half the companion's 16 MiB cap, for headroom.
 * @param {Object[]} artifacts - Index artifacts
 * @param {Object[]} links - Index public links
 * @returns {boolean} Within budget
 */
export const index_fits = ( artifacts, links ) => Buffer.byteLength( JSON.stringify( { artifacts, public: links } ) ) <= ARTIFACT_QUOTA.index_bytes

export const answers_pointer = id => `Decisions answered. Run: babysit artifact answers ${ id }`

/** @returns {string} A fresh 128-bit hex id (artifact or public link) */
export const new_artifact_id = () => randomBytes( 16 ).toString( `hex` )

// On disk → in memory: one list. A broken lock drops its link: never read it as an open one
const join_links = ( { locked, ...document } ) => {
    const behind_lock = ( locked || [] ).filter( link => LINK_LOCK.test( link?.lock || `` ) )
    // Broken locks count too: a link in both lists must not fall back to its open entry
    const ids = new Set( ( locked || [] ).map( link => link?.public_id ) )
    const open = ( document.public || [] ).filter( link => !ids.has( link.public_id ) && ( link.lock === undefined || LINK_LOCK.test( link.lock ) ) )
    return { ...document, artifacts: document.artifacts || [], public: [ ...open, ...behind_lock ] }
}

// In memory → on disk
const split_links = document => ( {
    ...document,
    public: document.public.filter( link => !link.lock ),
    locked: document.public.filter( link => link.lock ),
} )

/**
 * @param {Object} [options] - `{ root }`
 * @returns {{ artifacts: Object[], public: Object[] }}
 */
export const read_artifact_index = ( { root = ARTIFACTS_DIR } = {} ) => {
    return join_links( read_json_store( index_path( root ), empty ) )
}

/**
 * Mutate the index under its lock.
 * @param {Function} mutate - ( document ) => document | undefined
 * @param {Object} [options] - `{ root }`
 * @returns {Object} The new document
 */
export const mutate_artifact_index = ( mutate, { root = ARTIFACTS_DIR } = {} ) => join_links( mutate_json_store( index_path( root ), stored => {
    const document = join_links( stored )
    return split_links( mutate( document ) ?? document )
}, { fallback: empty } ) )

/**
 * Submitted answers of one artifact, or null.
 * @param {string} id - Artifact id
 * @param {Object} [options] - `{ root }`
 * @returns {Object|null}
 */
export const read_answers = ( id, { root = ARTIFACTS_DIR } = {} ) => {
    if( !ARTIFACT_ID.test( id || `` ) ) return null
    try {
        return JSON.parse( readFileSync( answers_path( id, root ), `utf8` ) )
    } catch {
        return null
    }
}

/**
 * Store (overwrite) an artifact's answers.
 * @param {string} id - Artifact id
 * @param {Object} answers - `{ status, payload, submitted_at }`
 * @param {Object} [options] - `{ root }`
 */
export const write_answers = ( id, answers, { root = ARTIFACTS_DIR } = {} ) => {
    if( !ARTIFACT_ID.test( id || `` ) ) throw new Error( `Invalid artifact id` )
    mkdirSync( join( root, `answers` ), { recursive: true, mode: 0o700 } )
    write_atomic_json( answers_path( id, root ), { id, ...answers } )
}

/** Forget an artifact's answers (delete / republish). */
export const remove_answers = ( id, { root = ARTIFACTS_DIR } = {} ) => {
    if( ARTIFACT_ID.test( id || `` ) ) rmSync( answers_path( id, root ), { force: true } )
}

/**
 * The artifact version: sha256 of the sorted manifest
 * `<path>\0<size>\0<sha256(file)>\n`, so a public copy can be bound to
 * exactly what the person reviewed.
 * @param {Object[]} files - `{ path, size, sha256 }`
 * @returns {string} 64 hex
 */
export const manifest_version = files => createHash( `sha256` )
    .update( [ ...files ].sort( ( a, b ) => a.path < b.path ? -1 : a.path > b.path ? 1 : 0 ).map( file => `${ file.path }\0${ file.size }\0${ file.sha256 }\n` ).join( `` ) )
    .digest( `hex` )

/**
 * What the web opens by default.
 *   page = a single .html file, site = a folder with a top-level index.html,
 *   file = anything else. A folder without index.html is a `file` artifact
 *   whose entry is its first file (sorted); the web lists every file.
 * @param {'file'|'dir'} root_type - What the source was
 * @param {Object[]} files - Sorted `{ path }`
 * @returns {{ kind: 'page'|'site'|'file', entry: string }}
 */
export const classify = ( root_type, files ) => {
    if( root_type === `file` ) return { kind: /\.html$/i.test( files[0].path ) ? `page` : `file`, entry: files[0].path }
    if( files.some( file => file.path === `index.html` ) ) return { kind: `site`, entry: `index.html` }
    return { kind: `file`, entry: files[0].path }
}

/**
 * Fill a fresh tree and move it into place as `<parent>/<id>/`.
 * @param {string} parent - state/artifacts or state/public
 * @param {string} id - New id
 * @param {Function} fill - async ( writer ) => 'file'|'dir'
 * @returns {Promise<{ root_type: string, files: Object[], bytes: number, version: string, directory: string }>}
 */
export const stage_tree = async ( parent, id, fill ) => {

    if( !ARTIFACT_ID.test( id ) ) throw new Error( `Invalid artifact id` )
    mkdirSync( parent, { recursive: true, mode: 0o700 } )
    const staging = join( parent, `.tmp-${ id }` )
    const directory = join( parent, id )
    mkdirSync( staging, { mode: 0o700 } )

    try {
        const writer = create_tree_writer( staging )
        const root_type = await fill( writer )
        const { files, bytes } = writer.result()
        if( !files.length ) throw new Error( `Nothing to publish: the folder is empty` )
        renameSync( staging, directory )
        return { root_type, files, bytes, version: manifest_version( files ), directory }
    } catch ( error ) {
        rmSync( staging, { recursive: true, force: true } )
        throw error
    }

}

/** Remove `<parent>/<id>/` (strict id: never a path from a request). */
export const remove_tree = ( parent, id ) => {
    if( ARTIFACT_ID.test( id || `` ) && existsSync( parent ) ) rmSync( join( parent, id ), { recursive: true, force: true } )
}
