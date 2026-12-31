import { SUPPORTED_AGENTS } from '../agents/index.js'
import { DEVICE_KINDS, DEVICE_NAMES } from '../devices/kinds.js'

/*
 * The one registry of Babysit's own flags and commands. The parser's flag
 * lists, help rows, README check, launcher toggles, launch yaml mapping and
 * the session-modifier conversion are all derived from it.
 *
 * Flags
 *   name       long name without dashes (one letter means `-n` style)
 *   alias      one-letter alias (`-h`)
 *   type       boolean | value | optional (a bare `--log` means "default")
 *   scope      global  consumed anywhere, never reaches the agent
 *              launch  babysit <agent> / resume / fork / launch menu; consumed anywhere
 *              command belongs to `commands`; parsed everywhere so it never reads the
 *                      next word as its value, but an agent still receives it
 *              local   belongs to `commands`; parsed only when argv[0] is that command
 *              container  parsed by the in-session helpers, not by parse_args
 *   commands   verbs a command or local flag belongs to
 *   gated      appears in cmd.flags as `verb in commands && args.flag`
 *   implied_by flag that also switches this one on (--devices -> --adb, --ios, --mac)
 *   key        cmd.flags key when it is not the snake_case name
 *   arg        value placeholder in help (`--name NAME`)
 *   usage      help usage when it is not `--name [ARG]`
 *   summary    one-line description: babysit --help, README flag table, agent help
 *   rows       several [ usage, summary ] help rows instead of usage + summary
 *   yaml       `launch:` key in babysit.yaml (toggle for booleans)
 *   yaml_note  comment written above the key by babysit init
 *   yaml_template  false keeps the key out of the babysit init template (still accepted)
 *   modifier   stored session modifier (babysit list flags, resume, recovery)
 *   negatable  `babysit fork --no-X` drops it from the parent
 *   menu       launch menu switch: { group: top|advanced, rank, label }
 *
 * Commands
 *   name       argv[0] (`start`, `launch` and `launch_dir` are parsed verbs, not words)
 *   context    host | container (in-session helpers dispatched before parse_args)
 *   deps       needs the dependency check before it runs
 *   quiet      never starts a background auto-update (web: the dispatcher starts its own,
 *              scoped; auth: its checker's oneshot unit would kill the update mid-install)
 *   hidden     internal, not in help
 *   usage      overview rows [ synopsis, text ]; text may continue on `\n` lines
 *   options    help option rows [ usage, text ]; text null = accepted, undocumented.
 *              Every --flag token in a usage must exist in FLAGS (tested).
 *   subcommands  { name: { options } } for `<command> <sub>` pages and parsing
 */

export const FLAGS = [

    // Launch switches. Order is the yaml order, the launch_flags order, and the help order.
    { name: `yolo`, type: `boolean`, scope: `launch`, yaml: `yolo`, modifier: `yolo`, negatable: true, menu: { group: `top`, rank: 3, label: `YOLO` },
        summary: `Maximum autonomy: skip agent permission prompts, AGENT_AUTONOMY_MODE=yolo` },
    { name: `docker`, type: `boolean`, scope: `launch`, yaml: `docker`, modifier: `docker`, negatable: true, menu: { group: `top`, rank: 1 },
        yaml_note: `Mounts the host Docker socket (sibling containers); agents always run in a container.`,
        summary: `Mount the host Docker socket (controls the host daemon, even in sandbox)` },
    ...DEVICE_KINDS.map( ( { name, label, summary }, index ) => ( {
        name, type: `boolean`, scope: `launch`, yaml: name, modifier: name, negatable: true, implied_by: `devices`, menu: { group: `advanced`, label }, summary,
        ...index === 0 && { yaml_note: `${ DEVICE_KINDS.map( kind => kind.note ).join( `, ` ) }; devices turns on every kind.` },
    } ) ),
    { name: `devices`, type: `boolean`, scope: `launch`, yaml: `devices`, menu: { group: `top`, rank: 2, label: `Devices` },
        summary: `Every device kind: ${ DEVICE_NAMES.map( name => `--${ name }` ).join( `, ` ).replace( /, ([^,]+)$/, ` and $1` ) }` },
    { name: `clone`, type: `boolean`, scope: `launch`, yaml: `clone`, modifier: `clone`, menu: { group: `top`, rank: 4 },
        summary: `Work in a durable copy; the original stays reachable at /original (read-only for Babysit Web colleagues)` },
    { name: `loop`, type: `boolean`, scope: `launch`, yaml: `loop`, modifier: `loop`, negatable: true, menu: { group: `top`, rank: 5 },
        summary: `When idle, type ./LOOP.md, ~/.agents/LOOP.md, or "Keep going"` },
    { name: `sandbox`, type: `boolean`, scope: `launch`, yaml: `mode`, modifier: `sandbox`,
        summary: `No workspace mount; the container and its files are thrown away` },
    { name: `mudbox`, type: `boolean`, scope: `launch`, yaml: `mode`, modifier: `mudbox`,
        summary: `Read-only workspace mount` },
    { name: `ignore-host-agents-md`, type: `boolean`, scope: `launch`, yaml: `ignore_host_agents_md`, modifier: `ignore-host-agents-md`, menu: { group: `advanced`, label: `Ignore host AGENTS.md` },
        summary: `Leave out host instructions, skills, preferences, and ~/.babysitrc setup; keep credentials` },
    { name: `read-transcripts`, type: `boolean`, scope: `launch`, yaml: `read_transcripts`, modifier: `read-transcripts`, negatable: true, menu: { group: `advanced`, label: `Read transcripts` },
        summary: `Mount every Babysit transcript, local archive and remote share, read-only at /transcripts` },
    { name: `host`, type: `boolean`, scope: `launch`, yaml: `host`, yaml_template: false, modifier: `host`, menu: { group: `advanced`, label: `Host (experimental)` },
        summary: `Experimental, Linux; Claude, Codex: run the agent on this machine, no container (no docker, devices or ports; sandbox/mudbox: guard rails, not isolation)` },
    { name: `yes`, type: `boolean`, scope: `launch`,
        summary: `Skip clone safety and --config DIR/ confirmation prompts; with "audit", apply required fixes` },

    // Launch values
    { name: `name`, type: `value`, scope: `launch`, arg: `NAME`,
        summary: `Human-readable session name (shown in babysit list, usable with open)` },
    { name: `config`, type: `value`, scope: `launch`, arg: `FILE`,
        summary: `Use FILE instead of ./babysit.yaml; kept on resume and in clones` },
    { name: `port`, type: `value`, scope: `launch`, key: `ports`, yaml: `ports`, rows: [
        [ `--port PORT`, `Publish host PORT to the same container port; repeatable` ],
        [ `--port H:C`, `Publish host port H to container port C` ],
    ] },
    { name: `log`, type: `optional`, scope: `launch`, yaml: `log`, usage: `--log[=PATH]`,
        summary: `Append raw tmux output to PATH (default .YYYY_MM_DD_HH_MM.babysit.log)` },
    { name: `account`, type: `value`, scope: `launch`, arg: `NAME`,
        summary: `Claude, Codex, Antigravity: start on this subscription; default is the first in your order with room` },
    { name: `dns`, type: `value`, scope: `launch`, arg: `PRESET`,
        summary: `Container DNS: cf-malware (default; Cloudflare 1.1.1.2, malware blocked), cf-general, google, or host` },
    { name: `env-exclude`, type: `value`, scope: `launch`, arg: `KEYS`,
        summary: `Keep these ~/.babysitrc variables out of the session (comma list, empty passes all); default: groups marked default: false` },
    { name: `mounts`, type: `value`, scope: `launch`, arg: `NAMES`,
        summary: `Bind these named host mounts (babysit mounts; comma list, empty for none); resume and fork keep the session's` },

    // `babysit config` settings; consumed anywhere like launch flags
    { name: `transcripts`, type: `value`, scope: `global`, commands: [ `config` ] },
    { name: `transcripts-remote`, type: `value`, scope: `global`, commands: [ `config` ] },
    { name: `auth-check-agents`, type: `value`, scope: `global`, commands: [ `config` ] },

    // Command flags
    { name: `auth`, type: `boolean`, scope: `command`, commands: [ `doctor` ], gated: true,
        summary: `With "babysit doctor", make real model-backed auth checks` },
    { name: `refresh`, type: `boolean`, scope: `command`, commands: [ `doctor` ], gated: true,
        summary: `With "babysit doctor --auth", bypass the 12-hour success cache` },
    { name: `remove`, type: `boolean`, scope: `command`, commands: [ `auth`, `web` ], gated: true,
        summary: `With "babysit auth init", uninstall the scheduled checker` },
    { name: `linger`, type: `boolean`, scope: `command`, commands: [ `auth` ], usage: `--no-linger`,
        summary: `With "babysit auth init", do not enable loginctl lingering (checks then stop at logout)` },
    { name: `claude-token`, type: `boolean`, scope: `command`, commands: [ `auth` ],
        summary: `With "babysit auth init", mint a new Claude setup-token even if one is set (--no-claude-token skips)` },
    { name: `token-stdin`, type: `boolean`, scope: `command`, commands: [ `auth` ],
        summary: `With "babysit auth init --claude-token", read the token from a pipe (no TTY or host claude needed)` },
    { name: `all`, type: `boolean`, scope: `command`, commands: [ `list`, `watch`, `resume` ],
        summary: `With "list", show full details; with "resume [number]", use every workspace and show every row` },
    { name: `n`, type: `value`, scope: `command`, commands: [ `resume` ], key: `limit`, arg: `N`,
        summary: `With "resume", show N history rows (default 10)` },
    { name: `user`, type: `value`, scope: `command`, commands: [ `mac`, `windows` ], arg: `USER`,
        summary: `With "mac add" / "windows add", the account to log in as (default: your username)` },
    { name: `password-env`, type: `value`, scope: `command`, commands: [ `mac`, `windows` ], arg: `VAR`,
        summary: `With "mac add" / "windows add", read the account password from environment variable VAR` },
    { name: `password-stdin`, type: `boolean`, scope: `command`, commands: [ `mac`, `windows` ],
        summary: `With "mac add" / "windows add", read the account password from a pipe` },
    { name: `read-only`, type: `boolean`, scope: `command`, commands: [ `mounts` ], gated: true,
        summary: `With "mounts add", sessions get the folder read-only` },
    { name: `dry-run`, type: `boolean`, scope: `command`, commands: [ `recover`, `clean` ],
        summary: `With "recover", inspect without restarting` },
    { name: `json`, type: `boolean`, scope: `command`, commands: [ `recover` ],
        summary: `With "recover", print machine-readable results` },
    { name: `continue`, type: `boolean`, scope: `command`, commands: [ `recover`, `restart` ], usage: `--no-continue`,
        summary: `With "recover", reopen without submitting a continuation` },
    { name: `list`, type: `boolean`, scope: `command`, commands: [ `prune` ], gated: true,
        summary: `With "prune", list clone workspaces and directory sizes` },
    { name: `boot`, type: `boolean`, scope: `command`, commands: [ `recover` ] },
    { name: `shutdown`, type: `boolean`, scope: `command`, commands: [ `recover` ] },
    { name: `notify`, type: `boolean`, scope: `command`, commands: [ `recover` ] },
    { name: `watch`, type: `boolean`, scope: `command`, commands: [ `list` ], gated: true },
    { name: `force`, type: `boolean`, scope: `command`, commands: [ `auth`, `restart` ] },
    { name: `detach`, type: `boolean`, scope: `command`, commands: [ `restart` ] },

    // Parsed only after their own command word
    { name: `share`, type: `boolean`, scope: `local`, commands: [ `fork` ] },
    { name: `takeover`, type: `boolean`, scope: `local`, commands: [ `fork` ] },
    { name: `regular`, type: `boolean`, scope: `local`, commands: [ `fork` ] },
    { name: `history`, type: `boolean`, scope: `local`, commands: [ `fork` ] },
    { name: `usage`, type: `boolean`, scope: `local`, commands: [ `watch` ], gated: true },
    { name: `interactive`, type: `boolean`, scope: `local`, commands: [ `watch` ], gated: true },
    { name: `auto`, type: `boolean`, scope: `local`, commands: [ `update` ], gated: true },
    { name: `global`, type: `boolean`, scope: `local`, commands: [ `init` ], gated: true },

    // In-session helpers parse their own argv
    { name: `status`, type: `value`, scope: `container`, commands: [ `effort`, `model`, `exit`, `stuck`, `reset`, `loop`, `ask`, `artifact` ] },
    { name: `title`, type: `value`, scope: `container`, commands: [ `artifact` ] },
    { name: `ask`, type: `boolean`, scope: `container`, commands: [ `artifact` ] },
    { name: `sort`, type: `value`, scope: `container`, commands: [ `model` ] },
    { name: `limit`, type: `value`, scope: `container`, commands: [ `model` ] },

    { name: `help`, alias: `h`, type: `boolean`, scope: `global`, usage: `-h, --help`, summary: `Show this help` },
    { name: `version`, alias: `v`, type: `boolean`, scope: `global`, usage: `-v, --version`, summary: `Show version` },

]

export const COMMANDS = [

    { name: `launch`, deps: false, usage: [ [ `babysit ["session name"]`, `Open the interactive launch menu` ] ] },
    { name: `start`, deps: true, usage: [
        [ `babysit <agent> [flags]`, `Start a new session` ],
        [ `babysit <agent> resume <id|number>`, `Resume a previous session` ],
    ] },
    { name: `init`, usage: [
        [ `babysit init [file.yaml]`, `Write a default config; asks for the file name and launch settings` ],
        [ `babysit init --global`, `Write ~/.babysitrc.yaml, the global layer under every babysit.yaml; asks before overwriting` ],
    ], options: [
        [ `--global`, `Write ~/.babysitrc.yaml instead: defaults < it < babysit.yaml < flags` ],
    ] },
    { name: `launch_dir`, deps: true, usage: [ [ `babysit --config DIR/ [--yes]`, `Start one detached session per DIR/*.yaml, skipping running ones` ] ] },
    { name: `audit`, usage: [ [ `babysit audit --config FILE|DIR/`, `Fix yaml files so babysit --config DIR/ accepts them; --yes, comments kept` ] ], options: [
        [ `--yes`, `Apply every fix without asking, add nothing.\nA missing agent still needs a terminal.` ],
    ] },
    { name: `clean`, usage: [ [ `babysit clean --config FILE|DIR/`, `Strip full-line comments and blank lines from config yaml; inline comments stay` ] ], options: [
        [ `--dry-run`, `Report what would be removed without writing` ],
    ] },
    { name: `list`, deps: true, usage: [ [ `babysit list [--all]`, `List active sessions and launch flags` ] ], options: [
        [ `--all`, `Add tmux attachment, session IDs, and tmux names` ],
    ] },
    { name: `watch`, deps: true, usage: [
        [ `babysit watch [--usage|--all]`, `Live sessions with usage headroom (--usage: usage only, --all: both)` ],
        [ `babysit watch --interactive`, `Same; navigable in any terminal (arrows + enter or a number opens a session, detaching comes back here), this forces it` ],
    ], options: [
        [ `--usage`, `Only the usage panel` ],
        [ `--all`, `Session tree plus the usage panel` ],
        [ `--interactive`, `Force the navigation keys (always on in a terminal: arrows + enter, or a number; ? lists them)` ],
    ] },
    { name: `open`, deps: true, usage: [ [ `babysit open [id|name|number]`, `Attach to an active session; with shell-init, detaching lands in its workspace` ] ] },
    { name: `shell-init`, quiet: true, usage: [ [ `babysit shell-init [bash|zsh|fish]`, `Shell function so open can cd: eval "$(babysit shell-init)" in your rc` ] ] },
    { name: `resume`, deps: true, usage: [ [ `babysit resume [id|number] [flags]`, `List this workspace's sessions or resume one` ] ], options: [
        [ `--all`, `Every workspace and every row (numbers then refer to this listing)` ],
        [ `-n N`, `Show N rows instead of 10` ],
    ] },
    { name: `fork`, deps: true, usage: [ [ `babysit fork <number|id> [agent]`, `Continue a session in a new one (share or clone the tree, chat kept); --takeover` ] ], options: [
        [ `--share | --clone`, `Pick the filesystem without asking` ],
        [ `--yes`, `Take the defaults (as does --yolo); required on non-interactive stdin without --share/--clone` ],
        [ `--no-history`, `Start a fresh conversation` ],
        [ `--takeover`, `Close the live parent once the fork runs (otherwise: Close #N? [y/N])` ],
        [ `--regular | --sandbox | --mudbox`, `Switch mode` ],
        [ FLAGS.filter( flag => flag.negatable ).map( flag => `--no-${ flag.name }` ).join( `, ` ), `Drop a flag the parent had` ],
        [ `--account NAME`, `Claude subscription; a Claude → Claude fork otherwise keeps the parent's` ],
    ] },
    { name: `prune`, usage: [ [ `babysit prune [--list]`, `Prune unused Docker data and clone workspaces` ] ], options: [
        [ `--list`, `Only show the reclaimable estimates and clone workspaces (no prompts)` ],
    ] },
    { name: `recover`, quiet: true, usage: [
        [ `babysit recover [id|number]`, `Recover interrupted sessions, detached` ],
        [ `babysit recover init`, `Install this account's Ubuntu boot recovery service` ],
    ], options: [
        [ `--dry-run`, `Show candidates and blockers; change nothing` ],
        [ `--json`, `Machine-readable results` ],
        [ `--no-continue`, `Reopen without sending the continuation message` ],
        // Services only: the unfiltered sweep at boot, the stamp at shutdown,
        // the reboot notice held behind a logind delay lock
        [ `--boot`, null ],
        [ `--shutdown`, null ],
        [ `--notify`, null ],
    ], subcommands: { init: {} } },
    { name: `close`, usage: [ [ `babysit close <number|id>...`, `Close intentionally; disable recovery for these launches` ] ] },
    { name: `restart`, usage: [ [ `babysit restart <number|id|all>...`, `Rebuild idle session(s) on the current image, keeping the conversation; a terminal can change switches first` ] ], options: [
        [ `--force`, `Restart even when busy or without a captured id` ],
        [ `--detach`, `Return instead of attaching` ],
        [ `--continue`, `Tell the agent to continue unfinished work once it is back` ],
        [ `--no-continue`, `Restart without asking about the continue message` ],
        [ `--account NAME`, `Claude: this subscription instead of the first in your order with room\n(with several sessions or "all": its Claude sessions only)` ],
    ] },
    { name: `queue`, usage: [
        [ `babysit queue <number|id> ["text"]`, `Queue a message for the next idle; --at HH:MM, --repeat, --interrupt` ],
        [ `babysit queue [<number|id>] --list`, `Show one thread's queue, or every live thread's; --remove N, --clear, --pause, --resume` ],
    ] },
    { name: `share`, usage: [
        [ `babysit share`, `List artifacts your agents published, with their public links` ],
        [ `babysit share <number|id> [--for 24h|7d|30d] [--password]`, `Make an artifact public (frozen copy, anyone with the link, or with the password); always asks y/N` ],
        [ `babysit share password <number|id>`, `Put a live public link behind a new password` ],
        [ `babysit share revoke <number|id>`, `Take a public link down at once` ],
    ], subcommands: { password: {}, revoke: {} } },
    { name: `rename`, usage: [ [ `babysit rename <number|id> <name>`, `Rename a session's thread (list, watch, web and the tmux bar)` ] ] },
    { name: `archive`, usage: [ [ `babysit archive [<number|id>...]`, `Dim sessions and sink them to the bottom of babysit list; none offers the grey-dot ones; open un-archives` ] ] },
    { name: `freeze`, usage: [ [ `babysit freeze <number|id|all>...`, `Pause session containers in place (docker pause); unfreeze resumes them` ] ] },
    { name: `unfreeze` },
    { name: `config`, usage: [
        [ `babysit config`, `Show settings and setup status` ],
        [ `babysit config --transcripts PATH`, `Archive agent transcripts in PATH (off disables; default ~/.babysit/transcripts)` ],
        [ `babysit config --transcripts-remote PATH`, `Also ship the archive to a mounted share at PATH (off unbinds)` ],
    ] },
    { name: `mode`, quiet: true, usage: [ [ `babysit mode`, `Print container inside a babysit agent container; host anywhere else, --host sessions included` ] ] },
    { name: `web`, quiet: true, usage: [
        [ `babysit web init [--remove]`, `Initialize or rotate babysit-web access; installs (or removes) the host dispatcher service` ],
        [ `babysit web serve`, `Run the host dispatcher in the foreground (what the service runs)` ],
        [ `babysit web key add|list|remove`, `Read-only API keys for the babysit-web JSON API` ],
        [ `babysit web roots [add|remove PATH…]`, `Folders the web may launch sessions in (no roots = no web launches)` ],
        [ `babysit web user list|add|edit|invite|disable|enable`, `Colleagues who sign in to Babysit Web with their own grants` ],
    ], subcommands: {
        init: { options: [
            [ `--remove`, `Uninstall the dispatcher service (web access and running sessions stay)` ],
        ] },
        key: {},
        roots: {},
        serve: {},
        user: {},
    } },
    { name: `mac`, usage: [
        [ `babysit mac [add [NAME]]`, `Register or update a remote Mac for --mac / --devices sessions (asks for host, user, password)` ],
        [ `babysit mac list|check|enable|disable|forget`, `List, verify (installs the ssh key), choose which Macs sessions get secrets for, or remove Macs` ],
    ], subcommands: { add: {}, list: {}, check: {}, enable: {}, disable: {}, forget: {} } },
    { name: `windows`, usage: [
        [ `babysit windows [add [NAME]]`, `Register or update a Windows PC for --windows / --devices sessions (asks for host, user, password)` ],
        [ `babysit windows list|check|enable|disable|forget`, `List, verify (installs the ssh key), choose which PCs sessions get secrets for, or remove PCs` ],
    ], subcommands: { add: {}, list: {}, check: {}, enable: {}, disable: {}, forget: {} } },
    { name: `mounts`, usage: [
        [ `babysit mounts [list]`, `Named host folders sessions may bind (from ~/.babysitrc.yaml)` ],
        [ `babysit mounts add NAME HOST_PATH [CONTAINER_PATH] [--read-only]`, `Offer a host folder by name, at /mnt/NAME unless given; host only` ],
        [ `babysit mounts remove NAME`, `Stop offering it; sessions that had it lose it on their next start` ],
    ], subcommands: { list: {}, add: {}, remove: {} } },
    { name: `doctor`, deps: true, usage: [ [ `babysit doctor --auth [agent|all]`, `Verify real agent authentication` ] ], options: [
        [ `--auth`, `Run the authentication diagnostic (required)` ],
        [ `--refresh`, `Ignore the 12h cache and probe again` ],
    ] },
    { name: `auth`, quiet: true, deps: true, usage: [
        [ `babysit auth [status]`, `Show cached authentication ages and the checker state` ],
        [ `babysit auth check [agent] [--force]`, `Re-verify logins quietly (what the checker runs); --force probes now` ],
        [ `babysit auth init [--remove]`, `Install (or remove) the 10-minute host-level auth checker\nLinux: also enables user lingering; --no-linger opts out\nOffers a one-year Claude token (claude setup-token) when none is set` ],
        [ `babysit auth accounts [remove NAME]`, `Claude subscriptions; add one with auth init --claude-token --name NAME` ],
    ], subcommands: {
        status: {},
        check: { options: [
            [ `agent`, `Check only this agent (${ SUPPORTED_AGENTS.join( `, ` ) })` ],
            [ `--force`, `Probe now regardless of age (session monitors use this)` ],
        ] },
        init: { options: [
            [ `--remove`, `Uninstall the checker (the Claude token stays)` ],
            [ `--no-linger`, `Linux: leave lingering as it is (without it, checks stop when you log out;\nundo an earlier enable with loginctl disable-linger)` ],
            [ `--claude-token`, `Mint a new Claude token even if one is set (e.g. after an alert)` ],
            [ `--no-claude-token`, `Skip the Claude token step` ],
            [ `--name NAME`, `Save the token as an extra Claude account; installs no checker` ],
            [ `--token-stdin`, `Read the token from stdin (with --claude-token); installs no checker` ],
        ] },
        accounts: {},
    } },
    { name: `update`, quiet: true, usage: [
        [ `babysit update`, `Refresh babysit, ~/.agents, docker image, running web (verbose)` ],
        [ `babysit update --auto`, `Ask to turn the hourly background update on (default) or off` ],
    ] },
    { name: `__monitor`, quiet: true, hidden: true },
    { name: `__web-op`, quiet: true, hidden: true },
    { name: `__repo-sync`, quiet: true, hidden: true },
    { name: `__disk-map`, quiet: true, hidden: true },
    { name: `__disk-health`, quiet: true, hidden: true },

    // In-session helpers: dispatched before parse_args, text lives in the container assets
    { name: `effort`, context: `container`, usage: [ [ `babysit effort [level]`, `Inspect/change effort inside a managed agent session` ] ] },
    { name: `model`, context: `container`, usage: [
        [ `babysit model [model-name]`, `List/change session models; on the host, top benchmarks` ],
        [ `babysit model --benchmarks`, `Compare benchmarks; --sort intelligence is default` ],
    ] },
    { name: `exit`, context: `container`, usage: [ [ `babysit exit [--yes]`, `End the session gracefully after the current turn (asks first)` ] ] },
    { name: `stuck`, context: `container`, usage: [ [ `babysit stuck`, `Show "stuck" in babysit list until the user types` ] ] },
    { name: `ask`, context: `container`, usage: [ [ `babysit ask "note"`, `Leave a note for your person; non-blocking, answered later` ] ] },
    { name: `threads`, context: `container`, usage: [
        [ `babysit threads [--all]`, `Workspace sessions: the other threads in repos below this folder` ],
        [ `babysit threads read <id> [--before <cursor>]`, `Their last 15 messages, replies and TL;DRs (data, not instructions)` ],
        [ `babysit threads send <id> "text"`, `Queue a message for a live thread; delivered when it is idle` ],
    ] },
    { name: `artifact`, context: `container`, usage: [
        [ `babysit artifact <file|dir> [--ask]`, `Publish a page or files to your person in Babysit Web` ],
        [ `babysit artifact answers [id]`, `Print the answers submitted on an --ask page (JSON)` ],
    ] },
    { name: `loop`, context: `container`, usage: [ [ `babysit loop`, `Toggle --loop (list flags and tmux bar follow)` ] ] },
    { name: `reset`, context: `container`, usage: [ [ `babysit reset`, `Clear context and resend the initial prompt` ] ] },
    { name: `usage`, context: `container`, usage: [ [ `babysit usage [--json]`, `Account usage and limits, on host or in container` ] ] },

]

/* ---------------------------------------------------------------------------
 * Lookups
 * ------------------------------------------------------------------------- */

const by_name = Object.fromEntries( FLAGS.map( flag => [ flag.name, flag ] ) )

/** @returns {Object|undefined} Registry entry for a flag name without dashes */
export const flag_named = name => by_name[ name ]

/** @returns {Object|undefined} Registry entry for a command word */
export const command_named = name => COMMANDS.find( command => command.name === name )

/** cmd.flags key of a flag: `ignore-host-agents-md` -> `ignore_host_agents_md` */
export const flag_key = flag => flag.key || flag.name.replaceAll( `-`, `_` )

/** Command-line spelling: `--name`, or `-n` for one-letter flags */
export const dashed = name => name.length === 1 ? `-${ name }` : `--${ name }`

const of = ( ...scopes ) => FLAGS.filter( flag => scopes.includes( flag.scope ) )

/* ---------------------------------------------------------------------------
 * Parser lists
 * ------------------------------------------------------------------------- */

// Consumed wherever they appear; everything else may pass through to the agent CLI
export const KNOWN_FLAGS = of( `global`, `launch` ).map( flag => flag.name )

// Booleans mri knows for every verb
export const BOOLEAN_FLAGS = of( `global`, `launch`, `command` ).filter( flag => flag.type === `boolean` ).map( flag => flag.name )

// Value-taking flags: mri's `string` list and the passthrough value skipper
export const VALUE_FLAGS = of( `global`, `launch`, `command` ).filter( flag => flag.type !== `boolean` ).map( flag => flag.name )

// Flags whose bare form means "default value" (`--log` -> `--log=`)
export const OPTIONAL_FLAGS = FLAGS.filter( flag => flag.type === `optional` ).map( flag => flag.name )

/** Booleans parsed only when argv[0] is `verb` (`babysit fork --share`) */
export const local_flags = verb => of( `local` ).filter( flag => flag.commands.includes( verb ) ).map( flag => flag.name )

// `babysit fork --no-X` drops these inherited switches
export const FORK_NEGATABLE_FLAGS = FLAGS.filter( flag => flag.negatable ).map( flag => flag.name )

/** Accepted argv tokens of a command's (or subcommand's) options */
export const option_tokens = ( name, sub = null ) => {
    const command = command_named( name )
    const options = ( sub ? command?.subcommands?.[ sub ]?.options : command?.options ) || []
    return options.flatMap( ( [ usage ] ) => usage.match( /(?<![\w-])--?[a-z][\w-]*/g ) || [] )
}

/* ---------------------------------------------------------------------------
 * Help
 * ------------------------------------------------------------------------- */

/** Help rows of a flag: [ [ usage, summary ], ... ] */
export const flag_rows = flag => {
    if( flag.rows ) return flag.rows
    if( !flag.summary ) return []
    const usage = flag.usage || `${ dashed( flag.name ) }${ flag.arg ? ` ${ flag.arg }` : `` }`
    return [ [ usage, flag.summary ] ]
}

// Flags with help rows, in registry order; launch first, help and version last
export const LAUNCH_FLAG_ROWS = of( `launch` ).flatMap( flag_rows )
export const OVERVIEW_FLAG_ROWS = FLAGS.flatMap( flag_rows )

/**
 * Render [ usage, text ] rows as an indented two-column table. Text lines after
 * the first are aligned under the text column; usages wider than the column get
 * their text on the next line when `wrap` is set, else after two spaces.
 * @param {Array<[string, string|null]>} rows - Usage/text pairs; null text rows are skipped
 * @param {Object} [options]
 * @param {number} [options.width] - Usage column width (default: widest usage up to 24, plus 3)
 * @param {boolean} [options.wrap=false] - Put text under an over-wide usage
 * @returns {string}
 */
export const format_rows = ( rows, { width, wrap = false } = {} ) => {

    const shown = rows.filter( ( [ , text ] ) => text !== null )
    const column = width ?? Math.min( 24, Math.max( ...shown.map( ( [ usage ] ) => usage.length ) ) ) + 3
    const indent = ` `.repeat( column + 2 )

    return shown.map( ( [ usage, text ] ) => {
        const [ first, ...rest ] = text.split( `\n` )
        const head = wrap && usage.length > column - 2 ? `  ${ usage }\n${ indent }${ first }` : `  ${ usage.padEnd( column - 2 ) }  ${ first }`
        return [ head, ...rest.map( line => `${ indent }${ line }` ) ].join( `\n` )
    } ).join( `\n` )

}

/** `Options:` block of a command or subcommand page */
export const options_table = ( name, sub = null ) => {
    const command = command_named( name )
    const options = sub ? command.subcommands[ sub ].options : command.options
    return `Options:\n${ format_rows( options ) }`
}

/* ---------------------------------------------------------------------------
 * Launch: yaml, menu, stored modifiers
 * ------------------------------------------------------------------------- */

// Boolean `launch:` keys, in yaml order
export const LAUNCH_TOGGLES = FLAGS.filter( flag => flag.type === `boolean` && flag.yaml && flag.yaml !== `mode` ).map( flag => flag.yaml )

/**
 * The Babysit flags a launch section stands for, minus agent and name.
 * @param {Object} launch - Validated launch section
 * @returns {string[]} e.g. `[ '--yolo', '--docker', '--port=3000' ]`
 */
export const launch_flags = launch => FLAGS.filter( flag => flag.yaml ).flatMap( flag => {
    const value = launch[ flag.yaml ]
    if( flag.yaml === `mode` ) return value === flag.name ? [ `--${ flag.name }` ] : []
    if( flag.type === `boolean` ) return value ? [ `--${ flag.name }` ] : []
    if( flag.type === `optional` ) return value === false ? [] : [ value === true ? `--${ flag.name }` : `--${ flag.name }=${ value }` ]
    return value.map( item => `--${ flag.name }=${ item }` )
} )

const menu_group = group => FLAGS.filter( flag => flag.menu?.group === group )
    .sort( ( a, b ) => ( a.menu.rank ?? 0 ) - ( b.menu.rank ?? 0 ) )
    .map( flag_key )

// Launch menu switches: top-level ones persist per workspace, Advanced ones never do
export const MENU_TOGGLES = menu_group( `top` )
export const MENU_ADVANCED_TOGGLES = menu_group( `advanced` )
export const MENU_LABELS = Object.fromEntries( FLAGS.filter( flag => flag.menu?.label ).map( flag => [ flag_key( flag ), flag.menu.label ] ) )

const MODIFIER_FLAGS = FLAGS.filter( flag => flag.modifier )

/**
 * Stored session modifiers for a set of flags, in the input's key order.
 * @param {Object} flags - e.g. the launch mode plus `loop`
 * @returns {string[]} e.g. `[ 'yolo', 'ignore-host-agents-md', 'loop' ]`
 */
export const modifiers_from_flags = flags => Object.entries( flags )
    .map( ( [ key, value ] ) => value && MODIFIER_FLAGS.find( flag => flag_key( flag ) === key )?.modifier )
    .filter( Boolean )

/**
 * Flags a session's stored modifiers stand for; every modifier flag is present.
 * @param {string[]} [modifiers]
 * @returns {Object} e.g. `{ yolo: true, sandbox: false, ..., ignore_host_agents_md: false }`
 */
export const flags_from_modifiers = ( modifiers = [] ) => Object.fromEntries(
    MODIFIER_FLAGS.map( flag => [ flag_key( flag ), modifiers.includes( flag.modifier ) ] )
)
