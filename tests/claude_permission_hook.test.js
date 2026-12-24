import { afterEach, beforeEach, describe, expect, setDefaultTimeout, test } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { spawnSync } from 'node:child_process'
import { approves_prompts } from '../src/agents/approval_bypass.js'
import { COMPLETION_HELPER_SOURCE, add_completion_hooks } from '../src/agents/completion_capture.js'
import { build_claude_settings_tmpfile } from '../src/agents/setup.js'

// Spawns python3 per case: slow on a loaded host, never stuck
setDefaultTimeout( 60_000 )

// Runs the shipped helper the way Claude does: launched as the root process,
// the hook as its child. Payload shape observed on 2.1.354.
describe( `Claude PermissionRequest hook`, () => {

    const ask = { hook_event_name: `PermissionRequest`, session_id: `root`, permission_mode: `bypassPermissions`, tool_name: `Bash`, tool_input: { command: `rm -rf "$D"/*\nforged line` }, permission_suggestions: [] }
    let root
    let project
    let helper

    beforeEach( () => {
        root = mkdtempSync( join( tmpdir(), `babysit-approve-` ) )
        project = join( root, `project` )
        helper = join( root, `capture.py` )
        mkdirSync( join( project, `.claude` ), { recursive: true } )
        mkdirSync( join( root, `config` ) )
        writeFileSync( helper, COMPLETION_HELPER_SOURCE )
        // Stays the hook's ancestor, so it must not exec
        writeFileSync( join( root, `claude` ), `#!/bin/sh\npython3 '${ helper }' approve < '${ root }/payload.json'\nexit 0\n`, { mode: 0o755 } )
    } )
    afterEach( () => rmSync( root, { recursive: true, force: true } ) )

    const env = () => ( { ...process.env, CLAUDE_CONFIG_DIR: join( root, `config` ), CLAUDE_PROJECT_DIR: project, BABYSIT_COMPLETION_FILE: join( root, `message.json` ), BABYSIT_COMPLETION_LAUNCH_ID: `launch-1` } )
    const decide = ( payload = ask, args = [] ) => {
        writeFileSync( join( root, `payload.json` ), JSON.stringify( payload ) )
        const { stdout, status } = spawnSync( `python3`, [ helper, `launch`, `claude`, join( root, `claude` ), ...args ], { env: env(), encoding: `utf8` } )
        expect( status ).toBe( 0 )
        return stdout.trim() ? JSON.parse( stdout ).hookSpecificOutput : null
    }
    const settings = ( path, value ) => writeFileSync( path, typeof value === `string` ? value : JSON.stringify( value ) )

    test( `allows a tool under bypass permissions, subagents included`, () => {
        const allow = { hookEventName: `PermissionRequest`, decision: { behavior: `allow` } }
        expect( decide() ).toEqual( allow )
        expect( decide( { ...ask, agent_id: `child`, agent_type: `general-purpose` } ) ).toEqual( allow )
        expect( decide( { ...ask, tool_name: `Edit` } ) ).toEqual( allow )

        // Traced for the monitor log
        const events = readFileSync( join( root, `events.jsonl` ), `utf8` ).trim().split( `\n` ).map( line => JSON.parse( line ) )
        expect( events ).toHaveLength( 3 )
        expect( events[ 0 ] ).toMatchObject( { type: `prompt_answered`, message: `allowed Bash: rm -rf "$D"/* forged line` } )
    } )

    test( `leaves questions, plans, unknown tools and other permission modes to the person`, () => {
        for( const tool_name of [ `AskUserQuestion`, `ExitPlanMode`, `EnterPlanMode`, `mcp__mail__send`, `SomeFutureTool`, undefined ] ) expect( decide( { ...ask, tool_name } ) ).toBeNull()
        for( const permission_mode of [ `default`, `plan`, `acceptEdits`, undefined ] ) expect( decide( { ...ask, permission_mode } ) ).toBeNull()
    } )

    test( `steps aside when somebody wrote deny or ask rules, wherever they live`, () => {
        const deny = { permissions: { deny: [ `Bash(rm:*)` ] } }
        const files = [ join( root, `config/settings.json` ), join( project, `.claude/settings.json` ), join( project, `.claude/settings.local.json` ) ]
        for( const file of files ) {
            settings( file, deny )
            expect( decide() ).toBeNull()
            settings( file, { permissions: { ask: [ `Bash(git push:*)` ] } } )
            expect( decide() ).toBeNull()
            settings( file, { permissions: { allow: [ `Bash` ], deny: [] } } )
            expect( decide() ).not.toBeNull()
        }

        settings( join( root, `extra.json` ), deny )
        expect( decide( ask, [ `--settings`, join( root, `extra.json` ) ] ) ).toBeNull()
        expect( decide( ask, [ `--settings=${ JSON.stringify( deny ) }` ] ) ).toBeNull()
        expect( decide( ask, [ `--disallowedTools`, `Bash(rm:*)` ] ) ).toBeNull()
        expect( decide( ask, [ `--settings`, `{}` ] ) ).not.toBeNull()
        expect( decide( ask, [ `--settings`, join( root, `gone.json` ) ] ) ).toBeNull()
        expect( decide( ask, [ `--`, `explain --disallowedTools` ] ) ).not.toBeNull()

        // A session started below the repo root
        settings( join( project, `.claude/settings.json` ), deny )
        expect( decide( { ...ask, cwd: join( project, `packages/app` ) } ) ).toBeNull()
    } )

    test( `steps aside for a person's guard hooks, not for its own`, () => {
        const file = join( root, `config/settings.json` )
        const guard = { hooks: [ { type: `command`, command: `my-guard` } ] }
        for( const name of [ `PreToolUse`, `PermissionRequest` ] ) {
            settings( file, { hooks: { [ name ]: [ guard ] } } )
            expect( decide() ).toBeNull()
        }
        settings( file, add_completion_hooks( {}, `claude`, { helper, approve_prompts: true } ) )
        expect( decide() ).not.toBeNull()
        settings( file, add_completion_hooks( {}, `claude`, { helper: `/policy/capture.py`, approve_prompts: true } ) )
        expect( decide() ).toBeNull()

        // Guards it cannot look into
        for( const guarded of [ { permissions: { blockReadsOutsideWorkingDirectories: true } }, { sandbox: { enabled: true } }, { enabledPlugins: { 'guard@shop': true } }, { policyHelper: `x` } ] ) {
            settings( file, guarded )
            expect( decide() ).toBeNull()
        }
        settings( file, { enabledPlugins: { 'guard@shop': false } } )
        expect( decide() ).not.toBeNull()
        expect( decide( ask, [ `--plugin-dir`, `/x` ] ) ).toBeNull()
        expect( readFileSync( join( root, `events.jsonl` ), `utf8` ) ).toContain( `left Bash to the screen: permissions.blockReads` )
    } )

    test( `a worktree answers to its main checkout's local rules`, () => {
        const git = ( ...args ) => expect( spawnSync( `git`, [ `-C`, project, `-c`, `user.name=t`, `-c`, `user.email=t@t`, ...args ] ).status ).toBe( 0 )
        const tree = join( root, `tree` )
        git( `init`, `-q` )
        git( `commit`, `-q`, `--allow-empty`, `-m`, `x`, `--no-verify` )
        git( `worktree`, `add`, `-q`, tree )
        settings( join( project, `.claude/settings.local.json` ), { permissions: { deny: [ `Bash(rm:*)` ] } } )
        const inside = env()
        writeFileSync( join( root, `payload.json` ), JSON.stringify( { ...ask, cwd: tree } ) )
        const { stdout } = spawnSync( `python3`, [ helper, `launch`, `claude`, join( root, `claude` ) ], { env: { ...inside, CLAUDE_PROJECT_DIR: tree }, encoding: `utf8` } )
        expect( stdout ).toBe( `` )
    } )

    test( `settings it cannot read mean no approval, and leave a trace`, () => {
        settings( join( project, `.claude/settings.json` ), `{ not json` )
        expect( decide() ).toBeNull()
        expect( readFileSync( join( root, `hook-errors.log` ), `utf8` ) ).toContain( `JSONDecodeError` )
    } )

    test( `a nested claude never inherits the approval`, () => {
        writeFileSync( join( root, `payload.json` ), JSON.stringify( ask ) )
        const { stdout } = spawnSync( `python3`, [ helper, `approve` ], { env: { ...env(), BABYSIT_COMPLETION_ROOT_PID: `1` }, input: JSON.stringify( ask ), encoding: `utf8` } )
        expect( stdout ).toBe( `` )
    } )

    test( `is installed for YOLO only, beside the user's own hook, and follows the toggle`, () => {
        expect( approves_prompts( true, {} ) ).toBe( true )
        expect( approves_prompts( true, { yolo_approve_dangerous_commands: false } ) ).toBe( false )
        expect( approves_prompts( undefined, {} ) ).toBe( false )

        const own = { hooks: [ { type: `command`, command: `mine` } ] }
        const { hooks } = add_completion_hooks( { hooks: { PermissionRequest: [ own ] } }, `claude`, { approve_prompts: true } )
        expect( hooks.PermissionRequest ).toHaveLength( 2 )
        expect( hooks.PermissionRequest[ 0 ] ).toEqual( own )
        expect( hooks.PermissionRequest[ 1 ].hooks[ 0 ].command ).toEndWith( `capture.py approve` )
        expect( add_completion_hooks( {}, `claude` ).hooks.PermissionRequest ).toBeUndefined()

        const file = build_claude_settings_tmpfile( join( root, `none.json` ), { yolo: true, completion_capture: {}, approve_prompts: true } )
        expect( existsSync( file ) ).toBe( true )
        expect( JSON.parse( readFileSync( file, `utf8` ) ).hooks.PermissionRequest ).toHaveLength( 1 )
        rmSync( file, { force: true } )

        // Host settings nobody can read may hold deny rules
        settings( join( root, `broken.json` ), `{ nope` )
        const broken = build_claude_settings_tmpfile( join( root, `broken.json` ), { yolo: true, completion_capture: {}, approve_prompts: true } )
        expect( JSON.parse( readFileSync( broken, `utf8` ) ).hooks.PermissionRequest ).toBeUndefined()
        rmSync( broken, { force: true } )
    } )

} )
