#!/usr/bin/env node
/**
 * Send a message with a recording to this session's Codex, through its own app-server:
 * its composer takes images, not audio.
 *
 *   node voice.mjs <audio file> < message
 *
 * Prints one word:
 *   sent  Codex has it
 *   text  nothing was sent (this model can't hear, or no server): type the text instead
 * Any other end: it may have arrived, so nobody should send it again on their own.
 */
import { readFileSync, readdirSync } from 'fs'
import { pathToFileURL } from 'url'
import { connect_rpc } from './rpc.mjs'

// The endpoint and its token live only in the agent's own environment
const read_endpoint = () => {
    for( const pid of readdirSync( `/proc` ).filter( name => /^\d+$/.test( name ) ) ) {
        try {
            const env = Object.fromEntries( readFileSync( `/proc/${ pid }/environ`, `utf8` ).split( `\0` ).map( line => line.split( /=(.*)/s ) ) )
            if( env.BABYSIT_EFFORT_AGENT === `codex` && env.BABYSIT_EFFORT_ENDPOINT ) return { endpoint: env.BABYSIT_EFFORT_ENDPOINT, token: env.BABYSIT_EFFORT_AUTH }
        } catch { /* Not ours, or gone */ }
    }
    return null
}

/**
 * @param {Object} rpc - From connect_rpc
 * @param {string} text - Message
 * @param {string} audio - Path to the recording
 * @returns {Promise<'sent'|'text'>}
 */
export const send_voice = async ( rpc, text, audio ) => {

    let thread
    let turn
    try {
        // The conversation on screen: the root thread used last (/new leaves older ones loaded).
        // Ephemeral ones are Codex's own, such as the one that makes titles
        const { data: ids } = await rpc.request( `thread/loaded/list`, { limit: 100 } )
        const loaded = await Promise.all( ids.map( id => rpc.request( `thread/read`, { threadId: id, includeTurns: false } ) ) )
        ;[ thread ] = loaded.map( ( { thread } ) => thread )
            .filter( ( { parentThreadId, ephemeral, source } ) => !parentThreadId && !ephemeral && [ `cli`, `vscode` ].includes( source ) )
            .sort( ( one, other ) => other.updatedAt - one.updatedAt )
        if( !thread ) return `text`

        const { data: models } = await rpc.request( `model/list`, { limit: 100, includeHidden: true } )
        const { inputModalities = [] } = models.find( ( { model } ) => model === thread.model ) || {}
        if( !inputModalities.includes( `audio` ) ) return `text`

        // Idle needs no turn (before the first message there are none to ask for)
        if( thread.status?.type !== `idle` ) [ turn ] = ( await rpc.request( `thread/turns/list`, { threadId: thread.id, limit: 1, sortDirection: `desc` } ) ).data
    } catch {
        return `text`
    }

    // From here on a failure may still have arrived
    const input = [ { type: `text`, text }, { type: `localAudio`, path: audio } ]
    if( turn?.status === `inProgress` ) await rpc.request( `turn/steer`, { threadId: thread.id, expectedTurnId: turn.id, input } )
    else await rpc.request( `turn/start`, { threadId: thread.id, input } )
    return `sent`

}

if( process.argv[ 1 ] && import.meta.url === pathToFileURL( process.argv[ 1 ] ).href ) {
    const text = readFileSync( 0, `utf8` )
    const server = read_endpoint()
    const rpc = server && await connect_rpc( server.endpoint, { token: server.token } ).catch( () => null )
    process.stdout.write( rpc ? await send_voice( rpc, text, process.argv[ 2 ] ) : `text` )
    rpc?.close()
}
