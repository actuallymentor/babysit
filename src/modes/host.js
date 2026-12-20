import { DEVICE_NAMES } from '../devices/kinds.js'
import { is_host_session } from '../sessions/store.js'

/*
 * Experimental --host: Claude (P1) and Codex (P2), regular or clone, on Linux;
 * mudbox and sandbox (P3) run the agent in a scratch dir under its own OS
 * sandbox. Everything a host launch cannot honour yet is refused before the
 * session record exists.
 */

// Agents a host launch can run; OpenCode still needs Docker
export const HOST_AGENTS = [ `claude`, `codex` ]

// Linux-only by decision: macOS keeps Docker (no Keychain/Seatbelt work in P1)
export const HOST_LINUX_ONLY = `--host is Linux only; run without --host to use Docker.`

/**
 * Launch switches a host session cannot have, as the flags the user typed.
 * @param {Object} [flags] - Parsed flags or a menu choice
 * @returns {string[]} e.g. [ '--docker', '--port' ]; empty when none
 */
export const host_conflicts = ( flags = {} ) => [
    flags.docker && `--docker`,
    ...DEVICE_NAMES.filter( name => flags[ name ] ).map( name => `--${ name }` ),
    flags.ports?.length && `--port`,
    flags.dns && `--dns`,
    // Named mounts are container binds; the host already sees every folder
    flags.mounts?.length && `--mounts`,
    // Read-only is a bind-mount property; on the host nothing would enforce it
    flags.read_transcripts && `--read-transcripts`,
].filter( Boolean )

// OpenCode ships no OS sandbox to lean on
export const HOST_OPENCODE_RESTRICTED = `OpenCode has no OS sandbox; --sandbox/--mudbox need Docker or Claude/Codex.`

// The scratch dir goes with the session, so there is nothing to resume into
export const HOST_SANDBOX_RESUME = `A host sandbox's scratch dir is removed on close; start a new --sandbox session.`

/**
 * Why this launch cannot run on the host, or null. Runtime is fixed per
 * conversation, so --host on a stored Docker session is refused too.
 * @param {Object} options
 * @param {Object} options.flags - Parsed launch flags
 * @param {Object} options.mode - Launch mode descriptor (`host` already resolved)
 * @param {string} options.agent - Agent name
 * @param {string|null} [options.stored_runtime] - session_runtime of the resumed record
 * @param {boolean} [options.resuming_sandbox] - Resume (not recovery) of a stored sandbox record
 * @param {string} [options.platform] - process.platform seam
 * @returns {string|null}
 */
export const host_refusal = ( { flags = {}, mode = {}, agent, stored_runtime = null, resuming_sandbox = false, platform = process.platform } ) => {

    if( flags.host && stored_runtime === `docker` ) return `This conversation runs in Docker and its runtime is fixed; resume it without --host.`
    if( !mode.host ) return null

    if( platform !== `linux` ) return HOST_LINUX_ONLY
    if( agent === `opencode` && ( mode.sandbox || mode.mudbox ) ) return HOST_OPENCODE_RESTRICTED
    if( !HOST_AGENTS.includes( agent ) ) return `--host supports Claude and Codex for now; ${ agent } still needs Docker.`

    const conflicts = host_conflicts( { ...flags, ...mode } )
    if( conflicts.length ) return `--host cannot be combined with ${ conflicts.join( `, ` ) }.`
    if( mode.ignore_host_agents_md ) return `--host runs in your real home, so host AGENTS.md cannot be hidden; drop --ignore-host-agents-md.`
    if( resuming_sandbox ) return HOST_SANDBOX_RESUME

    return null

}

/**
 * Why `babysit fork` cannot fork this parent, by runtime, or null. Runtime is
 * fixed per conversation, both ways. A host fork is the agent's own native
 * fork (or a fresh start with --no-history) in the parent's cwd: the native
 * store is the user's own and keyed by cwd, so a clone, a scratch dir or
 * another agent would not find the conversation (clone transcript copy: P5).
 * @param {Object} options
 * @param {Object} options.parent - Parent session record
 * @param {string} options.agent - Fork agent name
 * @param {Object} options.flags - Merged fork flags (mode inherited)
 * @param {Object} [options.typed] - Flags the user typed
 * @param {{ kind: string, reason: string }} options.history - plan_fork_history result
 * @returns {string|null}
 */
export const host_fork_refusal = ( { parent, agent, flags, typed = {}, history } ) => {

    const host = is_host_session( parent )
    if( typed.host && !host ) return `This conversation runs in Docker and its runtime is fixed; fork it without --host.`
    if( !host ) return null

    const restricted = [ `sandbox`, `mudbox` ].some( mode => flags[ mode ] || parent.modifiers?.includes( mode ) )
    if( agent !== parent.agent ) return `A host fork keeps its agent (${ parent.agent }); a handoff to ${ agent } is not supported on the host.`
    if( restricted ) return `Host --sandbox/--mudbox sessions cannot be forked, nor forked into; their scratch dir is not the parent's workspace.`
    if( flags.clone ) return `A host fork shares the parent's workspace; --clone is not supported on the host yet.`
    if( history.kind === `handoff` ) return `A host fork is the agent's own fork, unavailable here (${ history.reason }); pass --no-history to start fresh in the same workspace.`

    return null

}

// Claude arguments that open "the latest" conversation instead of a named one
const LATEST = [ `--continue`, `-c` ]
const OPTIONAL_ID = [ `--resume`, `-r` ]

// Codex options whose next argument is a value, never a subcommand or session id
const CODEX_VALUE_FLAGS = new Set( [
    `-c`, `--config`, `-m`, `--model`, `-p`, `--profile`, `-s`, `--sandbox`, `-a`, `--ask-for-approval`,
    `-C`, `--cd`, `-i`, `--image`, `--add-dir`, `--enable`, `--disable`, `--local-provider`, `--remote`, `--remote-auth-token-env`,
] )

// Codex subcommands that pick a conversation: bare = interactive picker
const CODEX_PICKERS = [ `resume`, `fork` ]

// Who owns the shared state a "latest" resume could reach into
const AGENT_STATE = {
    claude: { label: `Claude`, home: `~/.claude` },
    codex: { label: `Codex`, home: `~/.codex` },
}

// Agent arguments up to a literal `--`
const before_separator = args => args.includes( `--` ) ? args.slice( 0, args.indexOf( `--` ) ) : args

/**
 * Positional arguments, skipping the values of value-taking Codex options.
 * @param {string[]} args - Codex arguments
 * @returns {{ arg: string, index: number }[]}
 */
const codex_positionals = args => args
    .map( ( arg, index ) => ( { arg, index } ) )
    .filter( ( { arg, index } ) => !arg.startsWith( `-` ) && !CODEX_VALUE_FLAGS.has( args[ index - 1 ] ) )

/**
 * The Claude argument that resumes "latest", or null.
 * @param {string[]} args - Claude arguments before `--`
 * @returns {string|null}
 */
const claude_latest = args => {

    // Bare --resume / -r takes the next arg as its id; --resume= / -r= carries none
    const continues = arg => LATEST.includes( arg.split( `=` )[ 0 ] )
    const bare_resume = ( arg, next ) => OPTIONAL_ID.includes( arg ) && ( !next || next.startsWith( `-` ) )
    const empty_resume = arg => OPTIONAL_ID.some( flag => arg === `${ flag }=` )

    return args.find( ( arg, index ) => continues( arg ) || bare_resume( arg, args[ index + 1 ] ) || empty_resume( arg ) ) || null

}

/**
 * The Codex resume/fork form that picks by recency or interactively, or null.
 * `-c` is Codex's config override, never "continue".
 * @param {string[]} args - Codex arguments before `--`
 * @returns {string|null} e.g. `resume --last`, `fork` (picker)
 */
const codex_latest = args => {

    // Only the first positional can be a subcommand; later ones are prompt text
    const [ picker ] = codex_positionals( args )
    if( !CODEX_PICKERS.includes( picker?.arg ) ) return null

    // Everything after the subcommand belongs to it
    const rest = args.slice( picker.index + 1 )
    const recency = rest.find( arg => [ `--last`, `--all` ].includes( arg ) )
    if( recency ) return `${ picker.arg } ${ recency }`

    return codex_positionals( rest ).length ? null : picker.arg

}

/**
 * Why a host resume would fail open, or null. Without a native id the agent
 * picks the latest conversation of a shared ~/.claude or ~/.codex, which may
 * be someone else's.
 * @param {Object} options
 * @param {string} [options.agent=`claude`] - Agent name
 * @param {boolean} [options.resume_latest] - Babysit would pass the latest-resume flag
 * @param {boolean} [options.bare_resume] - `babysit <agent> resume` with no selector: the parser ate the word `resume`
 * @param {string[]} [options.passthrough] - Raw agent arguments
 * @returns {string|null}
 */
export const host_resume_refusal = ( { agent = `claude`, resume_latest = false, bare_resume = false, passthrough = [] } = {} ) => {

    const { label, home } = AGENT_STATE[ agent ] || AGENT_STATE.claude
    if( resume_latest ) return `No native ${ label } session id was captured, and resuming "latest" on a shared ${ home } could open another conversation. Resume by native id: babysit ${ agent } resume <session-uuid>.`

    // `babysit codex resume --last` reaches here as passthrough [ --last ]: judge the agent's own form
    const args = before_separator( bare_resume ? [ `resume`, ...passthrough ] : passthrough )
    const latest = agent === `codex` ? codex_latest( args ) : claude_latest( args )
    if( latest ) return `${ latest } without a session id picks the latest conversation, which on the host may be another one; pass the native session id.`

    return null

}
