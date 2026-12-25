import { docker_command_prefix } from '../docker/run.js'
import { copy_attachments } from '../threads/attachments.js'
import { run } from '../utils/exec.js'
import { log } from '../utils/log.js'
import { recording_in } from './store.js'

/**
 * Hand a voice message's recording to an agent that can hear it, on top of the
 * transcript it reads. Claude Code and OpenCode take no audio (checked 2026-12), and
 * Codex only with some models: they get the transcript alone.
 */

const CODEX_HELPER = `/opt/babysit-effort/voice.mjs`

/**
 * Type a message into a thread, with its recording when it has one the agent can hear.
 * Without a recording this is just `type`; so is every failure before anything was sent.
 * @param {Object} session - Stored session
 * @param {string} thread_id - Thread
 * @param {string} text - Message
 * @param {Function} type - async ( text ) => void; types into the agent's composer
 * @param {Object} [options] - `{ store, run_command }` seams
 * @returns {Promise<void>} Throws when it may or may not have arrived
 */
export const send_heard = async ( session, thread_id, text, type, { store = {}, run_command = run } = {} ) => {

    const hears = session.container_id && [ `antigravity`, `codex` ].includes( session.agent )
    const recording = hears && recording_in( text, thread_id, store )
    if( !recording ) return type( text )

    let path
    try {
        [ path ] = await copy_attachments( session.container_id, [ { sha256: recording.id, name: `voice-message.m4a`, path: recording.path } ], { run_command } )
    } catch ( error ) {
        log.debug( `Recording not copied, sending the transcript: ${ error.message }` )
        return type( text )
    }

    // Antigravity opens audio files itself
    if( session.agent === `antigravity` ) return type( `${ text }\n\n[Recording of the voice message: ${ path }]` )

    const [ command, ...prefix ] = docker_command_prefix()
    const docker = ( args, options, timeout_ms ) => run_command( command, [ ...prefix, `exec`, `--interactive`, `--user`, `node`, session.container_id, ...args ], options, timeout_ms )
    // Sessions from before voice messages don't have the helper
    if( await docker( [ `test`, `-f`, CODEX_HELPER ], {}, 15_000 ).then( () => false, () => true ) ) return type( text )
    const outcome = await docker( [ `node`, CODEX_HELPER, path ], { input: text }, 60_000 )
    if( outcome.trim() === `text` ) return type( text )
    if( outcome.trim() !== `sent` ) throw new Error( `Codex did not confirm the voice message` )

}
