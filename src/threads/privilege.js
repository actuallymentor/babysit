import { is_host_session } from '../sessions/store.js'

/**
 * Who may message whom over `babysit threads`. A message makes the target
 * act, so it may only flow to a launch with no more access than the sender:
 *
 *   target runs on the host           → sender runs on the host
 *   target has `docker` (host daemon) → sender runs on the host or has `docker`
 *   target runs YOLO                  → sender runs YOLO
 *
 * Checked at send (target's latest record) and again at delivery (the launch
 * that would type it), so a target relaunched with more access in between
 * never receives it.
 */

/**
 * The access a session record grants, as plain booleans.
 * @param {Object|null} record - Stored session record
 * @returns {{ host: boolean, docker: boolean, yolo: boolean }}
 */
export const privilege_of = record => ( {
    host: is_host_session( record ),
    docker: Boolean( record?.modifiers?.includes( `docker` ) ),
    yolo: Boolean( record?.modifiers?.includes( `yolo` ) ),
} )

/**
 * The first access the target has and the sender lacks.
 * @param {Object|undefined} sender_priv - privilege_of( sender ); missing (pre-stamp items) means none
 * @param {Object|null} target_record - Target session record
 * @returns {'host'|'docker'|'yolo'|null} null when the message may go
 */
export const message_refusal = ( sender_priv, target_record ) => {

    // Only literal `true` counts: a malformed stamp grants nothing
    const sender = {
        host: sender_priv?.host === true,
        docker: sender_priv?.docker === true,
        yolo: sender_priv?.yolo === true,
    }
    const target = privilege_of( target_record )

    if( target.host && !sender.host ) return `host`
    if( target.docker && !sender.host && !sender.docker ) return `docker`
    if( target.yolo && !sender.yolo ) return `yolo`
    return null

}

/**
 * Whether a sender with this access may message the target.
 * @param {Object|undefined} sender_priv - privilege_of( sender )
 * @param {Object|null} target_record - Target session record
 * @returns {boolean}
 */
export const may_message = ( sender_priv, target_record ) => message_refusal( sender_priv, target_record ) === null
