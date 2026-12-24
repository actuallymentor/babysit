import { realpathSync } from 'fs'
import { join } from 'path'

import { append_journal } from '../threads/journal.js'
import { ARTIFACTS_DIR, THREADS_DIR } from '../utils/paths.js'
import { WEB_BRIDGE_DIR, web_bridge_paths } from '../web_bridge/paths.js'
import { LINK_LOCK, PUBLIC_EXPIRY_MS } from '../web_bridge/protocol.js'
import { log } from '../utils/log.js'
import { read_json_store } from '../web_host/json_store.js'
import { index_fits, mutate_artifact_index, new_artifact_id, read_artifact_index, remove_tree, stage_tree } from './store.js'
import { copy_tree } from './tree.js'

/*
 * Public links: the one place an artifact becomes reachable without a login.
 *
 * Two callers, both acting for the person, never for an agent:
 *   - the web dispatcher (POST /api/host from a write-role cookie session)
 *   - `babysit share` on the host (refused inside a managed session)
 *
 * No control op reaches this module: agents cannot make their own work public.
 */

/** A refusal whose message is safe to show the person. */
export class ShareRefused extends Error {}

const refuse = message => {
    throw new ShareRefused( message )
}

const check_lock = lock => lock === undefined || LINK_LOCK.test( lock ) || refuse( `Invalid link password` )

/** @returns {string} `2026-12-17 09:30 UTC` */
export const date_text = iso => `${ iso.slice( 0, 16 ).replace( `T`, ` ` ) } UTC`

// Filenames that usually hold credentials: worth a second look before sharing
const SECRET_NAMES = [
    /(^|\/)\.env(rc|\.|$)/i, /\.(pem|key|p12|pfx|jks|kdbx|tfstate)$/i, /(^|\/)id_(rsa|ed25519|ecdsa|dsa)$/i,
    /(^|\/)\.?credentials[^/]*$/i, /(^|\/)\.git-credentials$/i, /(^|\/)auth\.json$/i, /(^|\/)\.babysitrc$/i,
    /(^|\/)\.(npmrc|netrc|pgpass)$/i, /(^|\/)kubeconfig$/i, /(^|\/)\.(ssh|aws|gnupg)\//i,
]

/**
 * Files whose names look like secrets.
 * @param {{ path: string }[]} files
 * @returns {string[]} Their paths
 */
export const secret_looking = files => files.map( file => file.path ).filter( path => SECRET_NAMES.some( pattern => pattern.test( path ) ) )

/**
 * Bound helpers over one artifact store + bridge.
 * @param {Object} [options]
 * @param {string} [options.artifacts_root] - Host artifact store
 * @param {string} [options.bridge_dir] - Web bridge (public snapshots live in state/public)
 * @param {string} [options.threads_root] - Journals (share events)
 * @param {Function} [options.now] - Clock seam
 */
export const create_sharing = ( {
    artifacts_root = ARTIFACTS_DIR,
    bridge_dir = WEB_BRIDGE_DIR,
    threads_root = THREADS_DIR,
    now = Date.now,
} = {} ) => {

    const store = { root: artifacts_root }
    const paths = web_bridge_paths( bridge_dir )

    const journal = ( thread_id, text, via ) => {
        try {
            append_journal( thread_id, [ { kind: `event`, text, meta: { type: `share`, via } } ], { root: threads_root } )
        } catch ( error ) {
            log.debug( `Could not journal share on ${ thread_id }: ${ error.message }` )
        }
    }

    const find = id => read_artifact_index( store ).artifacts.find( artifact => artifact.id === id ) || refuse( `That artifact no longer exists` )

    /**
     * Make public: a frozen copy of exactly `version` (what the person
     * reviewed), copied no-follow from the host-owned private tree into a
     * fresh public id. A previous link of the same artifact is replaced, and its
     * password carries over unless a new one is given: an update never opens up a locked link.
     * `keep_lock`: the person was promised that password, so without one to keep, refuse.
     * @param {{ artifact_id: string, version: string, expiry: string, lock?: string, keep_lock?: boolean, via?: string }} request - via: `web` | `cli` (journaled)
     * @returns {Promise<{ link: Object, replaced: Object[] }>}
     */
    const publicize = async ( { artifact_id, version, expiry, lock, keep_lock = false, via = `web` } ) => {

        if( !Object.hasOwn( PUBLIC_EXPIRY_MS, expiry ) ) refuse( `Unsupported expiry; choose ${ Object.keys( PUBLIC_EXPIRY_MS ).join( `, ` ) }` )
        check_lock( lock )

        const artifact = find( artifact_id )
        const stale = () => refuse( `The artifact changed since you reviewed it. Reopen it and try again.` )
        if( artifact.version !== version ) stale()

        const public_id = new_artifact_id()
        // Deleted or pruned since the index was read: refuse, never leak a host path
        const source = ( () => {
            try {
                return realpathSync( join( paths.artifacts, artifact.id ) )
            } catch {
                return refuse( `That artifact no longer exists` )
            }
        } )()
        // Files deleted mid-copy: the same refusal (raw fs errors would carry host paths)
        const copy = await stage_tree( paths.public, public_id, writer => copy_tree( source, writer ) ).catch( error => {
            remove_tree( paths.public, public_id )
            if( error instanceof ShareRefused || ![ `ENOENT`, `ENOTDIR` ].includes( error.code ) ) throw error
            return refuse( `That artifact no longer exists` )
        } )
        if( copy.version !== version ) {
            remove_tree( paths.public, public_id )
            stale()
        }

        const at = now()
        const link = {
            public_id, artifact_id: artifact.id, thread_id: artifact.thread_id,
            title: artifact.title, kind: artifact.kind, entry: artifact.entry, files: artifact.files,
            bytes: artifact.bytes, version: artifact.version,
            created_at: new Date( at ).toISOString(),
            expires_at: new Date( at + PUBLIC_EXPIRY_MS[ expiry ] ).toISOString(),
            ...lock && { lock },
        }

        let replaced = []
        let current = null
        let twin = null
        try {
            mutate_artifact_index( document => {
                // Deleted or republished while copying: publish nothing
                current = document.artifacts.find( item => item.id === artifact.id && item.version === version ) || null
                if( !current ) return
                // Someone (web or another terminal) shared this same version meanwhile: keep their link
                twin = document.public.find( item => item.artifact_id === artifact.id && item.version === version && Date.parse( item.expires_at ) > at ) || null
                // …unless a password is involved: the one shown here would not be theirs
                if( twin && ( keep_lock || twin.lock !== lock ) ) refuse( `Someone just shared this version. Close this and look at its public link.` )
                if( twin ) return
                replaced = document.public.filter( item => item.artifact_id === artifact.id )
                const kept = replaced.find( item => item.lock && Date.parse( item.expires_at ) > at )
                if( keep_lock && !kept ) refuse( `The link with that password is gone. Share this again and choose a new password.` )
                if( kept && !link.lock ) link.lock = kept.lock
                const links = [ ...document.public.filter( item => !replaced.includes( item ) ), link ]
                if( !index_fits( document.artifacts, links ) ) refuse( `Too many public links to add another; revoke some in Settings → Public links (or babysit share revoke)` )
                document.public = links
            }, store )
        } catch ( error ) {
            remove_tree( paths.public, public_id )
            throw error
        }
        if( !current ) {
            remove_tree( paths.public, public_id )
            stale()
        }
        if( twin ) {
            remove_tree( paths.public, public_id )
            return { link: twin, replaced: [] }
        }
        replaced.forEach( item => remove_tree( paths.public, item.public_id ) )

        journal( artifact.thread_id, `Made "${ artifact.title }" public${ link.lock ? ` behind a password` : `` } until ${ date_text( link.expires_at ) }${ via === `cli` ? ` (from the terminal)` : `` }`, via )
        return { link, replaced }

    }

    /**
     * Revoke a public link: index entry and snapshot go at once.
     * @param {string} public_id
     * @param {Object} [options]
     * @param {string} [options.via='web'] - `web` | `cli` (journaled)
     * @returns {Object} The removed link
     */
    const revoke = ( public_id, { via = `web` } = {} ) => {
        let removed = null
        mutate_artifact_index( document => {
            removed = document.public.find( link => link.public_id === public_id ) || null
            document.public = document.public.filter( link => link !== removed )
        }, store )
        if( !removed ) refuse( `That public link no longer exists` )
        remove_tree( paths.public, removed.public_id )
        journal( removed.thread_id, `Revoked public link for "${ removed.title }"${ via === `cli` ? ` (from the terminal)` : `` }`, via )
        return removed
    }

    /**
     * Put a live link behind a (new) password. Same URL; whoever had opened it
     * with an earlier password, or without one, has to enter this one.
     * In force once the publisher has shipped it, not when this returns.
     * @param {{ public_id: string, lock: string, via?: string }} request
     * @returns {Object} The link
     */
    const protect = ( { public_id, lock, via = `web` } ) => {
        check_lock( lock )
        if( !lock ) refuse( `A password is needed` )
        let link = null
        mutate_artifact_index( document => {
            link = document.public.find( item => item.public_id === public_id && Date.parse( item.expires_at ) > now() ) || refuse( `That public link no longer exists` )
            link.lock = lock
        }, store )
        journal( link.thread_id, `Set a password on the public link for "${ link.title }"${ via === `cli` ? ` (from the terminal)` : `` }`, via )
        return link
    }

    /** Whether the web already serves this link behind exactly this lock. */
    const in_force = ( public_id, lock ) => {
        const { links } = read_json_store( join( paths.host, `locked_links.json` ), () => ( {} ) )
        return Array.isArray( links ) && links.some( link => link.public_id === public_id && link.lock === lock )
    }

    return { in_force, protect, publicize, revoke }

}
