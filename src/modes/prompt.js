import { DEVICE_KINDS } from '../devices/kinds.js'
import { base, base_host, yolo, sandbox, mudbox, clone, clone_host, docker_mode, host_agent_context_ignored } from '../system_prompt/index.js'

/**
 * Build the full system prompt based on active mode flags
 * @param {Object} mode - { yolo, sandbox, mudbox, clone, docker, host, ignore_host_agents_md }
 * @param {Object} [paths] - Real paths, required in host mode
 * @param {string} [paths.workspace] - Workspace the agent runs in
 * @param {string} [paths.original] - Clone source directory
 * @returns {string} Combined system prompt
 */
export const build_system_prompt = ( mode, { workspace, original } = {} ) => {

    // Host mode (Claude, regular or clone): the container-only modes are refused at launch
    if( mode.host ) return [
        base_host( workspace ),
        mode.clone && clone_host( workspace, original ),
        mode.yolo && yolo,
    ].filter( Boolean ).join( `\n\n` )

    const parts = [ base ]

    if( mode.sandbox ) parts.push( sandbox )
    if( mode.mudbox ) parts.push( mudbox )
    if( mode.clone ) parts.push( clone )
    if( mode.docker ) parts.push( docker_mode )
    DEVICE_KINDS.filter( kind => mode[ kind.name ] ).forEach( kind => parts.push( kind.prompt ) )
    if( mode.ignore_host_agents_md ) parts.push( host_agent_context_ignored )
    if( mode.yolo ) parts.push( yolo )

    return parts.join( `\n\n` )

}

/**
 * Clone safety is mandatory because the original stays writable for deliberate
 * merge-back work. Existing custom or empty prompts still receive the guard.
 * @param {string} prompt - Configured launch prompt
 * @param {Object} [mode] - Active launch mode
 * @param {Object} [paths] - Real paths, required in host mode
 * @param {string} [paths.workspace] - The clone the agent works in
 * @param {string} [paths.original] - Clone source directory
 * @returns {string} Prompt with clone safety instructions when required
 */
export const ensure_clone_safety_prompt = ( prompt, mode = {}, { workspace, original } = {} ) => {

    if( !mode.clone ) return prompt

    const guard = mode.host ? clone_host( workspace, original ) : clone
    if( prompt.includes( guard ) ) return prompt

    return [ prompt, guard ].filter( Boolean ).join( `\n\n` )

}
