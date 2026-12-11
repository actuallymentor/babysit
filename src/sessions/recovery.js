import { createHash } from 'crypto'
import { existsSync, readFileSync, realpathSync } from 'fs'
import { resolve, join } from 'path'
import { hostname } from 'os'
import { run } from '../utils/exec.js'
import { docker_command_prefix } from '../docker/run.js'
import { cached_docker_id } from '../docker/facts.js'
import { DEFAULT_PROMPTS } from '../babysit/prompts.js'
import { retired_agent_message } from '../agents/index.js'
import { EFFORTS } from '../web_bridge/protocol.js'
import { load_session, list_stored_sessions, session_workspace } from './store.js'

// Default text lives in prompts.js (babysit.yaml prompts.recovery)
export const RECOVERY_PROMPT = DEFAULT_PROMPTS.recovery

// Pasted into live sessions before a clean shutdown. It promises nothing about
// resumption: sandboxes and blocked launches get it too and are not recovered.
export const REBOOT_NOTICE = `This machine is about to shut down or reboot. Within two minutes: start nothing new, do not commit or push unfinished work, and save a short note of where you are and what comes next so the work can be picked up afterwards. Then stop.`

// How long agents get to wrap up, and the logind delay that has to cover it
export const REBOOT_GRACE_MS = 120_000
export const INHIBIT_DELAY_SEC = 150

/** Resolve one lifecycle lock for all launch aliases sharing an agent workspace. */
export const session_lock_key = session => {

    const workspace = session_workspace( session ) || process.cwd()
    const canonical = existsSync( workspace ) ? realpathSync( workspace ) : resolve( workspace )
    return `${ session.agent }:${ canonical }`

}

/** Fingerprint configuration without copying commands or embedded secrets into metadata. */
export const workspace_config_hash = ( workspace, config_path = null ) => {

    const path = config_path || join( workspace, `babysit.yaml` )
    return existsSync( path ) ? createHash( `sha256` ).update( readFileSync( path ) ).digest( `hex` ) : null

}

/** Identify the Docker daemon, including remote contexts, without persisting credentials. */
export const docker_identity = async ( { id: known_id = null } = {} ) => {

    const id = known_id || await cached_docker_id()
    if( !id ) throw new Error( `Docker did not provide its identity` )
    return { host: hostname(), docker_id: id }

}

/** Read the immutable image actually used by a container. */
export const container_image = async container => {

    const [ command, ...prefix ] = docker_command_prefix()
    return run( command, [ ...prefix, `inspect`, `--format`, `{{.Image}}`, container ], {}, 15_000 )

}

/**
 * Agent options a launch replays, short aliases mapped to their long name.
 * @param {Object} agent - Agent adapter (`options.model_short`: its `-m`, if any)
 * @returns {Map<string, string>} Option name → canonical name
 */
export const replayable_options = agent => new Map( [
    [ `--model`, `--model` ],
    ... agent.options?.model_short ? [ [ agent.options.model_short, `--model` ] ] : [],
    [ `--effort`, `--effort` ],
    [ `--variant`, `--variant` ],
] )

/**
 * Preserve supported execution options; unknown flags block automatic replay.
 * Never save positional prompts or arbitrary flags that may contain secrets.
 */
const CODEX_EFFORT_CONFIG = /^\s*model_reasoning_effort\s*=\s*"?(\w+)"?\s*$/

export const recovery_arguments = ( agent, args = [], mode = {} ) => {

    const allowed = replayable_options( agent )
    const saved = []
    let unsupported = false
    for( let index = 0; index < args.length; index++ ) {
        const argument = args[ index ]
        const [ name, ...values ] = argument.split( `=` )
        // Codex passes reasoning effort via `-c model_reasoning_effort="<level>"`
        if( agent?.name === `codex` && ( name === `-c` || name === `--config` ) ) {
            const value = values.length ? values.join( `=` ) : args[ ++index ]
            const match = typeof value === `string` && value.match( CODEX_EFFORT_CONFIG )
            if( match && EFFORTS.codex.includes( match[ 1 ] ) ) {
                saved.push( `-c`, `model_reasoning_effort="${ match[ 1 ] }"` )
                continue
            }
            unsupported = true
            continue
        }
        if( !allowed.has( name ) ) {
            unsupported = true
            continue
        }
        const value = values.length ? values.join( `=` ) : args[ ++index ]
        if( !value || value.startsWith( `-` ) ) {
            unsupported = true
            continue
        }
        saved.push( name, value )
    }

    if( !saved.includes( `--model` ) && !saved.includes( `-m` ) ) {
        const model = typeof agent.defaults?.model === `function`
            ? agent.defaults.model( { agent_args: args, mode } )
            : agent.defaults?.model
        if( model ) saved.push( `--model`, model )
    }

    if( agent.options?.replay_effort && agent.defaults?.effort && !saved.includes( `--effort` ) ) saved.push( `--effort`, agent.defaults.effort )

    return { args: saved, unsupported }

}

/**
 * Why a launch can never be replayed, whatever the machine state: its mode
 * or format, not a missing workspace or file. Boot recovery setup skips these
 * records when deciding what it needs (a Docker sandbox needs no Docker).
 * @param {Object} session - Stored record
 * @returns {string|null} Reason, or null
 */
export const permanent_recovery_blocker = session => {
    if( retired_agent_message( session.agent ) ) return retired_agent_message( session.agent )
    if( session.recovery_version !== 1 ) return `Legacy session has no recovery intent; use babysit resume explicitly`
    if( session.modifiers?.includes( `sandbox` ) ) return `Sandbox state is ephemeral`
    if( session.clone_pruned_at ) return `Clone workspace was pruned`
    return null
}

/** Select only the newest durable launch in a resume chain. */
export const recovery_candidates = sessions => {

    const superseded = new Set( sessions.map( session => session.resumed_from ).filter( Boolean ) )
    return sessions.filter( session => !superseded.has( session.babysit_id ) && !session.superseded_by )

}

/** Keep an original Babysit ID useful after recovery creates replacement launches. */
export const select_recovery_sessions = ( sessions, id = null ) => {

    const candidates = recovery_candidates( sessions )
    if( !id ) return candidates
    const by_id = new Map( sessions.map( session => [ session.babysit_id, session ] ) )
    return candidates.filter( candidate => {
        const seen = new Set()
        let current = candidate
        while( current && !seen.has( current.babysit_id ) ) {
            if( current.babysit_id === id ) return true
            seen.add( current.babysit_id )
            current = by_id.get( current.resumed_from )
        }
        return false
    } )

}

/** Resolve historical launch aliases, including a crash before the parent pointer was saved. */
export const resolve_current_session = ( session, {
    load = load_session,
    list = list_stored_sessions,
} = {} ) => {

    if( !session ) return null
    const sessions = list()
    const seen = new Set()
    let current = session
    while( current ) {
        if( seen.has( current.babysit_id ) ) throw new Error( `Session replacement cycle at ${ current.babysit_id }` )
        seen.add( current.babysit_id )
        const next = current.superseded_by
            ? load( current.superseded_by )
            : sessions.find( candidate => candidate.resumed_from === current.babysit_id )
        if( current.superseded_by && !next ) throw new Error( `Replacement session is missing: ${ current.superseded_by }` )
        if( !next ) return current
        if( next.agent !== current.agent || session_lock_key( next ) !== session_lock_key( current ) ) {
            throw new Error( `Session replacement changed agent or workspace: ${ next.babysit_id }` )
        }
        current = next
    }

}
