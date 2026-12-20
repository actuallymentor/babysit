import { DEVICE_NAMES } from '../devices/kinds.js'
import { is_host_session } from '../sessions/store.js'

/**
 * Who may message whom over `babysit threads`. A message makes the target
 * act, so it may only flow to a launch with no more access than the sender:
 *
 *   target runs on the host           → sender runs on the host
 *   target has `docker` (host daemon) → sender runs on the host or has `docker`
 *   target holds a device (adb, ios…) → sender runs on the host or holds that device
 *   target reads every transcript     → sender runs on the host or has `read-transcripts`
 *   target binds named host mounts    → sender runs on the host or binds every one of those folders,
 *                                       writable where the target's is (folder ids, not names,
 *                                       since a person may redefine a name)
 *   target runs YOLO                  → sender runs YOLO
 *
 * YOLO is the `yolo` modifier or an approval bypass passed straight to the
 * agent (`approval_bypass`, set at launch from the raw passthrough). A legacy
 * target record from before that field, whose launch args could not all be
 * replayed, may have bypassed approvals: it counts as YOLO (fail closed).
 *
 * Checked at send (target's latest record) and again at delivery (the launch
 * that would type it), so a target relaunched with more access in between
 * never receives it.
 */

/**
 * Whether a record's agent may run without approvals from its passthrough.
 * Only literal `true` counts; `{ legacy_fail_closed }` also counts a record
 * from before the field whose launch args could not all be replayed.
 * @param {Object|null} record - Stored session record
 * @param {Object} [options]
 * @param {boolean} [options.legacy_fail_closed=false] - Read a pre-field record the safe way for a receiver
 * @returns {boolean}
 */
export const stored_approval_bypass = ( record, { legacy_fail_closed = false } = {} ) => {

    if( record?.approval_bypass === true ) return true

    // Before approval_bypass existed an unknown passthrough flag may have been one
    const legacy = Boolean( record ) && !Object.hasOwn( record, `approval_bypass` )
    return legacy_fail_closed && legacy && record.launch_spec?.unsupported === true

}

// Named mount grants: `{ id, readonly }` per bound folder. An unclear access level
// reads as less for a sender and as more for a target (both fail closed)
const grants_of = ( record, target ) => {
    const listed = Array.isArray( record?.mount_grants ) ? record.mount_grants : []
    const grants = listed.filter( grant => typeof grant?.id === `string` ).map( ( { id, readonly } ) => ( { id, readonly: target ? readonly === true : readonly !== false } ) )
    // A target that names mounts its grants don't account for holds one nobody matches;
    // so does one waiting on a share that was down (its next start binds it)
    const named = Math.max( ...[ record?.mounts, record?.mounts_wanted ].map( list => Array.isArray( list ) ? list.length : 0 ) )
    const unaccounted = target && named > grants.length
    return unaccounted ? [ ...grants, { id: `\0unknown`, readonly: false } ] : grants
}

// YOLO: the modifier or a passthrough approval bypass
const runs_yolo = ( record, legacy_fail_closed ) => Boolean( record?.modifiers?.includes( `yolo` ) )
    || stored_approval_bypass( record, { legacy_fail_closed } )

/**
 * The access a session record grants, as plain booleans. As a sender's stamp
 * it never counts an unknown field as access; `{ target: true }` reads a legacy
 * record the safe way round for the receiving side.
 * @param {Object|null} record - Stored session record
 * @param {Object} [options]
 * @param {boolean} [options.target=false] - Reading the receiving side (legacy records fail closed)
 * @returns {{ host: boolean, docker: boolean, transcripts: boolean, yolo: boolean, mounts: { id: string, readonly: boolean }[], adb: boolean, ios: boolean, mac: boolean, windows: boolean }}
 */
export const privilege_of = ( record, { target = false } = {} ) => ( {
    host: is_host_session( record ),
    docker: Boolean( record?.modifiers?.includes( `docker` ) ),
    transcripts: Boolean( record?.modifiers?.includes( `read-transcripts` ) ),
    yolo: runs_yolo( record, target ),
    mounts: grants_of( record, target ),
    ...Object.fromEntries( DEVICE_NAMES.map( name => [ name, Boolean( record?.modifiers?.includes( name ) ) ] ) ),
} )

/**
 * The first access the target has and the sender lacks.
 * @param {Object|undefined} sender_priv - privilege_of( sender ); missing (pre-stamp items) means none
 * @param {Object|null} target_record - Target session record
 * @returns {'host'|'docker'|'adb'|'ios'|'mac'|'windows'|'transcripts'|'mounts'|'yolo'|null} null when the message may go
 */
export const message_refusal = ( sender_priv, target_record ) => {

    // Only literal `true` counts: a malformed stamp grants nothing
    const holds = key => sender_priv?.[ key ] === true
    const target = privilege_of( target_record, { target: true } )

    if( target.host && !holds( `host` ) ) return `host`
    if( target.docker && !holds( `host` ) && !holds( `docker` ) ) return `docker`

    // A device reaches real hardware or remote machines: the host or the same device only
    const device = DEVICE_NAMES.find( name => target[ name ] && !holds( `host` ) && !holds( name ) )
    if( device ) return device

    // Every thread's history: a sender without it must not get it read on its behalf
    if( target.transcripts && !holds( `host` ) && !holds( `transcripts` ) ) return `transcripts`

    // Host folders the sender cannot reach (or only read) must not be worked on its behalf
    const sender_mounts = Array.isArray( sender_priv?.mounts ) ? sender_priv.mounts : []
    const covered = grant => sender_mounts.some( held => held?.id === grant.id && ( grant.readonly || held.readonly === false ) )
    if( !holds( `host` ) && !target.mounts.every( covered ) ) return `mounts`

    if( target.yolo && !holds( `yolo` ) ) return `yolo`
    return null

}

/**
 * Whether a sender with this access may message the target.
 * @param {Object|undefined} sender_priv - privilege_of( sender )
 * @param {Object|null} target_record - Target session record
 * @returns {boolean}
 */
export const may_message = ( sender_priv, target_record ) => message_refusal( sender_priv, target_record ) === null
