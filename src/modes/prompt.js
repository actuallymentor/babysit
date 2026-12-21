import { DEVICE_KINDS } from '../devices/kinds.js'
import {
    base, base_host, yolo, sandbox, mudbox, clone, clone_host, clone_readonly, colleague, colleague_github, docker_mode, host_agent_context_ignored,
    host_guard_rails, mudbox_host, read_transcripts, sandbox_host, workspace_prompt,
} from '../system_prompt/index.js'

/**
 * Build the full system prompt based on active mode flags
 * @param {Object} mode - { yolo, sandbox, mudbox, clone, docker, host, ignore_host_agents_md, read_transcripts, colleague, colleague_github }
 * @param {Object} [paths] - Real paths, required in host mode
 * @param {string} [paths.workspace] - The user's workspace (the project, or the clone)
 * @param {string} [paths.original] - Clone source directory
 * @param {string} [paths.scratch] - Host mudbox/sandbox: the scratch dir the agent works in
 * @param {string} [paths.workspace_kind] - repo, workspace or folder (stored on the session)
 * @param {string[]} [paths.repos] - Workspace sessions: repo names relative to the workspace
 * @returns {string} Combined system prompt
 */
export const build_system_prompt = ( mode, { workspace, original, scratch, workspace_kind, repos } = {} ) => {

    // The repo line is for regular sessions only: sandbox/mudbox have no threads helper
    const in_workspace = workspace_kind === `workspace` && !mode.sandbox && !mode.mudbox

    // Host mode: a restricted launch (mudbox, sandbox) works in its scratch dir under guard rails
    const guarded = Boolean( mode.host && ( mode.mudbox || mode.sandbox ) )
    if( mode.host ) return [
        base_host( guarded ? scratch : workspace, { guarded } ),
        mode.mudbox && mudbox_host( scratch, workspace ),
        mode.sandbox && sandbox_host( scratch ),
        mode.clone && clone_host( workspace, original ),
        in_workspace && workspace_prompt( repos ),
        mode.yolo && yolo,
    ].filter( Boolean ).join( `\n\n` )

    const parts = [ base ]

    if( mode.sandbox ) parts.push( sandbox )
    if( mode.mudbox ) parts.push( mudbox )
    // A colleague's /original is read-only: no "modify it when instructed"
    if( mode.clone ) parts.push( mode.colleague ? clone_readonly : clone )
    if( mode.colleague ) parts.push( mode.colleague_github ? colleague_github : colleague )
    if( in_workspace ) parts.push( workspace_prompt( repos ) )
    if( mode.docker ) parts.push( docker_mode )
    DEVICE_KINDS.filter( kind => mode[ kind.name ] ).forEach( kind => parts.push( kind.prompt ) )
    if( mode.ignore_host_agents_md ) parts.push( host_agent_context_ignored )
    if( mode.read_transcripts ) parts.push( read_transcripts )
    if( mode.yolo ) parts.push( yolo )

    return parts.join( `\n\n` )

}

/**
 * The mode context a launch prompt must carry whatever the config says: clone
 * safety (the original stays writable for deliberate merge-back work), the
 * --read-transcripts mount, and the host mudbox/sandbox guard rails (where to
 * work, what is read-only).
 * @param {Object} mode - Active launch mode
 * @param {Object} paths - { workspace, original, scratch }
 * @returns {string[]} Fragments, in prompt order
 */
const required_fragments = ( mode, { workspace, original, scratch } ) => {

    // Without the transcripts line a custom prompt leaves the mount undiscoverable;
    // a colleague's limits (read-only /original and ~/.agents, GitHub only with host env) always ride along
    if( !mode.host ) return [
        mode.clone && ( mode.colleague ? clone_readonly : clone ),
        mode.colleague && ( mode.colleague_github ? colleague_github : colleague ),
        mode.read_transcripts && read_transcripts,
    ].filter( Boolean )

    return [
        ( mode.mudbox || mode.sandbox ) && host_guard_rails( scratch ),
        mode.mudbox && mudbox_host( scratch, workspace ),
        mode.sandbox && sandbox_host( scratch ),
        mode.clone && clone_host( workspace, original ),
    ].filter( Boolean )

}

/**
 * Clone safety and host mudbox/sandbox context are mandatory. Existing custom
 * or empty prompts still receive each missing fragment.
 * @param {string} prompt - Configured launch prompt
 * @param {Object} [mode] - Active launch mode
 * @param {Object} [paths] - Real paths, required in host mode
 * @param {string} [paths.workspace] - The workspace (the clone, or the read-only project in mudbox)
 * @param {string} [paths.original] - Clone source directory
 * @param {string} [paths.scratch] - Host mudbox/sandbox scratch dir
 * @returns {string} Prompt with the required mode context appended
 */
export const ensure_clone_safety_prompt = ( prompt, mode = {}, paths = {} ) => {

    const missing = required_fragments( mode, paths ).filter( fragment => !prompt.includes( fragment ) )
    if( !missing.length ) return prompt

    return [ prompt, ...missing ].filter( Boolean ).join( `\n\n` )

}
