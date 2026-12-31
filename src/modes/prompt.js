import { DEVICE_KINDS } from '../devices/kinds.js'
import {
    DOCKER_PROMPT_MARKER, HOST_PROMPT_MARKER, base, base_host, yolo, sandbox, mudbox, clone, clone_host, clone_readonly, colleague, colleague_github, docker_mode,
    host_agent_context_ignored, host_guard_rails, host_unguarded, mudbox_host, read_transcripts, repo_list, sandbox_host, workspace_prompt,
} from '../system_prompt/index.js'
import { fill_prompt } from '../settings/prompt_store.js'

/**
 * The fragments of one launch, each the admin's own text (`texts`, Settings ›
 * Prompts) or the bundled one. The marker that opens a base prompt is not
 * theirs to change: transcript readers know Babysit's prompt by it.
 * @param {Object} paths - See build_system_prompt
 * @returns {Object} Fragment getters
 */
const fragments_of = ( { workspace, original, scratch, repos, texts = {} } ) => {

    const say = ( key, bundled, extra = {} ) => texts[ key ] ? fill_prompt( texts[ key ], { workspace, original, scratch, ...extra } ) : bundled()
    const marked = ( marker, key, bundled, extra ) => texts[ key ] ? `${ marker } ${ say( key, bundled, extra ) }` : bundled()
    const guard_rails = () => say( `host_guarded`, () => host_guard_rails( scratch ) )

    return {
        base: () => marked( DOCKER_PROMPT_MARKER, `start`, () => base ),
        base_host: guarded => {
            // A restricted launch works in its scratch dir, so that is its workspace
            const here = guarded ? scratch : workspace
            const protection = guarded ? guard_rails() : say( `host_open`, () => host_unguarded )
            // An own text that leaves {protection} out still gets it, at the end
            const kept = !texts.start_host || texts.start_host.includes( `{protection}` ) ? `` : `\n\n${ protection }`
            return marked( HOST_PROMPT_MARKER, `start_host`, () => base_host( here, { protection } ), { workspace: here, protection } ) + kept
        },
        guard_rails,
        mudbox_host: () => say( `mudbox_host`, () => mudbox_host( scratch, workspace ) ),
        sandbox_host: () => say( `sandbox_host`, () => sandbox_host( scratch ) ),
        clone_host: () => say( `clone_host`, () => clone_host( workspace, original ) ),
        workspace: () => say( `workspace`, () => workspace_prompt( repos ), { repos: repo_list( repos ) } ),
        // A colleague's /original is read-only: no "modify it when instructed"
        clone: ( { colleague: is_colleague } ) => is_colleague ? say( `clone_readonly`, () => clone_readonly ) : say( `clone`, () => clone ),
        colleague: ( { colleague_github: has_github } ) => has_github ? say( `colleague_github`, () => colleague_github ) : say( `colleague`, () => colleague ),
        device: kind => say( kind.name, () => kind.prompt ),
        yolo: () => say( `yolo`, () => yolo ),
        sandbox: () => say( `sandbox`, () => sandbox ),
        mudbox: () => say( `mudbox`, () => mudbox ),
        docker: () => say( `docker`, () => docker_mode ),
        no_host_files: () => say( `no_host_files`, () => host_agent_context_ignored ),
        read_transcripts: () => say( `read_transcripts`, () => read_transcripts ),
    }

}

// In a container the project is mounted at fixed places: `{workspace}` in an admin's text
// must not name the host folder there
const as_agent_sees = ( mode, paths ) => mode.host ? paths : { ...paths, workspace: `/workspace`, original: `/original`, scratch: `/workspace` }

/**
 * Whether the admin wrote their own opening prompt for this kind of session.
 * @param {Object} mode - Mode flags
 * @param {Object} [texts] - The admin's own prompt texts
 * @returns {boolean}
 */
export const has_own_start = ( mode, texts = {} ) => Boolean( texts[ mode.host ? `start_host` : `start` ] )

/**
 * Build the full system prompt based on active mode flags
 * @param {Object} mode - { yolo, sandbox, mudbox, clone, docker, host, ignore_host_agents_md, read_transcripts, colleague, colleague_github }
 * @param {Object} [paths] - Real paths, required in host mode
 * @param {string} [paths.workspace] - The user's workspace (the project, or the clone)
 * @param {string} [paths.original] - Clone source directory
 * @param {string} [paths.scratch] - Host mudbox/sandbox: the scratch dir the agent works in
 * @param {string} [paths.workspace_kind] - repo, workspace or folder (stored on the session)
 * @param {string[]} [paths.repos] - Workspace sessions: repo names relative to the workspace
 * @param {Object} [paths.texts] - The admin's own prompt texts by key (settings/prompt_store.js)
 * @returns {string} Combined system prompt
 */
export const build_system_prompt = ( mode, paths = {} ) => {

    const say = fragments_of( as_agent_sees( mode, paths ) )

    // The repo line is for regular sessions only: sandbox/mudbox have no threads helper
    const in_workspace = paths.workspace_kind === `workspace` && !mode.sandbox && !mode.mudbox

    // Host mode: a restricted launch (mudbox, sandbox) works in its scratch dir under guard rails
    const guarded = Boolean( mode.host && ( mode.mudbox || mode.sandbox ) )
    if( mode.host ) return [
        say.base_host( guarded ),
        mode.mudbox && say.mudbox_host(),
        mode.sandbox && say.sandbox_host(),
        mode.clone && say.clone_host(),
        in_workspace && say.workspace(),
        mode.yolo && say.yolo(),
    ].filter( Boolean ).join( `\n\n` )

    return [
        say.base(),
        mode.sandbox && say.sandbox(),
        mode.mudbox && say.mudbox(),
        mode.clone && say.clone( mode ),
        mode.colleague && say.colleague( mode ),
        in_workspace && say.workspace(),
        mode.docker && say.docker(),
        ...DEVICE_KINDS.filter( kind => mode[ kind.name ] ).map( say.device ),
        mode.ignore_host_agents_md && say.no_host_files(),
        mode.read_transcripts && say.read_transcripts(),
        mode.yolo && say.yolo(),
    ].filter( Boolean ).join( `\n\n` )

}

/**
 * The mode context a launch prompt must carry whatever the config says: clone
 * safety (the original stays writable for deliberate merge-back work), the
 * --read-transcripts mount, and the host mudbox/sandbox guard rails (where to
 * work, what is read-only).
 * @param {Object} mode - Active launch mode
 * @param {Object} paths - See build_system_prompt
 * @returns {string[]} Fragments, in prompt order
 */
const required_fragments = ( mode, paths ) => {

    const say = fragments_of( as_agent_sees( mode, paths ) )

    // Without the transcripts line a custom prompt leaves the mount undiscoverable;
    // a colleague's limits (read-only /original and ~/.agents, GitHub only with host env) always ride along
    if( !mode.host ) return [
        mode.clone && say.clone( mode ),
        mode.colleague && say.colleague( mode ),
        mode.read_transcripts && say.read_transcripts(),
    ].filter( Boolean )

    return [
        ( mode.mudbox || mode.sandbox ) && say.guard_rails(),
        mode.mudbox && say.mudbox_host(),
        mode.sandbox && say.sandbox_host(),
        mode.clone && say.clone_host(),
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
