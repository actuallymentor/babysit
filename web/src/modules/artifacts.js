/**
 * Artifacts: pages and files agents publish, served on `/a/<id>/` (logged-in
 * only) and, once you make one public, a frozen copy on `/p/<public_id>/`.
 * URLs, labels and the host requests the UI sends. Agent text (titles, file
 * names) is only ever rendered as text.
 */
import { confirm, unsnooze } from './actions.js'
import { disk_size } from './format.js'
import { host, toast } from './store.js'

// ── Capability ──────────────────────────────────────────────────────

/** Whether the dispatcher runs artifact requests (older ones publish none). */
export const artifacts_on = fleet => Boolean( fleet?.host_kinds?.includes( `artifact` ) )

// ── URLs ────────────────────────────────────────────────────────────

// Each path segment encoded, the slashes kept
const encode_path = path => path.split( `/` ).map( encodeURIComponent ).join( `/` )

/** The raw page, as the viewer frames it: the server picks the entry. */
export const artifact_url = artifact => `/a/${ artifact.id }/`

/**
 * What a new tab opens. An `--ask` page needs the viewer around it (it hands its
 * answers to the window that frames it), so it gets the viewer as a whole tab.
 */
export const tab_url = artifact => artifact.ask_id ? `/artifact/${ artifact.id }` : artifact_url( artifact )

/** A download of one of its files (`?download` → attachment). */
export const file_url = ( artifact, path ) => `/a/${ artifact.id }/${ encode_path( path ) }?download`

/** A download of the entry file. */
export const download_url = artifact => file_url( artifact, artifact.entry )

/** The public shell anyone with the link can open. */
export const public_url = public_id => `${ location.origin }/p/${ public_id }/`

// ── Labels ──────────────────────────────────────────────────────────

const KIND_LABELS = { page: `Page`, site: `Site`, file: `File` }

/** `Page · 12 KB` */
export const kind_size = artifact => [ KIND_LABELS[ artifact.kind ], disk_size( artifact.bytes ) ].filter( Boolean ).join( ` · ` )

/**
 * The one status chip an artifact earns, or null.
 * @returns {[ string, string ]|null} `[ tone, label ]`
 */
export const artifact_status = artifact => {
    if( artifact.answers === `waiting` ) return [ `wanted`, `Answers wanted` ]
    if( artifact.answers === `submitted` ) return [ `done`, `Submitted` ]
    if( artifact.public_id ) return [ `public`, `Public` ]
    return null
}

/** The live public link of an artifact, and whether it shows an older version. */
export const public_of = ( artifact, links ) => {
    const link = artifact?.public_id ? links.find( candidate => candidate.public_id === artifact.public_id ) : null
    return { link: link || null, outdated: Boolean( link && link.version !== artifact.version ) }
}

// Public expiry choices, as the host's PUBLIC_EXPIRY_MS
export const EXPIRY = [ [ `24h`, `24 hours`, 24 * 3_600_000 ], [ `7d`, `7 days`, 7 * 86_400_000 ], [ `30d`, `30 days`, 30 * 86_400_000 ] ]

/** When a link made now with this expiry stops working (epoch ms). */
export const expires_at = expiry => Date.now() + ( EXPIRY.find( ( [ key ] ) => key === expiry )?.[ 2 ] || 0 )

// ── Actions ─────────────────────────────────────────────────────────

const report = error => toast( error.message, { error: true } )

/** Copy a link; insecure origins have no clipboard, so say the link instead (`secret`: never a password). */
export const copy_link = async ( url, said = `Link copied`, { secret = false } = {} ) => {
    try {
        await navigator.clipboard.writeText( url )
        toast( said )
    } catch {
        toast( secret ? `Could not copy: select the text instead` : `Copy this: ${ url }` )
    }
}

/** Delete after a confirm; resolves true when the request went out. */
export const delete_artifact = async artifact => {
    const sure = await confirm( { title: `Delete "${ artifact.title }"?`, body: `Deletes the files and its answers. Its public link (if any) stops working too.`, action: `Delete`, danger: true } )
    if( !sure ) return false
    await host( `artifact`, { artifact_id: artifact.id, op: `delete` }, `Delete ${ artifact.title }` ).catch( report )
    return true
}

/** Revoke a public link after a confirm. */
export const revoke_link = async link => {
    const sure = await confirm( { title: `Revoke the public link?`, body: `"${ link.title }" stops being reachable by anyone with the link.`, action: `Revoke`, danger: true } )
    if( sure ) await host( `public_link`, { public_id: link.public_id, op: `revoke` }, `Revoke link` ).catch( report )
}

/**
 * Submit what the page saved: shows the exact JSON, then sends that frozen copy.
 * Resubmitting overwrites the earlier answers and tells the agent again.
 * @param {Object} artifact
 * @param {Object} state - The page's latest `babysit:save` state
 * @returns {Promise<boolean>} true once sent; false when cancelled or refused,
 *   so the viewer keeps the answers for a retry
 */
export const submit_answers = async ( artifact, state ) => {

    // Frozen now: later saves from the page can't change what you approved
    const payload = Object.freeze( structuredClone( state ) )
    const again = artifact.answers === `submitted`
    const sure = await confirm( { title: again ? `Update answers?` : `Submit answers?`, body: `The agent receives exactly this:`, code: JSON.stringify( payload, null, 2 ), action: again ? `Update` : `Submit` } )
    if( !sure ) return false

    try {
        await host( `artifact`, { artifact_id: artifact.id, op: `submit`, payload }, again ? `Update answers` : `Submit answers` )
        // An answer that goes through ends a snooze, as a sent message does
        unsnooze( artifact.thread_id )
        return true
    } catch ( error ) {
        report( error )
        return false
    }
}

/**
 * Publish (or refresh) the frozen public copy of the version on screen.
 * A password never waits in the offline outbox, which is plain localStorage.
 */
export const publicize = ( artifact, expiry, { password, keep_password = false, request_id } = {} ) => host( `artifact`, {
    artifact_id: artifact.id, op: `publicize`, version: artifact.version, expiry,
    ...password && { password },
    // Known before sending: a reply can get lost on the way back
    ...request_id && { request_id },
    // "With its current password", or not at all
    ...keep_password && { keep_lock: true },
}, `Make ${ artifact.title } public`, { queue: !password } )

/** Put a live link behind a (new) password; whoever opened it before needs this one. */
export const protect_link = ( link, password ) => host( `public_link`, { public_id: link.public_id, op: `protect`, password }, `Set password`, { queue: false, follow: false } )

// ── Link passwords ──────────────────────────────────────────────────

/** Whether this host puts public links behind passwords (2.65). */
export const passwords_on = fleet => Boolean( fleet?.host_features?.includes( `public_passwords` ) )

/** The link and its password in one paste, for a chat or an email. */
export const link_with_password = ( public_id, password ) => `${ public_url( public_id ) }\nPassword: ${ password }`

// Make public starts with the switch as you last left it, on this device
const WANTS_PASSWORD_KEY = `babysit-link-password`
export const wants_password = () => {
    try {
        return localStorage.getItem( WANTS_PASSWORD_KEY ) === `1`
    } catch {
        return false
    }
}
export const remember_wants_password = on => {
    try {
        localStorage.setItem( WANTS_PASSWORD_KEY, on ? `1` : `0` )
    } catch { /* private mode: off next time */ }
}
