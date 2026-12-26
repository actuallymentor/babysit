import { afterEach, beforeEach, describe, expect, it, spyOn } from 'bun:test'
import { spawnSync } from 'child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { Readable } from 'stream'

import { parse_args } from '../src/cli/parse.js'
import { store_file } from '../src/threads/files.js'
import { host_git_env } from '../src/utils/host_git.js'
import { get_agent } from '../src/agents/index.js'
import { log } from '../src/utils/log.js'
import { fork_command_from_menu } from '../src/cli/launcher.js'
import { order_active_sessions, print_active_sessions_table } from '../src/cli/list.js'
import { cmd_archive } from '../src/cli/archive.js'
import { select_stored_session } from '../src/cli/recover.js'
import { cmd_restart, unarchived_sessions } from '../src/cli/restart.js'
import { fork_lineage } from '../src/sessions/store.js'
import {
    COPY_STATE_SCRIPT,
    choose_fork_filesystem,
    cmd_fork,
    copy_agent_state_volumes,
    default_fork_filesystem,
    exact_fork_parent,
    describe_parent_tree,
    fork_prompt_notes,
    format_parent_state,
    fork_name,
    merge_fork_flags,
    merge_fork_passthrough,
    plan_fork_history,
    select_fork_parent,
} from '../src/cli/fork.js'

const capture_console = async fn => {
    const original = console.log
    const lines = []
    console.log = ( line = `` ) => lines.push( String( line ) )
    try {
        await fn()
    } finally {
        console.log = original
    }
    return lines.join( `\n` )
}

const git = ( cwd, args ) => spawnSync( `git`, [ `-C`, cwd, `-c`, `user.name=t`, `-c`, `user.email=t@example.invalid`, ...args ], { encoding: `utf8` } ).stdout.trim()

describe( `fork parsing`, () => {

    it( `takes a selector, an optional agent, fork switches and agent passthrough`, () => {

        const cmd = parse_args( [ `fork`, `2`, `codex`, `--clone`, `--takeover`, `--no-yolo`, `--no-history`, `--model`, `gpt`, `--`, `--share` ] )
        expect( cmd ).toMatchObject( { verb: `fork`, agent: `codex`, session_id: `2` } )
        expect( cmd.flags ).toMatchObject( { clone: true, share: false, takeover: true, history: false, unset: [ `yolo` ] } )
        expect( cmd.passthrough ).toEqual( [ `--model`, `gpt`, `--`, `--share` ] )

    } )

    it( `keeps booleans from eating the selector, and rejects contradictions`, () => {

        expect( parse_args( [ `fork`, `--share`, `3`, `codex` ] ) ).toMatchObject( { session_id: `3`, agent: `codex`, flags: { share: true } } )
        expect( () => parse_args( [ `fork`, `3`, `gemini` ] ) ).toThrow( /support was removed/ )
        expect( parse_args( [ `fork`, `3`, `agy` ] ) ).toMatchObject( { session_id: `3`, agent: `antigravity` } )
        expect( () => parse_args( [ `fork`, `1`, `--share`, `--clone` ] ) ).toThrow( /mutually exclusive/ )
        expect( () => parse_args( [ `fork`, `1`, `--regular`, `--sandbox` ] ) ).toThrow( /--regular/ )
        expect( () => parse_args( [ `fork`, `1`, `nope` ] ) ).toThrow( /Unknown agent/ )
        expect( () => parse_args( [ `fork` ] ) ).toThrow( /Usage: babysit fork/ )

    } )

    it( `leaves --share and --takeover alone for agent launches`, () => {

        expect( parse_args( [ `claude`, `--share`, `x` ] ).passthrough ).toEqual( [ `--share`, `x` ] )

    } )

} )

describe( `fork parent selection`, () => {

    const stored = [
        { babysit_id: `fork-1`, tmux_session: `t-fork`, forked_from: `parent-1`, agent: `codex`, pwd: `/w` },
        { babysit_id: `parent-2`, tmux_session: `t-parent-2`, resumed_from: `parent-1`, agent: `claude`, pwd: `/w`, name: `main` },
        { babysit_id: `parent-1`, tmux_session: `t-parent-1`, superseded_by: `parent-2`, agent: `claude`, pwd: `/w`, agent_session_id: `native-1` },
        { babysit_id: `gone`, tmux_session: `t-gone`, agent: `claude`, pwd: `/w`, forked_from: null },
    ]

    it( `selects list rows, including an exited parent kept for its live fork`, () => {

        const exited_stored = stored.map( session => session.babysit_id === `parent-2` ? { ...session } : session )
        const ordered = order_active_sessions( [ { name: `t-fork` } ], exited_stored )
        expect( ordered.map( row => [ row.name, Boolean( row.exited ) ] ) ).toEqual( [ [ `t-parent-2`, true ], [ `t-fork`, false ] ] )
        expect( select_fork_parent( `1`, ordered, exited_stored ) ).toEqual( { parent: stored[1], number: 1 } )
        expect( select_fork_parent( `2`, ordered, exited_stored ).parent.babysit_id ).toBe( `fork-1` )
        expect( () => select_fork_parent( `3`, ordered, exited_stored ) ).toThrow( /No session numbered 3/ )

    } )

    it( `follows an old id or native id to the conversation's current launch`, () => {

        const ordered = order_active_sessions( [ { name: `t-parent-2` } ], stored )
        expect( select_fork_parent( `parent-1`, ordered, stored ) ).toEqual( { parent: stored[1], number: 1 } )
        expect( select_fork_parent( `native-1`, ordered, stored ).parent.babysit_id ).toBe( `parent-2` )
        expect( select_fork_parent( `gone`, ordered, stored ) ).toEqual( { parent: stored[3], number: null } )
        expect( select_fork_parent( `main`, ordered, stored ).parent.babysit_id ).toBe( `parent-2` )
        expect( () => select_fork_parent( `nothing`, ordered, stored ) ).toThrow( /No session matches/ )

    } )

} )

describe( `fork flag inheritance`, () => {

    const parent = {
        babysit_id: `p`, agent: `claude`, name: `feature`, config_path: `/w/alt.yaml`,
        modifiers: [ `yolo`, `mudbox`, `docker`, `clone`, `loop`, `ignore-host-agents-md` ], ports: [ `3000:3000` ],
        launch_spec: { args: [ `--model`, `opus`, `--effort`, `high` ] },
    }

    it( `inherits switches, mode, config and isolation but never clone or ports`, () => {

        const flags = merge_fork_flags( parent, parse_args( [ `fork`, `1` ] ).flags )
        expect( flags ).toMatchObject( {
            yolo: true, docker: true, loop: true, adb: false, mudbox: true, sandbox: false, clone: false,
            ignore_host_agents_md: true, name: `feature-fork`, config: `/w/alt.yaml`, ports: [],
        } )

    } )

    it( `lets typed flags switch modes and drop inherited switches`, () => {

        expect( merge_fork_flags( parent, parse_args( [ `fork`, `1`, `--sandbox`, `--no-yolo`, `--name`, `other` ] ).flags ) )
            .toMatchObject( { sandbox: true, mudbox: false, yolo: false, docker: true, name: `other` } )
        expect( merge_fork_flags( parent, parse_args( [ `fork`, `1`, `--regular`, `--adb` ] ).flags ) )
            .toMatchObject( { sandbox: false, mudbox: false, adb: true } )
        expect( merge_fork_flags( { ...parent, name: null }, {} ).name ).toBe( false )

    } )

    it( `reads a typed --share or --clone without a mode as regular`, () => {

        const sandboxed = { ...parent, modifiers: [ `sandbox` ] }
        expect( merge_fork_flags( parent, parse_args( [ `fork`, `1`, `--clone` ] ).flags ) ).toMatchObject( { mudbox: false, sandbox: false, clone: true } )
        expect( merge_fork_flags( sandboxed, parse_args( [ `fork`, `1`, `--share` ] ).flags ) ).toMatchObject( { mudbox: false, sandbox: false } )
        expect( merge_fork_flags( parent, parse_args( [ `fork`, `1`, `--mudbox`, `--share` ] ).flags ).mudbox ).toBe( true )

    } )

    it( `names forks of forks without stacking`, () => {

        expect( fork_name( `x` ) ).toBe( `x-fork` )
        expect( fork_name( `x-fork` ) ).toBe( `x-fork-2` )
        expect( fork_name( `x-fork-2`, [ `x-fork`, `x-fork-3` ] ) ).toBe( `x-fork-4` )
        expect( fork_name( `x`, [ `x-fork` ] ) ).toBe( `x-fork-2` )
        expect( merge_fork_flags( { ...parent, name: `feature-fork` }, {}, [ `feature` ] ).name ).toBe( `feature-fork-2` )

    } )

    it( `keeps model/effort only for the same agent and lets typed values replace them`, () => {

        expect( merge_fork_passthrough( parent, `claude`, [] ) ).toEqual( [ `--model`, `opus`, `--effort`, `high` ] )
        expect( merge_fork_passthrough( parent, `claude`, [ `--model=sonnet` ] ) ).toEqual( [ `--effort`, `high`, `--model=sonnet` ] )
        expect( merge_fork_passthrough( parent, `codex`, [ `-c`, `x=1` ] ) ).toEqual( [ `-c`, `x=1` ] )

        // Short aliases replace their long form both ways (codex, opencode take -m)
        const codex = { agent: `codex`, launch_spec: { args: [ `-m`, `gpt-a`, `--effort`, `high` ] } }
        expect( merge_fork_passthrough( codex, `codex`, [ `--model`, `gpt-b` ] ) ).toEqual( [ `--effort`, `high`, `--model`, `gpt-b` ] )
        expect( merge_fork_passthrough( { ...codex, launch_spec: { args: [ `--model`, `gpt-a` ] } }, `codex`, [ `-m`, `gpt-b` ] ) ).toEqual( [ `-m`, `gpt-b` ] )
        // Claude has no -m: it is not a model option there
        expect( merge_fork_passthrough( parent, `claude`, [ `-m`, `x` ] ) ).toEqual( [ `--model`, `opus`, `--effort`, `high`, `-m`, `x` ] )

    } )

} )

describe( `fork filesystem choice`, () => {

    const regular = { sandbox: false, mudbox: false }

    it( `defaults by parent state and fork mode`, () => {

        expect( default_fork_filesystem( { parent_live: true, parent_stuck: false, flags: regular } ) ).toBe( `clone` )
        expect( default_fork_filesystem( { parent_live: true, parent_stuck: true, flags: regular } ) ).toBe( `share` )
        expect( default_fork_filesystem( { parent_live: false, parent_stuck: false, flags: regular } ) ).toBe( `share` )
        expect( default_fork_filesystem( { parent_live: true, parent_stuck: false, flags: { mudbox: true } } ) ).toBe( `share` )
        expect( default_fork_filesystem( { parent_live: true, parent_stuck: false, flags: { sandbox: true } } ) ).toBe( `none` )

    } )

    it( `uses flags, the pre-agreed default, or an answer; never guesses on a pipe`, async () => {

        const tty = { isTTY: true }
        const pipe = { isTTY: false }
        expect( await choose_fork_filesystem( { flags: { share: true }, fallback: `clone`, input: pipe } ) ).toBe( `share` )
        expect( await choose_fork_filesystem( { flags: { clone: true }, fallback: `share`, input: pipe } ) ).toBe( `clone` )
        expect( await choose_fork_filesystem( { flags: {}, fallback: `clone`, assume_default: true, input: pipe } ) ).toBe( `clone` )
        expect( await choose_fork_filesystem( { flags: { mudbox: true }, fallback: `share`, input: pipe } ) ).toBe( `share` )
        expect( await choose_fork_filesystem( { flags: { sandbox: true }, fallback: `none`, input: pipe } ) ).toBe( `none` )
        await expect( choose_fork_filesystem( { flags: {}, fallback: `clone`, input: pipe } ) ).rejects.toThrow( /--share or --clone/ )
        // A mudbox fork with --clone never gets here: parse.js refuses it
        expect( () => parse_args( [ `fork`, `1`, `--mudbox`, `--clone` ] ) ).toThrow( /--clone/ )

        const questions = []
        const ask = answer => async question => ( questions.push( question ), answer )
        expect( await choose_fork_filesystem( { flags: {}, fallback: `clone`, ask: ask( `` ), input: tty } ) ).toBe( `clone` )
        expect( questions[0] ).toContain( `[C/s]` )
        expect( await choose_fork_filesystem( { flags: {}, fallback: `clone`, ask: ask( `s` ), input: tty } ) ).toBe( `share` )
        expect( await choose_fork_filesystem( { flags: {}, fallback: `share`, ask: ask( `clone` ), input: tty } ) ).toBe( `clone` )

    } )

} )

describe( `fork history plan`, () => {

    const claude = get_agent( `claude` )
    const parent = { agent: `claude`, agent_session_id: `s-1`, modifiers: [] }

    it( `forks natively for the same agent and hands off otherwise`, () => {

        expect( plan_fork_history( { parent, agent: claude, flags: {} } ).kind ).toBe( `native` )
        expect( plan_fork_history( { parent, agent: get_agent( `codex` ), flags: {} } ).kind ).toBe( `handoff` )
        expect( plan_fork_history( { parent: { ...parent, modifiers: [ `sandbox` ] }, agent: claude, flags: {} } ).kind ).toBe( `handoff` )
        expect( plan_fork_history( { parent, agent: claude, flags: { sandbox: true } } ).kind ).toBe( `handoff` )
        expect( plan_fork_history( { parent: { ...parent, agent_session_id: null }, agent: claude, flags: {} } ).kind ).toBe( `handoff` )
        expect( plan_fork_history( { parent, agent: claude, flags: { history: false } } ).kind ).toBe( `none` )

    } )

    it( `uses each agent's verified native fork flags`, () => {

        expect( claude.flags.fork( `id` ) ).toEqual( [ `--resume`, `id`, `--fork-session` ] )
        expect( get_agent( `codex` ).flags.fork( `id` ) ).toEqual( [ `fork`, `id` ] )
        expect( get_agent( `opencode` ).flags.fork( `id` ) ).toEqual( [ `--session`, `id`, `--fork` ] )

    } )

    it( `copies workspace-keyed volumes only when the fork moves workspaces`, async () => {

        const calls = []
        const run_command = async ( command, args ) => calls.push( args )
        expect( await copy_agent_state_volumes( get_agent( `codex` ), { from_workspace: `/a`, to_workspace: `/a`, run_command } ) ).toBe( 0 )
        expect( await copy_agent_state_volumes( claude, { from_workspace: `/a`, to_workspace: `/b`, run_command } ) ).toBe( 0 )
        expect( await copy_agent_state_volumes( get_agent( `codex` ), { from_workspace: `/a`, to_workspace: `/b`, run_command } ) ).toBe( 2 )
        expect( calls[0].join( ` ` ) ).toMatch( /babysit-codex-sessions-\w+:\/from -v babysit-codex-sessions-\w+:\/to/ )
        expect( calls[0].at( -1 ) ).toBe( COPY_STATE_SCRIPT )

    } )

    it( `backs SQLite databases up instead of copying them raw, and warns about a raw copy of a live parent`, async () => {

        expect( COPY_STATE_SCRIPT ).toContain( `sqlite3 -readonly "$db" ".backup '$copy'"` )
        expect( COPY_STATE_SCRIPT ).toContain( `rm -f "$copy" "$copy-wal" "$copy-shm"` )

        const warn = spyOn( log, `warn` ).mockImplementation( () => {} )
        try {
            const raw = async () => `babysit-raw-sqlite-copy\n`
            await copy_agent_state_volumes( get_agent( `codex` ), { from_workspace: `/a`, to_workspace: `/b`, run_command: raw } )
            expect( warn ).not.toHaveBeenCalled()
            await copy_agent_state_volumes( get_agent( `codex` ), { from_workspace: `/a`, to_workspace: `/b`, live: true, run_command: raw } )
            expect( warn.mock.calls[0][0] ).toMatch( /copied file by file/ )
        } finally {
            warn.mockRestore()
        }

    } )

} )

describe( `parent tree state`, () => {

    let directory

    beforeEach( () => {
        directory = mkdtempSync( join( tmpdir(), `babysit-fork-tree-` ) )
    } )

    afterEach( () => rmSync( directory, { recursive: true, force: true } ) )

    it( `counts modified, untracked and unpushed work`, () => {

        const remote = join( directory, `remote.git` )
        const tree = join( directory, `tree` )
        spawnSync( `git`, [ `init`, `-q`, `--bare`, remote ] )
        mkdirSync( tree )
        git( tree, [ `init`, `-q`, `-b`, `feat/x` ] )
        writeFileSync( join( tree, `a.txt` ), `a\n` )
        writeFileSync( join( tree, `b.txt` ), `b\n` )
        git( tree, [ `add`, `.` ] )
        git( tree, [ `commit`, `-qm`, `one` ] )
        git( tree, [ `remote`, `add`, `origin`, remote ] )
        git( tree, [ `push`, `-q`, `-u`, `origin`, `feat/x` ] )
        writeFileSync( join( tree, `a.txt` ), `a2\n` )
        git( tree, [ `commit`, `-qam`, `two` ] )
        writeFileSync( join( tree, `a.txt` ), `a3\n` )
        writeFileSync( join( tree, `b.txt` ), `b2\n` )
        writeFileSync( join( tree, `c.txt` ), `c\n` )
        writeFileSync( join( tree, `d.txt` ), `d\n` )
        writeFileSync( join( tree, `e.txt` ), `e\n` )

        const state = describe_parent_tree( tree )
        expect( format_parent_state( state, `live` ) ).toBe( `feat/x · 2 modified · 3 untracked · 1 unpushed · parent: live` )
        expect( state.diff_stat ).toContain( `a.txt` )
        expect( state.unpushed_log ).toContain( `two` )
        expect( format_parent_state( describe_parent_tree( directory ), `exited` ) ).toBe( `no git · parent: exited` )

    } )

    it( `never runs a program the parent repo's config names`, () => {

        // The parent tree is agent-written: fsmonitor, pager, attribute drivers and signing are traps
        const tree = join( directory, `trapped` )
        mkdirSync( tree )
        git( tree, [ `init`, `-q`, `-b`, `main` ] )
        writeFileSync( join( tree, `a.txt` ), `a\n` )
        git( tree, [ `add`, `.` ] )
        git( tree, [ `commit`, `-qm`, `one` ] )
        // Same size, so git must hash the file (and run a clean filter) to see the change
        writeFileSync( join( tree, `a.txt` ), `b\n` )
        const trap = name => `sh -c 'touch ${ directory }/${ name }; cat'`
        writeFileSync( join( tree, `.git`, `info`, `attributes` ), `* filter=evil diff=evil\n` )
        git( tree, [ `config`, `core.fsmonitor`, trap( `fsmonitor-ran` ) ] )
        git( tree, [ `config`, `diff.external`, trap( `diff-ran` ) ] )
        git( tree, [ `config`, `core.pager`, trap( `pager-ran` ) ] )
        git( tree, [ `config`, `filter.evil.clean`, trap( `clean-ran` ) ] )
        git( tree, [ `config`, `filter.evil.process`, trap( `process-ran` ) ] )
        git( tree, [ `config`, `diff.evil.textconv`, trap( `textconv-ran` ) ] )
        git( tree, [ `config`, `diff.evil.command`, trap( `command-ran` ) ] )

        const state = describe_parent_tree( tree )

        expect( state.modified ).toBe( 1 )
        expect( state.diff_stat ).toContain( `a.txt` )
        for( const name of [ `fsmonitor-ran`, `diff-ran`, `pager-ran`, `clean-ran`, `process-ran`, `textconv-ran`, `command-ran` ] ) expect( existsSync( join( directory, name ) ) ).toBe( false )

    } )

    it( `keeps your own global filters working while blanking the repo's`, () => {

        const tree = join( directory, `lfs-like` )
        mkdirSync( tree )
        git( tree, [ `init`, `-q`, `-b`, `main` ] )
        writeFileSync( join( tree, `.gitattributes` ), `*.bin filter=mine\n` )
        writeFileSync( join( tree, `a.bin` ), `one\n` )
        // A global, required filter (like git-lfs) lives outside the repo: it must stay
        const global_config = join( directory, `global.gitconfig` )
        writeFileSync( global_config, `[filter "mine"]\n\tclean = cat\n\tsmudge = cat\n\trequired = true\n` )
        const env = { ...process.env, GIT_CONFIG_GLOBAL: global_config }
        const run_git = args => spawnSync( `git`, [ `-C`, tree, ...args ], { encoding: `utf8`, env } )
        run_git( [ `add`, `.` ] )
        run_git( [ `commit`, `-qm`, `one` ] )
        writeFileSync( join( tree, `a.bin` ), `two\n` )

        const host_env = host_git_env( { base: env, tree } )
        expect( Object.values( host_env ) ).not.toContain( `filter.mine.clean` )
        const status = spawnSync( `git`, [ `-C`, tree, `status`, `--porcelain` ], { encoding: `utf8`, env: host_env } )
        expect( status.status ).toBe( 0 )
        expect( status.stdout ).toContain( `a.bin` )
        expect( host_env.GIT_NO_LAZY_FETCH ).toBe( `1` )

    } )

    it( `writes prompt notes for each filesystem and history`, () => {

        const clone = fork_prompt_notes( { filesystem: `clone`, history: `handoff`, parent_branch: `feat/x`, clone_branch: `babysit/f-1`, parent_live: true } ).join( `\n` )
        expect( clone ).toContain( `Do not push to the parent's branch feat/x` )
        expect( clone ).toContain( `babysit/f-1` )
        expect( clone ).toContain( `/tmp/babysit-fork-handoff.md` )
        expect( fork_prompt_notes( { filesystem: `share`, history: `native`, parent_live: false } ).join( `\n` ) ).toContain( `has ended` )
        expect( fork_prompt_notes( { filesystem: `share`, history: `native`, parent_live: true } ).join( `\n` ) ).toContain( `share /workspace` )

        // The person's words come last, after the handoff they steer
        const steered = fork_prompt_notes( { filesystem: `clone`, history: `handoff`, parent_live: true, message: `Only review` } )
        expect( steered.at( -1 ) ).toBe( `The person who forked this session asks:\n\nOnly review` )
        expect( steered.join( `\n` ) ).toContain( `continue that work, as directed below` )

    } )

} )

describe( `cmd_fork`, () => {

    let directory
    let workspace

    beforeEach( () => {
        directory = mkdtempSync( join( tmpdir(), `babysit-fork-cmd-` ) )
        workspace = join( directory, `ws` )
        mkdirSync( workspace )
    } )

    afterEach( () => rmSync( directory, { recursive: true, force: true } ) )

    const run_fork = async ( argv, parent, { live = true, answers = [], run = {}, env = {}, stored = [ parent ], load_clone } = {} ) => {
        const started = []
        const closed = []
        const attached = []
        const chdirs = []
        const output = await capture_console( () => cmd_fork( parse_args( argv ), {
            list_sessions_fn: async () => live ? [ { name: parent.tmux_session } ] : [],
            list_stored_sessions_fn: () => stored,
            start: async cmd => {
                started.push( cmd )
                run.on_start?.( cmd )
                cmd.launch = await cmd.fork.prepare( { workspace: run.workspace || workspace, mode: {}, clone_branch: run.clone_branch || null } )
                // What start would upload, read before cmd_fork cleans the host copy
                cmd.uploaded = Object.fromEntries( cmd.launch.mounts.map( mount => [ mount.target, readFileSync( mount.source, `utf8` ) ] ) )
                return { babysit_id: `fork-id`, name: cmd.flags.name, tmux_session: `t-fork` }
            },
            close: async session => closed.push( session.babysit_id ),
            attach: async name => attached.push( name ),
            ask: answers.length ? async () => answers.shift() : null,
            input: { isTTY: Boolean( answers.length ) },
            chdir: path => chdirs.push( path ),
            read_transcript: async () => ( { transcript: `/home/node/.claude/projects/x/s.jsonl`, user: [ `Build it` ], assistant: [ `Built` ], files: [] } ),
            export_transcript: async ( _, path, dir ) => {
                const local = join( dir, `s.jsonl` )
                writeFileSync( local, `{}` )
                return local
            },
            copy_volumes: run.copy_volumes || ( async () => 0 ),
            forks_dir: join( directory, `forks` ),
            clones_dir: join( directory, `clones` ),
            ...load_clone && { load_clone },
            env,
        } ) )
        return { started, closed, attached, chdirs, output }
    }

    const parent = () => ( {
        babysit_id: `p-1`, tmux_session: `t-parent`, agent: `claude`, agent_session_id: `native-1`,
        pwd: workspace, original_pwd: workspace, modifiers: [ `yolo` ], name: `feature`, claude_account: `work`,
    } )

    it( `a web fork takes exactly the fenced launch: no alias, no successor, nothing closed`, () => {
        const ordered = [ { name: `t-1` } ]
        const launch = { babysit_id: `b-1`, agent_session_id: `native-1`, tmux_session: `t-1` }
        expect( exact_fork_parent( `b-1`, ordered, [ launch ] ) ).toEqual( { parent: launch, number: 1 } )
        // A launch whose native id equals the selector never wins
        expect( exact_fork_parent( `b-1`, ordered, [ { babysit_id: `x`, agent_session_id: `b-1` }, launch ] ).parent ).toBe( launch )
        expect( () => exact_fork_parent( `native-1`, ordered, [ launch ] ) ).toThrow( /not found/ )
        expect( () => exact_fork_parent( `b-1`, ordered, [ { ...launch, superseded_by: `b-2` } ] ) ).toThrow( /closed or replaced/ )
        expect( () => exact_fork_parent( `b-1`, ordered, [ { ...launch, expected_open: false } ] ) ).toThrow( /closed or replaced/ )
    } )

    it( `a web fork keeps its preset id, never prompts, and gets the record back`, async () => {

        const started = []
        let returned
        await capture_console( async () => {
            returned = await cmd_fork( { ...parse_args( [ `fork`, `p-1`, `--clone`, `--yes` ] ), babysit_id: `20261130-120000-aaaaaaaaaaaa`, batch: true, exact_parent: true }, {
                list_sessions_fn: async () => [ { name: `t-parent` } ],
                list_stored_sessions_fn: () => [ parent() ],
                start: async cmd => ( started.push( cmd ), { babysit_id: cmd.babysit_id, name: `feature-fork` } ),
                input: { isTTY: false },
                chdir: () => {},
                forks_dir: join( directory, `forks` ),
                clones_dir: join( directory, `clones` ),
            } )
        } )

        expect( started[0] ).toMatchObject( { babysit_id: `20261130-120000-aaaaaaaaaaaa`, batch: true, detached: true } )

        // Exact forks need a running parent
        await expect( capture_console( () => cmd_fork( { ...parse_args( [ `fork`, `p-1`, `--clone`, `--yes` ] ), exact_parent: true }, {
            list_sessions_fn: async () => [],
            list_stored_sessions_fn: () => [ parent() ],
            start: async () => started.push( `no` ),
            input: { isTTY: false },
        } ) ) ).rejects.toThrow( `no longer running` )
        expect( returned ).toEqual( { babysit_id: `20261130-120000-aaaaaaaaaaaa`, name: `feature-fork` } )

    } )

    it( `natively forks a live parent into a clone snapshot by default under YOLO`, async () => {

        const { started, chdirs, output } = await run_fork( [ `fork`, `1` ], parent(), { env: { AGENT_AUTONOMY_MODE: `yolo` } } )
        const [ cmd ] = started

        expect( cmd ).toMatchObject( { verb: `start`, agent: `claude`, detached: true, flags: { clone: true, yolo: true, name: `feature-fork` } } )
        expect( cmd.fork.clone_options ).toEqual( { snapshot: true, tree: null } )
        expect( cmd.fork.record ).toMatchObject( { forked_from: `p-1`, fork_filesystem: `clone`, fork_history: `native` } )
        expect( cmd.fork.claude_account ).toBe( `work` )
        expect( cmd.launch.agent_args ).toEqual( [ `--resume`, `native-1`, `--fork-session` ] )
        // The native conversation already holds the launch prompt
        expect( cmd.launch.prompt( `LAUNCH` ) ).not.toContain( `LAUNCH` )
        expect( cmd.launch.prompt( `LAUNCH` ) ).toContain( `snapshot clone` )
        expect( chdirs ).toEqual( [ workspace ] )
        expect( output ).toContain( `Forked #1 feature` )

    } )

    it( `hands a Claude session to Codex with a handoff file and keeps the launch prompt`, async () => {

        const { started } = await run_fork( [ `fork`, `1`, `codex`, `--share` ], parent() )
        const [ cmd ] = started

        expect( cmd.agent ).toBe( `codex` )
        expect( cmd.fork.claude_account ).toBe( null )
        expect( cmd.fork.record.fork_history ).toBe( `handoff` )
        expect( cmd.launch.agent_args ).toEqual( [] )
        expect( cmd.launch.mounts.map( mount => mount.target ) ).toEqual( [ `/tmp/babysit-fork-handoff.md`, `/tmp/babysit-fork-transcript-s.jsonl` ] )
        const handoff = cmd.uploaded[ `/tmp/babysit-fork-handoff.md` ]
        expect( handoff ).toContain( `> Build it` )
        expect( handoff ).toContain( `/tmp/babysit-fork-transcript-s.jsonl` )
        expect( cmd.launch.prompt( `LAUNCH` ) ).toMatch( /^LAUNCH\n\n[\s\S]*Read \/tmp\/babysit-fork-handoff.md first/ )

        // Uploaded, so the host copy is gone; the record names where the fork reads it
        expect( cmd.fork.record.fork_handoff ).toBe( `/tmp/babysit-fork-handoff.md` )
        expect( readdirSync( join( directory, `forks` ) ) ).toEqual( [] )

    } )

    it( `takes the files its first message names into the container, before the agent starts`, async () => {

        const files_root = join( directory, `files` )
        const { sha256 } = await store_file( Readable.from( [ `the spec` ] ), `spec.md`, { limits: { max_mb: 1, keep_days: 30, store_gb: 1 }, root: files_root } )
        const message = `build it\n\n[Attached file: /tmp/babysit-attachments/${ sha256.slice( 0, 12 ) }/spec.md (1 KB)]`
        const uploads = []
        await capture_console( () => cmd_fork( { ...parse_args( [ `fork`, `p-1`, `--share`, `--yes` ] ), message }, {
            list_sessions_fn: async () => [ { name: `t-parent` } ],
            list_stored_sessions_fn: () => [ parent() ],
            start: async cmd => {
                const { mounts, prompt } = await cmd.fork.prepare( { workspace, mode: {}, clone_branch: null } )
                expect( prompt( `` ) ).toContain( message )
                uploads.push( ...mounts.map( ( { type, source, target } ) => [ type, target, readFileSync( join( source, sha256.slice( 0, 12 ), `spec.md` ), `utf8` ) ] ) )
                return { babysit_id: `fork-id`, name: `feature-fork` }
            },
            copy_volumes: async () => 0,
            input: { isTTY: false },
            chdir: () => {},
            files_root,
            forks_dir: join( directory, `forks` ),
            clones_dir: join( directory, `clones` ),
        } ) )

        expect( uploads ).toEqual( [ [ `copy_tree`, `/tmp/babysit-attachments`, `the spec` ] ] )
        // Only the links go: the store keeps the file
        expect( readdirSync( join( directory, `forks` ) ) ).toEqual( [] )
        expect( readFileSync( join( files_root, sha256 ), `utf8` ) ).toBe( `the spec` )

    } )

    it( `joins a parent clone when sharing and copies volumes when the workspace moves`, async () => {

        const copies = []
        const clone_parent = { ...parent(), agent: `codex`, clone_id: `c-1`, clone_path: join( directory, `clone` ) }
        mkdirSync( clone_parent.clone_path )
        const shared = await run_fork( [ `fork`, `1`, `--share` ], clone_parent, { run: { workspace: clone_parent.clone_path, copy_volumes: async ( _, paths ) => copies.push( paths ) } } )
        expect( shared.started[0].fork.join_clone_id ).toBe( `c-1` )
        expect( shared.started[0].flags.clone ).toBe( true )
        expect( shared.started[0].launch.agent_args ).toEqual( [ `fork`, `native-1` ] )

        const cloned = await run_fork( [ `fork`, `1`, `--clone` ], clone_parent, { run: { workspace: join( directory, `new` ), copy_volumes: async ( _, paths ) => copies.push( paths ) } } )
        expect( cloned.started[0].fork.clone_options ).toEqual( { snapshot: true, tree: clone_parent.clone_path } )
        expect( copies.at( -1 ) ).toEqual( { from_workspace: clone_parent.clone_path, to_workspace: join( directory, `new` ), live: true } )

        const read_only = await run_fork( [ `fork`, `1`, `--mudbox` ], clone_parent )
        expect( read_only.chdirs ).toEqual( [ clone_parent.clone_path ] )
        expect( read_only.started[0].fork.record.clone_id ).toBe( `c-1` )
        expect( read_only.started[0].flags.clone ).toBe( false )

    } )

    it( `keeps clone membership through a read-only fork of a clone`, async () => {

        // The mudbox fork ran inside the clone: no clone_path, pwd is the clone
        const clone_path = join( directory, `clones`, `c-1` )
        mkdirSync( clone_path, { recursive: true } )
        const viewer = { ...parent(), agent: `codex`, modifiers: [ `mudbox` ], clone_id: `c-1`, clone_path: null, pwd: clone_path, original_pwd: clone_path }
        const load_clone = id => id === `c-1` ? { original_workspace: workspace } : null

        // A mudbox grandchild keeps the clone_id, so prune keeps the clone
        const grandchild = await run_fork( [ `fork`, `1`, `--share` , `--mudbox` ], viewer, { load_clone } )
        expect( grandchild.started[0].fork.record.clone_id ).toBe( `c-1` )
        expect( grandchild.chdirs ).toEqual( [ clone_path ] )

        // --regular --share joins the clone family from the real original
        const joined = await run_fork( [ `fork`, `1`, `--regular`, `--share` ], viewer, { load_clone, run: { workspace: clone_path } } )
        expect( joined.started[0].fork.join_clone_id ).toBe( `c-1` )
        expect( joined.started[0].flags ).toMatchObject( { clone: true, mudbox: false } )
        expect( joined.chdirs ).toEqual( [ workspace ] )

        // --clone snapshots the clone's tree but keeps the real original for /original
        const cloned = await run_fork( [ `fork`, `1`, `--clone` ], viewer, { load_clone, run: { workspace: join( directory, `new` ) } } )
        expect( cloned.started[0].fork.clone_options ).toEqual( { snapshot: true, tree: clone_path } )
        expect( cloned.started[0].flags ).toMatchObject( { clone: true, mudbox: false } )
        expect( cloned.chdirs ).toEqual( [ workspace ] )

        // A clone whose manifest is gone cannot be joined or snapshotted
        await expect( run_fork( [ `fork`, `1`, `--clone` ], viewer, { load_clone: () => null } ) ).rejects.toThrow( /Parent clone c-1 no longer exists/ )

    } )

    it( `lets only typed flags skip the questions, never an inherited YOLO`, async () => {

        // The parent ran with --yolo, but a pipe still has to say how
        await expect( run_fork( [ `fork`, `1` ], parent() ) ).rejects.toThrow( /non-interactive/ )

        // Interactive: inherited YOLO still asks about filesystem and takeover
        const asked = await run_fork( [ `fork`, `1` ], parent(), { answers: [ `s`, `y` ] } )
        expect( asked.started[0].flags.yolo ).toBe( true )
        expect( asked.started[0].fork.record.fork_filesystem ).toBe( `share` )
        expect( asked.closed ).toEqual( [ `p-1` ] )

        // A typed --yolo or --yes pre-agrees: the default, and no takeover
        const typed = await run_fork( [ `fork`, `1`, `--yolo` ], parent() )
        expect( typed.started[0].fork.record.fork_filesystem ).toBe( `clone` )
        expect( typed.closed ).toEqual( [] )
        expect( ( await run_fork( [ `fork`, `1`, `--yes` ], parent() ) ).started[0].fork.record.fork_filesystem ).toBe( `clone` )

    } )

    it( `refuses a clone fork when the parent's original folder is a workspace now`, async () => {

        // The parent's original folder holds a repo: a workspace, checked live
        mkdirSync( join( workspace, `app`, `.git` ), { recursive: true } )

        // Stored kind, no stored kind (pre-2.35), or a stale `folder`: all refused
        for( const record of [ { workspace_kind: `workspace` }, {}, { workspace_kind: `folder` } ] ) {
            await expect( run_fork( [ `fork`, `1`, `--clone` ], { ...parent(), ...record } ) ).rejects.toThrow( /Workspaces can't be cloned/ )
        }

        // The ORIGINAL folder decides, never the clone path the parent ran in
        const cloned_parent = { ...parent(), pwd: join( directory, `clone-copy` ), clone_path: join( directory, `clone-copy` ) }
        await expect( run_fork( [ `fork`, `1`, `--clone` ], cloned_parent ) ).rejects.toThrow( /Workspaces can't be cloned/ )

        // Sharing is fine
        const shared = await run_fork( [ `fork`, `1`, `--share` ], { ...parent(), workspace_kind: `workspace` } )
        expect( shared.started ).toHaveLength( 1 )

    } )

    it( `lets a clone fork through once the folder is no workspace, whatever was stored`, async () => {

        const cloned = await run_fork( [ `fork`, `1`, `--clone` ], { ...parent(), workspace_kind: `workspace` } )
        expect( cloned.started ).toHaveLength( 1 )

    } )

    it( `numbers a fork of a fork instead of stacking -fork`, async () => {

        const child = { ...parent(), babysit_id: `c-1`, tmux_session: `t-child`, name: `feature-fork`, forked_from: `p-1` }
        const { started } = await run_fork( [ `fork`, `c-1`, `--share` ], child, { stored: [ child, parent() ] } )
        expect( started[0].flags.name ).toBe( `feature-fork-2` )

    } )

    it( `removes the host handoff copy even when the launch fails`, async () => {

        const failing = cmd_fork( parse_args( [ `fork`, `1`, `codex`, `--share` ] ), {
            list_sessions_fn: async () => [ { name: `t-parent` } ],
            list_stored_sessions_fn: () => [ parent() ],
            start: async () => {
                throw new Error( `launch failed` )
            },
            input: { isTTY: false },
            chdir: () => {},
            read_transcript: async () => null,
            forks_dir: join( directory, `forks` ),
            env: {},
        } )
        await expect( failing ).rejects.toThrow( /launch failed/ )
        expect( existsSync( join( directory, `forks` ) ) && readdirSync( join( directory, `forks` ) ) ).toEqual( [] )

    } )

    describe( `host parents`, () => {

        const host_parent = ( overrides = {} ) => ( { ...parent(), runtime: `host`, modifiers: [ `yolo`, `host` ], ...overrides } )

        it( `natively fork in the parent's workspace, on the host, without copying volumes or asking`, async () => {

            const copies = []
            const { started } = await run_fork( [ `fork`, `1` ], host_parent(), { env: { AGENT_AUTONOMY_MODE: `yolo` }, run: { copy_volumes: async ( ...call ) => copies.push( call ) } } )
            const [ cmd ] = started

            // A live parent would default to a clone in Docker; the host only shares
            expect( cmd.flags ).toMatchObject( { host: true, clone: false, yolo: true } )
            expect( cmd.fork.record ).toMatchObject( { fork_filesystem: `share`, fork_history: `native` } )
            expect( cmd.launch.agent_args ).toEqual( [ `--resume`, `native-1`, `--fork-session` ] )
            expect( cmd.launch.mounts ).toEqual( [] )
            expect( copies ).toEqual( [] )
            expect( cmd.launch.prompt( `LAUNCH` ) ).toContain( `You share ${ workspace } with the original session` )

            const codex = await run_fork( [ `fork`, `1` ], host_parent( { agent: `codex` } ) )
            expect( codex.started[0].launch.agent_args ).toEqual( [ `fork`, `native-1` ] )

        } )

        it( `fork under the parent's saved agent store (CODEX_HOME, CLAUDE_CONFIG_DIR), restored after`, async () => {

            const keys = [ `CODEX_HOME`, `CLAUDE_CONFIG_DIR` ]
            const before = Object.fromEntries( keys.map( key => [ key, process.env[ key ] ] ) )
            process.env.CLAUDE_CONFIG_DIR = `/caller/claude`
            try {
                const seen = []
                const on_start = () => seen.push( keys.map( key => process.env[ key ] ) )
                const launch_spec = { ...parent().launch_spec, environment: { CODEX_HOME: `/parent/codex` } }
                await run_fork( [ `fork`, `1` ], host_parent( { agent: `codex`, launch_spec } ), { run: { on_start } } )
                // The parent had no CLAUDE_CONFIG_DIR: the caller's must not leak into its store lookup
                expect( seen ).toEqual( [ [ `/parent/codex`, undefined ] ] )
                expect( keys.map( key => process.env[ key ] ) ).toEqual( [ before.CODEX_HOME, `/caller/claude` ] )

                // A Docker parent copies volumes instead; the caller's env stays
                seen.length = 0
                await run_fork( [ `fork`, `1`, `--share` ], { ...parent(), launch_spec }, { run: { on_start } } )
                expect( seen ).toEqual( [ [ before.CODEX_HOME, `/caller/claude` ] ] )
            } finally {
                keys.forEach( key => before[ key ] === undefined ? delete process.env[ key ] : process.env[ key ] = before[ key ] )
            }

        } )

        it( `start fresh in place with --no-history`, async () => {

            const { started } = await run_fork( [ `fork`, `1`, `--no-history` ], host_parent( { agent_session_id: null } ) )
            expect( started[0].fork.record.fork_history ).toBe( `none` )
            expect( started[0].launch ).toMatchObject( { agent_args: [], mounts: [] } )

        } )

        it( `refuse cross-runtime, handoff, clone and restricted forks before anything starts`, async () => {

            const refused = async ( argv, record, message ) => {
                const run = run_fork( argv, record )
                await expect( run ).rejects.toThrow( message )
            }

            // Runtime is fixed both ways: a host parent always forks on the host
            await refused( [ `fork`, `1`, `--host` ], parent(), `runs in Docker and its runtime is fixed` )
            expect( merge_fork_flags( host_parent(), {} ).host ).toBe( true )
            expect( merge_fork_flags( parent(), { host: true } ).host ).toBe( false )

            await refused( [ `fork`, `1`, `codex` ], host_parent(), `keeps its agent (claude)` )
            await refused( [ `fork`, `1` ], host_parent( { agent_session_id: null } ), `never captured); pass --no-history` )
            await refused( [ `fork`, `1`, `--clone` ], host_parent(), `--clone is not supported on the host` )
            await refused( [ `fork`, `1`, `--sandbox` ], host_parent(), `--sandbox/--mudbox` )
            await refused( [ `fork`, `1`, `--regular` ], host_parent( { modifiers: [ `host`, `mudbox` ] } ), `--sandbox/--mudbox` )

        } )

    } )

    it( `asks about the filesystem and takeover when interactive`, async () => {

        const quiet = { ...parent(), modifiers: [] }
        const { started, closed, attached } = await run_fork( [ `fork`, `1` ], quiet, { answers: [ `s`, `y` ] } )
        expect( started[0].fork.record.fork_filesystem ).toBe( `share` )
        expect( closed ).toEqual( [ `p-1` ] )
        expect( attached ).toEqual( [ `t-fork` ] )

        const kept = await run_fork( [ `fork`, `1`, `--clone` ], quiet, { answers: [ `` ] } )
        expect( kept.closed ).toEqual( [] )

    } )

    it( `closes the parent with --takeover and never asks about an exited one`, async () => {

        expect( ( await run_fork( [ `fork`, `p-1`, `--share`, `--takeover` ], parent() ) ).closed ).toEqual( [ `p-1` ] )
        const exited = await run_fork( [ `fork`, `p-1`, `--yes` ], parent(), { live: false } )
        expect( exited.closed ).toEqual( [] )
        expect( exited.started[0].fork.record.fork_filesystem ).toBe( `share` )
        expect( exited.output ).toContain( `babysit open fork-id` )

    } )

    it( `refuses to guess on a pipe without a filesystem flag`, async () => {

        await expect( run_fork( [ `fork`, `1` ], { ...parent(), modifiers: [] } ) ).rejects.toThrow( /non-interactive/ )

    } )

} )

describe( `fork menu`, () => {

    it( `turns the launch menu's full state into a fork command`, () => {

        const chosen = parse_args( [ `codex`, `--docker`, `--clone`, `--name=n` ] )
        const cmd = fork_command_from_menu( { babysit_id: `p-1` }, chosen )
        expect( cmd ).toMatchObject( { verb: `fork`, agent: `codex`, session_id: `p-1`, flags: { clone: true, share: false, regular: true, docker: true, name: `n` } } )
        expect( cmd.flags.unset ).toEqual( [ `yolo`, `adb`, `ios`, `mac`, `windows`, `loop`, `read-transcripts` ] )
        expect( fork_command_from_menu( { babysit_id: `p` }, parse_args( [ `claude`, `--mudbox` ] ) ).flags ).toMatchObject( { regular: false, share: false, clone: false } )

    } )

} )

describe( `fork tree in babysit list`, () => {

    const stored = [
        { babysit_id: `root`, tmux_session: `t-root`, agent: `claude`, name: `root`, pwd: `/w/app` },
        { babysit_id: `child`, tmux_session: `t-child`, agent: `codex`, name: `child`, pwd: `/w/app`, forked_from: `root` },
        { babysit_id: `grandchild`, tmux_session: `t-grand`, agent: `claude`, name: `grandchild`, pwd: `/w/app`, forked_from: `child` },
        { babysit_id: `sibling`, tmux_session: `t-sibling`, agent: `opencode`, name: `sibling`, pwd: `/w/app`, forked_from: `root` },
        { babysit_id: `other`, tmux_session: `t-other`, agent: `claude`, name: `other`, pwd: `/w/other` },
    ]

    it( `nests forks depth-first under their parent and keeps an exited parent row`, async () => {

        // tmux order puts the forks first and the root has exited
        const live = [ `t-grand`, `t-other`, `t-sibling`, `t-child` ].map( name => ( { name, agent_status: `idle` } ) )
        const ordered = order_active_sessions( live, stored )
        // Siblings keep tmux order among themselves
        expect( ordered.map( row => row.name ) ).toEqual( [ `t-root`, `t-sibling`, `t-child`, `t-grand`, `t-other` ] )

        const output = await capture_console( () => print_active_sessions_table( ordered, stored, { numbered: true } ) )
        const rows = output.split( `\n` ).filter( line => /^\s+[├└]─ \d/.test( line ) )
        expect( rows.map( line => line.trim().split( /\s{2,}/ ).join( ` | ` ) ) ).toEqual( [
            `├─ 1 | root | exited | claude`,
            `├─ 2 | ├─ sibling | idle | opencode`,
            `├─ 3 | └─ child | idle | codex`,
            `└─ 4 | └─ grandchild | idle | claude`,
            `└─ 5 | other | idle | claude`,
        ] )
        // Grandchildren indent under their parent's column
        expect( rows[3] ).toContain( `   └─ grandchild` )
        expect( output ).toContain( `w/app` )
        expect( output ).toContain( `w/other` )

    } )

    it( `hides exited sessions without live descendants and nests under a resumed parent`, () => {

        const resumed = [
            ...stored,
            { babysit_id: `root-2`, tmux_session: `t-root-2`, agent: `claude`, pwd: `/w/app`, resumed_from: `root` },
        ].map( session => session.babysit_id === `root` ? { ...session, superseded_by: `root-2` } : session )
        expect( order_active_sessions( [ { name: `t-other` } ], stored ).map( row => row.name ) ).toEqual( [ `t-other` ] )
        expect( order_active_sessions( [ { name: `t-child` }, { name: `t-root-2` } ], resumed ).map( row => [ row.name, Boolean( row.exited ) ] ) )
            .toEqual( [ [ `t-root-2`, false ], [ `t-child`, false ] ] )

    } )

} )

describe( `exited fork parents in session actions`, () => {

    // The root exited; its fork still runs, so the root keeps row 1
    const stored = [
        { babysit_id: `root`, tmux_session: `t-root`, agent: `claude`, name: `root`, pwd: `/w`, agent_session_id: `n-root` },
        { babysit_id: `child`, tmux_session: `t-child`, agent: `claude`, name: `child`, pwd: `/w`, forked_from: `root`, agent_session_id: `n-child` },
    ]
    const inspect_records = () => ( { records: stored.map( session => ( { session } ) ) } )
    const sessions = async () => [ { name: `t-child` } ]
    const exited = /Session 1 has exited\. Resume it with: babysit resume root/

    it( `refuses close, restart and archive of the exited row by number`, async () => {

        await expect( select_stored_session( `1`, { inspect_records, sessions } ) ).rejects.toThrow( exited )
        expect( ( await select_stored_session( `2`, { inspect_records, sessions } ) ).babysit_id ).toBe( `child` )
        await expect( cmd_restart( { session_id: `1`, flags: {} }, { select: selector => select_stored_session( selector, { inspect_records, sessions } ) } ) ).rejects.toThrow( exited )

        const updates = []
        const archive = selector => cmd_archive( { session_id: selector }, {
            list_sessions_fn: sessions,
            list_stored_sessions_fn: () => stored,
            update_session_fn: id => updates.push( id ),
            print: () => {},
        } )
        await expect( archive( `1` ) ).rejects.toThrow( exited )
        await expect( archive( `root` ) ).rejects.toThrow( /No active session matches root/ )
        await archive( `child` )
        expect( updates ).toEqual( [ `child` ] )

    } )

    it( `restart all only sees live sessions`, async () => {

        expect( ( await unarchived_sessions( { inspect_records, sessions } ) ).map( session => session.babysit_id ) ).toEqual( [ `child` ] )

    } )

    it( `keeps fork details across resumes`, () => {

        const fork = { forked_from: `root`, fork_filesystem: `clone`, fork_history: `native`, fork_base: `abc`, fork_handoff: null, name: `x` }
        expect( fork_lineage( fork ) ).toEqual( { forked_from: `root`, fork_filesystem: `clone`, fork_history: `native`, fork_base: `abc`, fork_handoff: null } )
        expect( fork_lineage( null ) ).toEqual( { forked_from: null, fork_filesystem: null, fork_history: null, fork_base: null, fork_handoff: null } )

    } )

} )
