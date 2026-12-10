import { randomUUID } from 'node:crypto'
import { setTimeout as delay } from 'node:timers/promises'
import { control_store } from './control-store.mjs'

const describe = record => {
    if( record.status === `failed` ) throw new Error( record.message )
    if( record.status === `applied` ) return record.message
    return `Pending ${ record.operation } request (${ record.id }): ${ record.message } Timeout: 60s. Check: babysit ${ record.operation } --status ${ record.id }`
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
 * `wait_ms` overrides the default wait for work the host does itself and
 * that takes a while (copying an artifact), never longer than the record lives.
 */
export async function terminal_request( operation, { value, target, status_id, text, path, wait_ms } = {} ) {
    const launch_id = process.env.BABYSIT_CONTROL_ID
    if( status_id ) return describe( control_store( { action: `status`, launch_id, id: status_id } ) )
    const id = randomUUID()
    control_store( { action: `enqueue`, launch_id, id, operation, value, target, text, path, session_id: process.env.BABYSIT_EFFORT_SESSION_ID } )
    // Return promptly to a tool caller. The host can finish an owned dialog
    // independently after this shell returns, including mid-turn requests.
    const deadline = Date.now() + ( wait_ms ?? ( value === undefined ? 8_000 : 2_000 ) )
    let record
    do {
        await delay( 100 )
        record = control_store( { action: `status`, launch_id, id } )
        if( [ `applied`, `failed` ].includes( record.status ) ) break
    } while( Date.now() < deadline )
    return describe( record )
}
