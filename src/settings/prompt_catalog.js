import { STALL_INSTRUCTIONS } from '../babysit/judge.js'
import { DEFAULT_PROMPTS } from '../babysit/prompts.js'
import { read_global_config } from '../babysit/yaml.js'
import { HANDOFF_INTRO } from '../sessions/handoff.js'
import {
    DOCKER_PROMPT_MARKER, HOST_PROMPT_MARKER, adb_mode, base, base_host, clone, clone_host, clone_readonly, colleague, colleague_github, docker_mode,
    host_agent_context_ignored, host_guard_rails, host_unguarded, ios_mode, mac_mode, mudbox, mudbox_host, read_transcripts, sandbox, sandbox_host, windows_mode,
    workspace_prompt, yolo,
} from '../system_prompt/index.js'
import { CLOSE_INSTRUCTIONS } from '../threads/close_check.js'
import { SUMMARY_INSTRUCTIONS } from '../threads/summary.js'
import { TITLE_INSTRUCTIONS } from '../threads/title.js'
import { PROMPT_KEYS } from '../web_bridge/protocol.js'
import { LOGO_INSTRUCTIONS } from '../web_host/logos.js'
import { DEFAULT_SAVED_PROMPTS } from '../web_host/prefs.js'
import { prompts_path, prompts_problem, read_prompt_overrides, write_prompt_overrides } from './prompt_store.js'

/**
 * Every prompt bundled in Babysit, as Settings › Prompts shows it: what it is
 * called, what it does, and its default. The defaults live with the code that
 * sends them; the admin's own versions in ./prompt_store.js.
 */

// Shown as their own sections, in this order
const START = `Start of a session`
const SWITCHES = `Added by a session's switches`
const NUDGES = `Nudges while it runs`
const HELPERS = `Behind the scenes`

// The marker in front stays Babysit's: the thread view knows its own prompt by it
const after_marker = ( marker, text ) => text.slice( marker.length + 1 )

// What `{name}` stands for in the texts that use it
const PLACEHOLDERS = {
    workspace: `the project's folder (in the opening prompt of a mudbox or sandbox: its temporary folder)`,
    original: `the folder the clone was made from`,
    scratch: `the temporary folder of a mudbox or sandbox session`,
    repos: `the names of the repositories in the folder`,
    protection: `the text of "On this computer: open" or "On this computer: guarded"`,
}

const CATALOG = {

    start: [ START, `Opening prompt`, `The first thing every agent in a container reads: where it works, which tools it has and the babysit commands it can run. The switches below add their text after it.`, after_marker( DOCKER_PROMPT_MARKER, base ) ],
    start_host: [ START, `Opening prompt, without a container`, `The first thing an agent reads in a thread started with --host, which runs directly on your computer instead of in a container.`, after_marker( HOST_PROMPT_MARKER, base_host( `{workspace}`, { protection: `{protection}` } ) ) ],
    host_open: [ START, `On this computer: open`, `Part of the opening prompt of a --host thread that nothing isolates: tells the agent to be careful with your files. It goes where that prompt says {protection}, or at its end.`, host_unguarded ],
    host_guarded: [ START, `On this computer: guarded`, `Part of the opening prompt of a --host thread in mudbox or sandbox mode: explains what the sandbox blocks. Always sent in those modes.`, host_guard_rails( `{scratch}` ) ],
    workspace: [ START, `Folder with several repositories`, `Added when a thread starts in a folder that holds repositories instead of in one: names them and explains how to reach the other threads there.`, workspace_prompt( [ `{repos}` ] ) ],
    fork: [ START, `Fork handoff`, `Opens the summary a forked thread reads when it can't take over the conversation itself. The earlier requests, replies and files follow it. Always sent to those forks.`, HANDOFF_INTRO ],

    yolo: [ SWITCHES, `YOLO`, `Tells the agent to work on its own: decide, skip confirmations and commit. The switch itself also skips permission questions; this text doesn't change that.`, yolo ],
    clone: [ SWITCHES, `Clone`, `Tells the agent it works in a copy and must leave the original alone unless asked. Always sent to clones, because the original can be written to.`, clone ],
    clone_host: [ SWITCHES, `Clone, without a container`, `Tells the agent of a cloned --host thread that it works in a copy and must leave the original alone unless asked. Always sent to those threads.`, clone_host( `{workspace}`, `{original}` ) ],
    sandbox: [ SWITCHES, `Sandbox`, `Tells the agent that its folder is empty and no project is attached.`, sandbox ],
    sandbox_host: [ SWITCHES, `Sandbox, without a container`, `Tells the agent of a --host sandbox thread that its folder is empty, temporary and without a project. Always sent to those threads.`, sandbox_host( `{scratch}` ) ],
    mudbox: [ SWITCHES, `Mudbox`, `Tells the agent that it can read the project but not change it.`, mudbox ],
    mudbox_host: [ SWITCHES, `Mudbox, without a container`, `Tells the agent of a --host mudbox thread where it can read the project and where it can work instead. Always sent to those threads.`, mudbox_host( `{scratch}`, `{workspace}` ) ],
    docker: [ SWITCHES, `Docker`, `Explains how to use the host's Docker from inside the container, and which paths work there.`, docker_mode ],
    adb: [ SWITCHES, `Android devices`, `Explains how to reach and control Android phones (--adb).`, adb_mode ],
    ios: [ SWITCHES, `iPhones`, `Explains how to reach and control iPhones (--ios).`, ios_mode ],
    mac: [ SWITCHES, `Macs`, `Explains how to reach and control other Macs, and what to leave alone on them (--mac).`, mac_mode ],
    windows: [ SWITCHES, `Windows PCs`, `Explains how to reach and control Windows PCs, and what to leave alone on them (--windows).`, windows_mode ],
    read_transcripts: [ SWITCHES, `Reading transcripts`, `Explains where the saved conversations of other threads are and how to search them (--read-transcripts). Always sent with that switch.`, read_transcripts ],
    no_host_files: [ SWITCHES, `Without your AGENTS.md`, `Tells the agent that your own instructions, skills and preferences were left out (--ignore-host-agents-md).`, host_agent_context_ignored ],
    clone_readonly: [ SWITCHES, `Colleague's clone`, `Replaces the Clone text in a colleague's thread, where the original can't be written to. Always sent to those threads.`, clone_readonly ],
    colleague: [ SWITCHES, `Colleague without your GitHub login`, `Tells a colleague's agent how it may hand in work. The limits themselves are enforced; this text only explains them. Always sent to those threads.`, colleague ],
    colleague_github: [ SWITCHES, `Colleague with your GitHub login`, `Tells the agent of a colleague you gave the host's GitHub login where it may push. The login itself is what gives access; this text only explains it. Always sent to those threads.`, colleague_github ],

    watchdog: [ NUDGES, `Stalled agent`, `Typed when an agent went quiet halfway through and the stall check below says it won't continue by itself. Keep asking for a reply of only "idle": Babysit leaves that answer out of the timeline.`, DEFAULT_PROMPTS.watchdog ],
    check_in: [ NUDGES, `Waiting on background work`, `Typed now and then (every 15 minutes at first, unless babysit.yaml says otherwise) while an agent waits on its own background work, so that work that hangs or finished unnoticed gets found. Keep asking for a reply of only "idle": Babysit then asks less often and leaves the answer out of the timeline.`, DEFAULT_PROMPTS.check_in ],
    loop: [ NUDGES, `Loop`, `Typed whenever a thread with the loop switch goes idle. A LOOP.md in the project or in ~/.agents is used instead when there is one. A loop that already runs keeps its text: change it in the thread's queue, or switch the loop off and on.`, DEFAULT_PROMPTS.loop ],
    recovery: [ NUDGES, `After a crash or restart`, `The first message to a thread that was interrupted and has been resumed.`, DEFAULT_PROMPTS.recovery ],
    account_switch: [ NUDGES, `After switching account`, `Typed when a Claude account reached its limit and Babysit moved the thread to another one.`, DEFAULT_PROMPTS.account_switch ],

    title: [ HELPERS, `Thread names`, `How a small model names a thread you didn't name, from your first message.`, TITLE_INSTRUCTIONS ],
    summary: [ HELPERS, `Catch-ups`, `How the one-line TL;DR, "Where we're at" and the plan are written. The model always answers in the same fields; this says what goes in each.`, SUMMARY_INSTRUCTIONS ],
    stall_check: [ HELPERS, `Stall check`, `How a small model decides whether a quiet agent is done, waiting for you or stuck. Only a stuck one gets the "Stalled agent" nudge.`, STALL_INSTRUCTIONS ],
    logo: [ HELPERS, `Project logos`, `How a model picks a project's logo from the images in its repository. Used the next time it looks for one.`, LOGO_INSTRUCTIONS ],

}

// Shown so nothing is hidden, but fixed: a changed text could close a thread that still has work
const LOCKED = {
    close_check: [ HELPERS, `Safe to close?`, `How a model decides whether a thread still has unfinished work, for the Close button's color and for closing when safe. Fixed, because a changed text could close a thread that isn't done.`, CLOSE_INSTRUCTIONS ],
}

const placeholders_in = text => Object.entries( PLACEHOLDERS )
    .filter( ( [ name ] ) => text.includes( `{${ name }}` ) )
    .map( ( [ name, meaning ] ) => ( { name, meaning } ) )

const entry_of = ( key, [ group, label, hint, text ] ) => ( { key, group, label, hint, text, placeholders: placeholders_in( text ) } )

// ~/.babysitrc.yaml can set the nudges too; a broken file sets nothing (launches warn about it)
const global_yaml = path => {
    try {
        return read_global_config( path, { strict: true } )
    } catch {
        return {}
    }
}

/**
 * Everything Settings › Prompts shows. `text` is what a reset goes back to
 * (the bundled default, or what ~/.babysitrc.yaml says: `from_yaml`), `custom`
 * the admin's own version or null.
 * @param {Object} [options] - `{ path, yaml_path }`
 * @returns {{ prompts: Object[], own_start: boolean, problem: string|null, saved_defaults: Object[] }} `own_start`:
 *   ~/.babysitrc.yaml has its own opening prompt, so the bundled start texts are not sent
 */
export const published_prompts = ( { path = prompts_path(), yaml_path } = {} ) => {

    const custom = read_prompt_overrides( { path } )
    const yaml = global_yaml( yaml_path )
    const yaml_text = key => {
        const text = Object.hasOwn( DEFAULT_PROMPTS, key ) ? yaml.prompts?.[ key ] : null
        return typeof text === `string` && text.trim() ? text : null
    }

    return {
        prompts: [
            ...PROMPT_KEYS.map( key => {
                const from_yaml = yaml_text( key )
                return { ...entry_of( key, CATALOG[ key ] ), ...from_yaml && { text: from_yaml, from_yaml: true, bundled: DEFAULT_PROMPTS[ key ] }, custom: custom[ key ] ?? null }
            } ),
            ...Object.entries( LOCKED ).map( ( [ key, row ] ) => ( { ...entry_of( key, row ), custom: null, locked: true } ) ),
        ],
        own_start: Object.hasOwn( yaml.config || {}, `initial_prompt` ),
        problem: prompts_problem( { path } ),
        saved_defaults: DEFAULT_SAVED_PROMPTS,
    }

}

/**
 * Save the admin's version of one prompt, or go back to the default.
 * @param {string} key - A PROMPT_KEYS entry, or `all` to reset every one
 * @param {string} [value] - New text; without it the prompt is reset
 * @param {Object} [options] - `{ path }`
 * @returns {string} What happened, for the receipt
 */
export const change_prompt = ( key, value, options ) => {

    if( key === `all` ) {
        write_prompt_overrides( Object.fromEntries( PROMPT_KEYS.map( name => [ name, null ] ) ), options )
        return `Every prompt is back to its default`
    }

    const [ , label ] = CATALOG[ key ]
    write_prompt_overrides( { [ key ]: value ?? null }, options )
    return value === undefined ? `${ label } is back to its default` : `Saved ${ label }`

}
