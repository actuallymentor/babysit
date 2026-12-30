import { resolve } from 'path'
import mri from 'mri'
import { assert_account_support, canonical_agent, has_logins, is_agent, retired_agent_message } from '../agents/index.js'
import { normalise_port_mappings } from '../docker/ports.js'
import { normalise_dns } from '../docker/dns.js'
import { SHELLS } from './shell_init.js'
import { normalise_env_exclude } from '../utils/babysitrc.js'
import { normalise_mount_names } from '../mounts/names.js'
import { parse_queue_args } from './queue_args.js'
import { parse_share_args } from './share_args.js'
import { parse_web_user_args } from './web_user_args.js'
import { UNSAFE_NAME } from '../web_bridge/protocol.js'

import { BOOLEAN_FLAGS, FLAGS, FORK_NEGATABLE_FLAGS, KNOWN_FLAGS, OPTIONAL_FLAGS, VALUE_FLAGS, command_named, flag_key, local_flags, option_tokens } from './registry.js'

// Flag lists come from the registry (src/cli/registry.js); re-exported for older importers
export { FORK_NEGATABLE_FLAGS }

const AUTH_VERBS = Object.keys( command_named( `auth` ).subcommands )
const WEB_VERBS = Object.keys( command_named( `web` ).subcommands )
const MOUNT_VERBS = Object.keys( command_named( `mounts` ).subcommands )
// Remote machine commands share one verb set
const REMOTE_VERBS = Object.fromEntries( [ `mac`, `windows` ].map( name => [ name, Object.keys( command_named( name ).subcommands ) ] ) )

// Strict commands (recover, web, prune, restart) accept help; all but restart accept version
const HELP_TOKENS = [ `--help`, `-h` ]
const VERSION_TOKENS = [ `--version`, `-v` ]

// Plain switches: `args.flag || false`, plus whatever implies them (--devices -> --adb, --ios, --mac)
const SWITCHES = FLAGS.filter( flag => [ `global`, `launch` ].includes( flag.scope ) && flag.type === `boolean` )

// Command switches that land in cmd.flags only for their own commands
const GATED = FLAGS.filter( flag => flag.gated )

/**
 * Parse CLI arguments into a structured command descriptor
 * @param {string[]} argv - process.argv.slice(2)
 * @returns {Object} Parsed command { verb, agent, flags, passthrough }
 */
export const parse_args = ( argv ) => {

    if( retired_agent_message( argv[0] ) ) throw new Error( retired_agent_message( argv[0] ) )

    // babysit queue has its own small grammar (value options, free text)
    if( argv[0] === `queue` ) return parse_queue_args( argv )
    if( argv[0] === `share` ) return parse_share_args( argv )
    // babysit web user …: per-option values, kept out of the launch flag table
    if( argv[0] === `web` && argv[1] === `user` ) return parse_web_user_args( argv )

    // Pre-process so a bare `--log` (no value) becomes `--log=` and mri's
    // `string` consumer doesn't grab the next flag as the value.
    // mri reads `-n25` as the cluster n,2,5; split the attached row count on resume
    // commands, leaving literal agent input after `--` untouched.
    const literal_start = argv.indexOf( `--` ) === -1 ? argv.length : argv.indexOf( `--` )
    const resume_command = argv[0] === `resume` || is_agent( argv[0] ) && argv[1] === `resume`
    const prepared = normalise_value_flags( argv.flatMap( ( arg, index ) =>
        resume_command && index < literal_start && /^-n\d+$/.test( arg ) ? [ `-n`, arg.slice( 2 ) ] : [ arg ] ) )

    // Note: mri's `unknown` callback halts parsing and returns the callback's value
    // — so we omit it. Unknown flags are handled via collect_passthrough below.
    // mri consumes a boolean's next positional and coerces digit strings to
    // numbers (01 -> 1, large IDs -> 1e+33). Give bare booleans an explicit
    // value for parsing only; agent passthrough retains the original tokens.
    const separator = prepared.indexOf( `--` )
    const booleans = [ ...BOOLEAN_FLAGS, ...local_flags( argv[0] ) ]
    const parseable = prepared.map( ( arg, index ) => {
        if( separator !== -1 && index > separator ) return arg
        const name = arg.replace( /^-+/, `` )
        const boolean = booleans.includes( name ) || arg === `-h` || arg === `-v`
        const explicit_value = [ `true`, `false` ].includes( prepared[ index + 1 ] )
        // `--env-exclude=` (pass everything) would otherwise take the next word as its value
        if( arg === `--env-exclude=` ) return `--env-exclude=,`
        if( arg === `--mounts=` ) return `--mounts=,`
        return arg.startsWith( `-` ) && boolean && !explicit_value ? `${ arg }=true` : arg
    } )
    const parse = tokens => mri( tokens, {
        boolean: [ ...booleans ],
        string: [ ...VALUE_FLAGS ],
        alias: Object.fromEntries( FLAGS.filter( flag => flag.alias ).map( flag => [ flag.alias, flag.name ] ) ),
    } )

    const args = parse( parseable )
    const positionals = args._
    // Agent prompts after -- must not introduce a Babysit command or subcommand.
    // A resume command already selected before -- may still take its ID after it.
    const command_positionals = separator === -1 ? positionals : parse( parseable.slice( 0, separator ) )._
    const verb = command_positionals[0] || null
    const resume_selector = verb === `resume` ? positionals[1] : positionals[2]
    const numbered_resume = ( verb === `resume` || is_agent( verb ) && command_positionals[1] === `resume` )
        && /^\d+$/.test( resume_selector )
    const uses_resume_history = verb === `resume` && !positionals[1] || numbered_resume
    const resume_listing = verb === `resume` && !positionals[1]
    const flags = {
        ...Object.fromEntries( SWITCHES.map( flag => [ flag_key( flag ), args[ flag.name ] || flag.implied_by && args[ flag.implied_by ] || false ] ) ),
        ...Object.fromEntries( GATED.map( flag => [ flag_key( flag ), flag.commands.includes( verb ) && ( args[ flag.name ] || false ) ] ) ),
        // Command-scoped: list and resume history/number selectors consume `--all`, while
        // agent commands retain the raw flag in passthrough below.
        all: ( verb === `list` || verb === `watch` || uses_resume_history ) && ( args.all || false ),
        // `-n N` caps the resume history listing; numbered resumes ignore it.
        limit: resume_listing ? normalise_limit( args.n ) : null,
        name: normalise_session_name( args.name ),
        // Three forms accepted: `--log` (default path), `--log=path`, `--log path`.
        // mri normalises the first two to args.log = '' / args.log = 'path'.
        // false (flag absent) vs string (flag present, possibly empty for default).
        log:  typeof args.log === `string`  ? args.log : false,
        // Alternative config file; resolved against the launch directory now so
        // clones, the monitor, and resume all read the same absolute path.
        config: typeof args.config === `string` && args.config ? resolve( args.config ) : false,
        auth_check_agents: typeof args[ `auth-check-agents` ] === `string` ? args[ `auth-check-agents` ] : false,
        // `babysit config --transcripts PATH|off`: where native transcripts are archived
        transcripts: typeof args.transcripts === `string` ? args.transcripts : false,
        // `babysit config --transcripts-remote PATH|off`: mounted share the archive ships to
        transcripts_remote: typeof args[ `transcripts-remote` ] === `string` ? args[ `transcripts-remote` ] : false,
        // Claude subscription for this launch (babysit auth accounts); false picks by headroom
        account: normalise_account( args.account ),
        // Container DNS preset; false leaves it to the stored session or the default
        dns: normalise_dns( args.dns ),
        // ~/.babysitrc variables kept out of the session; null leaves the choice to the rc and resume
        env_exclude: normalise_env_exclude( args[ `env-exclude` ] ),
        // Named host mounts (babysit mounts); null leaves the choice to resume and fork
        mounts: normalise_mount_names( args.mounts ),
        // Lingering is on by default; --no-linger opts out.
        linger: verb === `auth` && args.linger !== false,
        // Unset: offer the token when missing. --claude-token re-mints, --no-claude-token skips.
        claude_token: verb === `auth` && typeof args[ `claude-token` ] === `boolean` ? args[ `claude-token` ] : undefined,
        // --token-stdin imports a piped setup-token (no TTY, no host claude needed)
        token_stdin: verb === `auth` && ( args[ `token-stdin` ] || false ),
        // --port accepts either PORT or HOSTPORT:CONTAINERPORT. Repeated flags
        // are preserved as an ordered list of Docker publish mappings.
        ports: normalise_port_mappings( args.port ),
    }

    // Sandbox and mudbox describe contradictory mount strategies — fail fast
    // rather than silently picking one in docker/run.js.
    if( flags.sandbox && flags.mudbox ) {
        throw new Error( `--sandbox and --mudbox are mutually exclusive` )
    }

    if( flags.clone && ( flags.sandbox || flags.mudbox ) ) {
        throw new Error( `--clone cannot be combined with --sandbox or --mudbox` )
    }

    // Determine what the user wants to do
    // babysit list
    if( verb === `list` ) return { verb: `list`, agent: null, flags, passthrough: [] }

    // babysit watch — live sessions + account usage
    if( verb === `watch` ) return { verb: `watch`, agent: null, flags, passthrough: [] }

    // babysit audit --config FILE|DIR/ [--yes] — fix yaml for directory launches
    if( verb === `audit` ) return { verb: `audit`, agent: null, flags, passthrough: [] }

    // babysit clean --config FILE|DIR/ [--dry-run] — drop full-line comments and blank lines
    if( verb === `clean` ) return { verb: `clean`, agent: null, flags: { ...flags, dry_run: Boolean( args[ `dry-run` ] ) }, passthrough: [] }

    // babysit init [file.yaml] — write the commented default config
    if( verb === `init` ) return { verb: `init`, agent: null, session_id: positionals[1] || null, flags, passthrough: [] }

    // babysit freeze|unfreeze <number|session_id|name|all>...
    if( verb === `freeze` || verb === `unfreeze` ) {
        if( !positionals[1] && !flags.help ) throw new Error( `Usage: babysit ${ verb } <number|session_id|name|all>...` )
        return { verb, agent: null, session_ids: positionals.slice( 1 ).map( String ), flags, passthrough: [] }
    }

    // babysit archive [<number|session_id|name>...] — none offers sessions idle over 24h
    if( verb === `archive` ) {
        const selector = positionals[1] || null
        return { verb: `archive`, agent: null, session_id: selector, session_ids: positionals.slice( 1 ), flags, passthrough: [] }
    }

    // Recovery options are command-scoped; unknown input must never launch an agent.
    if( verb === `recover` || verb === `close` ) {
        const selector = positionals[1] || null
        // close takes several selectors at once; recover takes one
        const selectors = verb === `close` ? positionals.slice( 1 ) : positionals.slice( 1, 2 )
        const allowed = new Set( [ ...HELP_TOKENS, ...VERSION_TOKENS, ...verb === `recover` && selector !== `init` ? option_tokens( `recover` ) : [] ] )
        const unexpected = prepared.slice( 1 ).filter( argument => !selectors.includes( argument ) && !allowed.has( argument ) )
        if( unexpected.length || positionals.length > selectors.length + 1 ) throw new Error( `Unknown ${ verb } argument: ${ unexpected[0] || positionals[2] }` )
        if( verb === `close` && !selector && !flags.help ) throw new Error( `Usage: babysit close <number|session_id>...` )
        if( args.shutdown && ( selector || args.boot || args.json || args[ `dry-run` ] || args.continue === false ) ) throw new Error( `--shutdown cannot be combined with recovery options` )
        if( args.boot && ( selector || args[ `dry-run` ] ) ) throw new Error( `--boot requires an unfiltered recovery sweep` )
        if( args.notify && ( selector || args.boot || args.shutdown || args.json || args[ `dry-run` ] || args.continue === false ) ) throw new Error( `--notify cannot be combined with recovery options` )
        return {
            verb, agent: null, session_id: selector === `init` && verb === `recover` ? null : selector,
            ...verb === `close` && { session_ids: selectors },
            recover_verb: verb === `recover` && selector === `init` ? `init` : null,
            flags: { ...flags, dry_run: Boolean( args[ `dry-run` ] ), json: Boolean( args.json ), no_continue: args.continue === false, boot: Boolean( args.boot ), shutdown: Boolean( args.shutdown ), notify: Boolean( args.notify ) },
            passthrough: [],
        }
    }

    // babysit shell-init [bash|zsh|fish]
    if( verb === `shell-init` ) {
        const shell = positionals[1] || null
        if( shell && !SHELLS.includes( shell ) ) throw new Error( `Unknown shell: ${ shell }. Use ${ SHELLS.join( `, ` ) }.` )
        return { verb: `shell-init`, agent: null, shell, flags, passthrough: [] }
    }

    // babysit mode — prints host or container
    if( verb === `mode` ) return { verb: `mode`, agent: null, flags, passthrough: [] }

    // babysit config
    if( verb === `config` ) return { verb: `config`, agent: null, flags, passthrough: [] }

    // babysit web init — creates or rotates the host/sidecar capability.
    // babysit web key add|list|remove [NAME] — read-only API keys
    if( verb === `web` ) {
        const [ , web_verb ] = positionals
        const allowed = new Set( [ ...HELP_TOKENS, ...VERSION_TOKENS, ...web_verb === `init` ? option_tokens( `web`, `init` ) : [] ] )
        const key_args = web_verb === `key` ? positionals.slice( 2, 4 ).map( String ) : []
        // babysit web roots [add|remove PATH…]: any number of folder arguments
        const roots_args = web_verb === `roots` ? positionals.slice( 2 ).map( String ) : []
        const unexpected = prepared.slice( 2 ).filter( argument => !allowed.has( argument ) && !key_args.includes( argument ) && !roots_args.includes( argument ) )

        if( !web_verb && ( flags.help || flags.version ) ) {
            return { verb: `web`, web_verb: null, agent: null, flags, passthrough: [] }
        }
        if( !WEB_VERBS.includes( web_verb ) ) throw new Error( `Unknown web command: ${ web_verb || `(missing)` }` )
        if( unexpected.length ) throw new Error( `Unknown web argument: ${ unexpected[0] }` )

        const [ key_action = null, key_name = null ] = key_args
        if( web_verb === `key` && !flags.help ) {
            if( ![ `add`, `list`, `remove` ].includes( key_action ) ) throw new Error( `Usage: babysit web key add|list|remove [NAME]` )
            if( key_action !== `list` && !key_name ) throw new Error( `babysit web key ${ key_action } needs a NAME` )
            if( key_action === `list` && key_name ) throw new Error( `Unknown web argument: ${ key_name }` )
        }

        if( web_verb === `roots` && !flags.help ) {
            const [ action, ...folders ] = roots_args
            if( action && ![ `add`, `remove` ].includes( action ) ) throw new Error( `Usage: babysit web roots [add|remove PATH…]` )
            if( action && !folders.length ) throw new Error( `babysit web roots ${ action } needs a folder` )
            return { verb: `web`, web_verb, roots_action: action || null, roots_folders: folders, agent: null, flags, passthrough: [] }
        }

        return { verb: `web`, web_verb, key_action, key_name, agent: null, flags, passthrough: [] }
    }

    // babysit mounts [list] | add NAME HOST_PATH [CONTAINER_PATH] [--read-only] | remove NAME
    if( verb === `mounts` ) {
        const [ , mount_verb = `list`, ...rest ] = positionals.map( String )
        if( !MOUNT_VERBS.includes( mount_verb ) ) throw new Error( `Unknown mounts command: ${ mount_verb }` )

        // Strict: a mistyped `--readonly` must not quietly add a writable mount
        const allowed = new Set( [ ...HELP_TOKENS, ...mount_verb === `add` ? [ `--read-only` ] : [] ] )
        const unexpected = prepared.slice( 1 ).filter( argument => argument.startsWith( `-` ) && !allowed.has( argument ) )
        if( unexpected.length ) throw new Error( `Unknown mounts argument: ${ unexpected[0] }` )
        if( !flags.help ) {
            const arity = { list: [ 0, 0 ], add: [ 2, 3 ], remove: [ 1, 1 ] }[ mount_verb ]
            if( rest.length < arity[0] || rest.length > arity[1] ) throw new Error( `Usage: babysit mounts ${ { list: `[list]`, add: `add NAME HOST_PATH [CONTAINER_PATH] [--read-only]`, remove: `remove NAME` }[ mount_verb ] }` )
        }
        const [ mount_name = null, mount_source = null, mount_target = null ] = rest
        return { verb, mount_verb, mount_name, mount_source, mount_target, agent: null, flags, passthrough: [] }
    }

    // babysit rename <number|id> <name words…>
    if( verb === `rename` ) {
        const [ , selector, ...words ] = positionals.map( String )
        if( ( !selector || !words.length ) && !flags.help ) throw new Error( `Usage: babysit rename <number|id> <name>` )
        return { verb: `rename`, agent: null, session_id: selector || null, name: words.join( ` ` ), flags, passthrough: [] }
    }

    // babysit mac|windows [add [NAME [HOST]]] (a form fills in the rest) | list | check NAME | forget NAME
    if( Object.hasOwn( REMOTE_VERBS, verb ) ) {
        // Bare `babysit windows` means add: the form asks for everything
        const [ , remote_verb = flags.help || flags.version ? undefined : `add` ] = positionals
        const [ remote_name = null, remote_host = null ] = positionals.slice( 2 ).map( String )

        if( !remote_verb && ( flags.help || flags.version ) ) return { verb, remote_verb: null, agent: null, flags, passthrough: [] }
        if( !REMOTE_VERBS[ verb ].includes( remote_verb ) ) throw new Error( `Unknown ${ verb } command: ${ remote_verb || `(missing)` }` )
        if( !flags.help ) {
            if( [ `forget`, `enable`, `disable` ].includes( remote_verb ) && !remote_name ) throw new Error( `babysit ${ verb } ${ remote_verb } needs a NAME` )
            if( positionals.length > ( remote_verb === `add` ? 4 : 3 ) ) throw new Error( `Unknown ${ verb } argument: ${ positionals[ remote_verb === `add` ? 4 : 3 ] }` )
        }

        return {
            verb, remote_verb, remote_name, remote_host, agent: null, flags, passthrough: [],
            user: typeof args.user === `string` ? args.user : null,
            password_env: typeof args[ `password-env` ] === `string` ? args[ `password-env` ] : null,
            password_stdin: args[ `password-stdin` ] || false,
        }
    }

    // babysit prune [--list]
    if( verb === `prune` ) {
        const allowed = new Set( [ ...option_tokens( `prune` ), ...HELP_TOKENS, ...VERSION_TOKENS ] )
        const unexpected = prepared.slice( 1 ).filter( argument => !allowed.has( argument ) )

        if( unexpected.length ) {
            throw new Error( `Unknown prune argument: ${ unexpected[0] }` )
        }

        return { verb: `prune`, agent: null, flags, passthrough: [] }
    }

    // babysit auth [status|check|init [--remove]] — cache inspection and the
    // scheduled host-level checker that keeps launches on the warm path.
    if( verb === `auth` ) {
        const auth_verb = positionals[1] || `status`
        if( !AUTH_VERBS.includes( auth_verb ) ) throw new Error( `Unknown auth command: ${ auth_verb }. Use ${ AUTH_VERBS.join( `, ` ) }.` )
        // `auth accounts [remove <name>]` lists or drops named Claude tokens
        if( auth_verb === `accounts` ) {
            const [ , , account_verb = null, account_name = null ] = positionals
            if( account_verb && account_verb !== `remove` ) throw new Error( `Unknown auth accounts command: ${ account_verb }. Use babysit auth accounts [remove <name>].` )
            if( account_verb && !account_name ) throw new Error( `Usage: babysit auth accounts remove <name>` )
            if( positionals.length > 4 ) throw new Error( `Unknown auth argument: ${ positionals.at( -1 ) }` )
            return { verb: `auth`, auth_verb, account_verb, account_name, agent: null, flags, passthrough: [] }
        }

        // `auth check <agent> --force` re-verifies one agent now; a session
        // monitor runs it when the agent's pane shows a lost login
        const auth_agent = auth_verb === `check` ? positionals[2] || null : null
        if( positionals.length > ( auth_agent ? 3 : 2 ) ) throw new Error( `Unknown auth argument: ${ positionals.at( -1 ) }` )
        if( auth_agent && !is_agent( auth_agent ) ) throw new Error( `Unknown agent: ${ auth_agent }` )
        return { verb: `auth`, auth_verb, agent: auth_agent && canonical_agent( auth_agent ), flags: { ...flags, force: Boolean( args.force ) }, passthrough: [] }
    }

    // babysit doctor --auth [agent|all] [--refresh]
    if( verb === `doctor` ) {
        return {
            verb: `doctor`,
            agent: null,
            auth_agent: positionals[1] || `all`,
            flags,
            passthrough: [],
        }
    }

    // babysit update — the only update path: deps check + git pulls + docker
    // pull + host agent CLI updates. Regular subcommands no longer auto-update.
    if( verb === `update` ) return { verb: `update`, agent: null, flags, passthrough: [] }

    // babysit __monitor <id> — internal verb spawned by cmd_start so the
    // monitor outlives the foreground process. Not surfaced in --help.
    if( verb === `__monitor` ) {
        return {
            verb: `__monitor`,
            agent: null,
            session_id: positionals[1],
            monitor_token: positionals[2] || null,
            flags,
            passthrough: [],
        }
    }

    // babysit open <id>
    if( verb === `open` ) return { verb: `open`, agent: null, session_id: positionals[1], flags, passthrough: [] }

    // babysit restart <number|session_id|all>... [--force] [--detach] [--continue] [--account NAME]
    if( verb === `restart` ) {
        const selector = positionals[1] || null
        const selectors = positionals.slice( 1 )
        // Restart never took --version; --account is matched with its value below
        const allowed = new Set( [ ...HELP_TOKENS, ...option_tokens( `restart` ).filter( token => token !== `--account` ) ] )
        // `--account NAME` / `--account=NAME` switch the Claude subscription on the way
        const account_value = prepared.findIndex( ( argument, index ) => index > 0 && prepared[ index - 1 ] === `--account` )
        const is_account = ( argument, index ) => argument === `--account` || argument.startsWith( `--account=` ) || index === account_value
        // Indexes below are shifted by the slice: prepared[0] is the verb
        const unexpected = prepared.slice( 1 ).filter( ( argument, index ) => !selectors.includes( argument ) && !allowed.has( argument ) && !is_account( argument, index + 1 ) )
        if( unexpected.length ) throw new Error( `Unknown restart argument: ${ unexpected[0] }` )
        if( !selector && !flags.help ) throw new Error( `Usage: babysit restart <number|session_id|all>... [--force] [--detach] [--continue] [--account <name>]` )
        if( selectors.includes( `all` ) && selectors.length > 1 ) throw new Error( `restart all takes no other selectors` )
        return { verb: `restart`, agent: null, session_id: selector, session_ids: selectors, flags: { ...flags, force: Boolean( args.force ), detach: Boolean( args.detach ), continue_prompt: Boolean( args.continue ), no_continue: args.continue === false }, passthrough: [] }
    }

    // babysit fork <number|session_id> [agent] [start flags] [-- agent args]
    if( verb === `fork` ) {
        const selector = command_positionals[1] === undefined ? null : String( command_positionals[1] )
        const agent_word = command_positionals[2] || null
        const agent = agent_word && canonical_agent( agent_word )
        if( agent && !is_agent( agent ) ) throw new Error( retired_agent_message( agent ) || `Unknown agent: ${ agent }` )
        if( command_positionals.length > 3 ) throw new Error( `Unknown fork argument: ${ command_positionals[3] }` )
        if( !selector && !flags.help ) throw new Error( `Usage: babysit fork <number|session_id> [agent] [flags]` )
        if( args.share && args.clone ) throw new Error( `--share and --clone are mutually exclusive` )
        if( args.regular && ( args.sandbox || args.mudbox ) ) throw new Error( `--regular cannot be combined with --sandbox or --mudbox` )

        const negations = [ ...FORK_NEGATABLE_FLAGS, `history` ].map( flag => `no-${ flag }` )
        const fork_flags = local_flags( `fork` )
        return {
            verb: `fork`,
            agent,
            session_id: selector,
            flags: {
                ...flags,
                share: Boolean( args.share ),
                takeover: Boolean( args.takeover ),
                regular: Boolean( args.regular ),
                history: args.history !== false,
                // --no-yolo etc.: drop that switch even though the parent had it
                unset: FORK_NEGATABLE_FLAGS.filter( flag => args[ flag ] === false ),
            },
            passthrough: collect_passthrough( prepared.slice( 1 ), agent_word, selector, [ ...fork_flags, ...negations ] ),
        }
    }

    // babysit resume <id> [--yolo] [extra flags…]
    if( verb === `resume` ) {
        const [ , session_id ] = positionals
        return {
            verb: `resume`,
            agent: null,
            session_id,
            flags,
            passthrough: collect_passthrough(
                prepared,
                null,
                session_id,
                uses_resume_history ? [ `all`, `n` ] : []
            ),
        }
    }

    // babysit <agent> [resume <id>] [--flags]
    if( verb && is_agent( verb ) ) {

        const agent = canonical_agent( verb )
        let sub_verb = `start`
        let session_id = null

        // babysit claude resume <id>
        if( command_positionals[1] === `resume` ) {
            sub_verb = `resume`
            session_id = positionals[2]
        }

        // Collect passthrough args (unknown flags for the agent CLI).
        // Drop the session id when present so the agent adapter is the only place
        // that injects the resume flag — otherwise the id appears twice.
        const passthrough = collect_passthrough( prepared, verb, session_id, numbered_resume ? [ `all`, `n` ] : [] )
        if( flags.account && !has_logins( agent ) ) assert_account_support( agent )

        return { verb: sub_verb, agent, session_id, flags, passthrough }

    }

    // No agent or subcommand: bare words are a session name and the launch menu opens,
    // with Babysit's own flags (name, ports, log, switches) carried into it. Flags the
    // menu cannot place are explained here, never answered with a silent help screen.
    if( flags.help || flags.version ) return { verb: `help`, agent: null, flags, passthrough: [] }

    const own = new Set( [ ...KNOWN_FLAGS, ...BOOLEAN_FLAGS, `h`, `v`, `n` ] )
    const unknown = Object.keys( args ).filter( key => key !== `_` && !own.has( key ) )
    if( unknown.length ) {
        const shown = unknown.map( key => key.length === 1 ? `-${ key }` : `--${ key }` )
        throw new Error( `Unknown flag${ shown.length > 1 ? `s` : `` }: ${ shown.join( `, ` ) }. Without an agent babysit only takes its own flags (--name, --port, --log, --yolo, --docker, --clone, ...); agent flags go after the agent, e.g. babysit claude ${ shown[0] }. See babysit --help.` )
    }

    // `--name` wins; otherwise the bare words name the session (`babysit My Blog`)
    if( flags.name === false && command_positionals.length ) flags.name = normalise_session_name( command_positionals.join( ` ` ) )
    return { verb: `launch`, agent: null, flags, passthrough: [] }

}

/**
 * Validate and normalize a human-readable session name.
 * All-digit names are reserved for global active-list selectors such as
 * `babysit open 2`, so accepting one here would make it impossible to reopen
 * reliably by name.
 *
 * @param {string|string[]|undefined} value - Parsed --name value
 * @returns {string|false} Normalized name, or false when omitted
 */
const normalise_session_name = ( value ) => {

    if( value === undefined ) return false
    if( Array.isArray( value ) ) throw new Error( `--name may only be provided once` )

    const name = value.trim()

    if( !name ) throw new Error( `--name requires a non-empty value` )
    if( /^\d+$/.test( name ) ) throw new Error( `--name cannot contain only digits; numbers are reserved for \`babysit open N\`` )
    if( UNSAFE_NAME.test( name ) ) throw new Error( `--name cannot contain control characters` )

    return name

}

/**
 * Validate `--account NAME`; the registry checks that it exists at launch.
 * @param {string|string[]|undefined} value - Parsed --account value
 * @returns {string|false} Account name, or false when omitted
 */
const normalise_account = ( value ) => {

    if( value === undefined ) return false
    if( Array.isArray( value ) ) throw new Error( `--account may only be provided once` )
    if( !value.trim() ) throw new Error( `--account requires an account name (babysit auth accounts)` )

    return value.trim()

}

/**
 * Validate `-n N` for the resume history listing.
 * @param {string|undefined} value - Parsed -n value
 * @returns {number|null} Positive row count, or null when omitted
 */
const normalise_limit = ( value ) => {

    if( value === undefined ) return null
    if( !/^[1-9]\d*$/.test( String( value ) ) ) throw new Error( `-n requires a positive whole number of rows` )

    return Number( value )

}

/**
 * Collect arguments that are not babysit flags — these pass through to the agent CLI
 * @param {string[]} argv - Raw argv
 * @param {string} agent_name - The agent name (to skip)
 * @param {string|null} [session_id] - Resume session id to drop from passthrough
 * @param {string[]} [command_flags] - Extra flags consumed by this command
 * @returns {string[]}
 */
const collect_passthrough = ( argv, agent_name, session_id = null, command_flags = [] ) => {

    const passthrough = []
    let skip_next = false
    let selector_consumed = false
    let literal_passthrough = null

    for( const [ index, arg ] of argv.entries() ) {

        if( skip_next ) {
            skip_next = false
            continue
        }

        // After --, only the unconsumed selector belongs to Babysit. Everything
        // else is literal agent input, including flag names and repeated IDs.
        if( arg === `--` && !literal_passthrough ) {
            literal_passthrough = []
            continue
        }

        // Skip the agent name and verb only in the command portion.
        if( !literal_passthrough && agent_name && arg === agent_name ) continue
        if( !literal_passthrough && arg === `resume` ) continue

        // Skip the resume session id (the agent adapter injects it via flags.resume)
        if( session_id && !selector_consumed && arg === session_id ) {
            selector_consumed = true
            continue
        }

        if( literal_passthrough ) {
            literal_passthrough.push( arg )
            continue
        }

        // Skip known babysit flags. For value-taking flags written without `=`,
        // we also need to drop the following token — otherwise `--log foo.log`
        // leaks `foo.log` into the agent's argv.
        const [ clean ] = arg.replace( /^-+/, `` ).split( `=` )
        if( KNOWN_FLAGS.includes( clean ) || command_flags.includes( clean ) ) {
            if( VALUE_FLAGS.includes( clean ) && !arg.includes( `=` ) ) skip_next = true
            continue
        }

        // Skip -h and -v aliases
        if( arg === `-h` || arg === `-v` ) continue

        // Everything else is passthrough
        passthrough.push( arg )

        // A flag value is agent input even when it equals the session number,
        // agent name, or a Babysit verb. Preserve the pair before inspecting
        // further positional tokens, including flags before the selector.
        const next = argv[ index + 1 ]
        if( arg.startsWith( `-` ) && !arg.includes( `=` ) && !clean.startsWith( `no-` )
            && !BOOLEAN_FLAGS.includes( clean ) && next && !next.startsWith( `-` ) ) {
            passthrough.push( next )
            skip_next = true
        }
    }

    // A separator with no remaining input is inert; forwarding it would mark
    // an otherwise replayable resume as containing unsupported agent arguments.
    return literal_passthrough?.length ? [ ...passthrough, `--`, ...literal_passthrough ] : passthrough

}

/**
 * Rewrite `--log` (no value, no `=`) as `--log=` before mri parses argv.
 * Without this, mri's `string` mode would consume the *next* token as the
 * value — even when that token is itself a flag like `--yolo`. After the
 * rewrite mri sees an empty string and we treat that as "use the default
 * log path".
 *
 * Idempotent on `--log=...` and `--log <value>` forms — only the standalone
 * `--log` shape is affected.
 *
 * @param {string[]} argv
 * @returns {string[]}
 */
const normalise_value_flags = ( argv ) => {

    const out = []

    for( let i = 0; i < argv.length; i++ ) {

        const arg = argv[i]

        if( OPTIONAL_FLAGS.some( name => arg === `--${ name }` ) ) {

            const next = argv[i + 1]
            const has_value = next !== undefined && !next.startsWith( `-` )
            out.push( has_value ? arg : `${ arg }=` )
            continue

        }

        out.push( arg )

    }

    return out

}
