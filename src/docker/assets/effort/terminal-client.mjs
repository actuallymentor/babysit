import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { carries_text, control_store, unconfirmed_message } from './control-store.mjs'

// A message (`ask`, `threads send`) the host did not confirm in time may
// still have been queued: a blind resend could deliver it twice
export const UNCONFIRMED_MESSAGE = unconfirmed_message( `threads` )

const describe = record => {
    if( record.status === `failed` ) throw new Error( record.message )
    if( record.status === `applied` ) return record.message
    return `Pending ${ record.operation } request (${ record.id }): ${ record.message } Timeout: 60s. Check: babysit ${ record.operation === `artifact_answers` ? `artifact` : record.operation } --status ${ record.id }`
}

/**
 * Tell the host monitor about a switch the agent applied itself (Codex over
 * RPC, OpenCode's metadata override), so the web header follows it like a
 * terminal switch. Fire and forget: the switch already happened, and a
 * launch without a control channel (or a full store) only loses the label.
 * @param {{ model?: string, effort?: string }} settings
 */
export const report_settings = ( settings, env = process.env ) => {
    try {
        control_store( { action: `enqueue`, launch_id: env.BABYSIT_CONTROL_ID, id: randomUUID(), operation: `settings`, settings }, env )
    } catch {
        // No control channel: nothing to tell
    }
}

/**
 * Queue native terminal controls without waiting on the calling agent's turn.
 * `wait_ms` overrides the default wait for work the host answers itself and
 * that takes a while (threads reads, copying an artifact), never longer than the record lives.
 * @param {string} operation - Control operation
 * @param {Object} [request] - value, target, status_id, text, path, wait_ms
 * @param {Object} [seams] - store, sleep, now, make_id (tests)
 * @returns {Promise<string>} The host's answer, or a pending note
 */
export async function terminal_request( operation, { value, target, status_id, text, path, wait_ms } = {}, {
    store = control_store,
    sleep = delay,
    now = Date.now,
    make_id = randomUUID,
} = {} ) {
    const launch_id = process.env.BABYSIT_CONTROL_ID
    if( status_id ) return describe( store( { action: `status`, launch_id, id: status_id } ) )
    const id = make_id()
    store( { action: `enqueue`, launch_id, id, operation, value, target, text, path, session_id: process.env.BABYSIT_EFFORT_SESSION_ID } )
    // Return promptly to a tool caller. The host can finish an owned dialog
    // independently after this shell returns, including mid-turn requests.
    // `wait_ms`: requests the host answers by reading (threads) wait out one poll
    const deadline = now() + ( wait_ms ?? ( value === undefined ? 8_000 : 2_000 ) )
    let record
    do {
        await sleep( 100 )
        record = store( { action: `status`, launch_id, id } )
        if( [ `applied`, `failed` ].includes( record.status ) ) break
    } while( now() < deadline )
    // An unconfirmed message: say so instead of a pending note the agent may resend over
    if( ![ `applied`, `failed` ].includes( record.status ) && carries_text( operation, value ) ) throw new Error( unconfirmed_message( operation ) )
    return describe( record )
}
