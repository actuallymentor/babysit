import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { PassThrough } from 'node:stream'

import { launch_menu, restart_from_menu } from '../src/cli/launcher.js'
import { parse_args } from '../src/cli/parse.js'
import { read_launch_defaults, save_launch_defaults } from '../src/babysit/launch_defaults.js'

const down = `\x1b[B`
const up = `\x1b[A`
const right = `\x1b[C`
const left = `\x1b[D`
let root
let options

beforeEach( () => {

    root = mkdtempSync( join( tmpdir(), `babysit-launcher-` ) )
    const cwd = join( root, `project` )
    mkdirSync( cwd )
    // No real subscriptions or quota probes leak into menu tests
    options = { cwd, defaults_path: join( root, `defaults.json` ), list_accounts: () => [], cached_usage: () => ( {} ), probe_usage: async () => [], read_groups: () => [] }

} )

afterEach( () => rmSync( root, { recursive: true, force: true } ) )

const open_menu = async ( extra = {}, { raw = false, flowing = false } = {} ) => {

    const input = new PassThrough()
    const output = new PassThrough()
    const raw_modes = []
    let rendered = ``

    input.isTTY = true
    input.isRaw = raw
    input.setRawMode = raw => {
        input.isRaw = raw
        raw_modes.push( raw )
    }
    output.isTTY = true
    output.columns = 100
    output.on( `data`, chunk => rendered += chunk.toString() )
    if( flowing ) input.resume()

    const result = launch_menu( { ...options, input, output, ...extra } )

    // Wait for input ownership, then send terminal bytes through readline itself.
    for( let attempt = 0; !input.isRaw && attempt < 100; attempt++ ) {
        await new Promise( resolve => setImmediate( resolve ) )
    }
    expect( input.isRaw ).toBe( true )

    return { input, output, raw_modes, result, rendered: () => rendered }

}

describe( `launcher routing`, () => {

    it( `opens bare and named launches while preserving explicit commands`, () => {

        expect( parse_args( [] ).verb ).toBe( `launch` )
        expect( parse_args( [ `fix the dashboard` ] ) ).toMatchObject( {
            verb: `launch`, flags: { name: `fix the dashboard` },
        } )
        expect( parse_args( [ `constructor` ] ) ).toMatchObject( {
            verb: `launch`, flags: { name: `constructor` },
        } )
        expect( parse_args( [ `codex` ] ) ).toMatchObject( { verb: `start`, agent: `codex` } )
        expect( parse_args( [ `resume` ] ).verb ).toBe( `resume` )
        expect( parse_args( [ `list` ] ).verb ).toBe( `list` )
        expect( parse_args( [ `fix`, `--yolo` ] ) ).toMatchObject( { verb: `launch`, flags: { name: `fix`, yolo: true } } )

    } )

} )

describe( `launch defaults`, () => {

    it( `remembers each project and uses the latest launch for unknown projects`, async () => {

        const other = { ...options, cwd: join( root, `other` ) }
        const unknown = { ...options, cwd: join( root, `unknown` ) }
        mkdirSync( other.cwd )
        mkdirSync( unknown.cwd )

        await save_launch_defaults( parse_args( [ `codex`, `--docker`, `--yolo`, `--name`, `private name` ] ), options )
        await save_launch_defaults( parse_args( [ `opencode`, `--sandbox`, `--loop` ] ), other )

        expect( await read_launch_defaults( options ) ).toMatchObject( {
            agent: `codex`, docker: true, yolo: true, clone: false, loop: false, mode: `regular`,
        } )
        expect( await read_launch_defaults( unknown ) ).toEqual( await read_launch_defaults( other ) )
        expect( await read_launch_defaults( other ) ).toMatchObject( { agent: `opencode`, mode: `sandbox`, loop: true } )
        expect( readFileSync( options.defaults_path, `utf8` ) ).not.toContain( `private name` )

    } )

    it( `recognizes a project through a symlink`, async () => {

        const alias = join( root, `alias` )
        symlinkSync( options.cwd, alias )
        await save_launch_defaults( parse_args( [ `opencode`, `--clone` ] ), options )
        const other = { ...options, cwd: join( root, `other` ) }
        mkdirSync( other.cwd )
        await save_launch_defaults( parse_args( [ `claude` ] ), other )

        expect( await read_launch_defaults( { ...options, cwd: alias } ) ).toMatchObject( {
            agent: `opencode`, clone: true,
        } )

    } )

    it( `recovers from corrupt preferences with usable built-in defaults`, async () => {

        const defaults = await read_launch_defaults( options )
        writeFileSync( options.defaults_path, `{broken` )
        expect( await read_launch_defaults( options ) ).toEqual( defaults )

    } )

    it( `rejects malformed saved fields and conflicting clone modes`, () => {

        const defaults = read_launch_defaults( options )
        writeFileSync( options.defaults_path, JSON.stringify( { global: {
            agent: `unknown`, mode: `invalid`, docker: `true`, yolo: 1, loop: {}, clone: [],
        } } ) )
        expect( read_launch_defaults( options ) ).toEqual( defaults )

        writeFileSync( options.defaults_path, JSON.stringify( { global: {
            agent: `codex`, mode: `mudbox`, clone: true, yolo: true,
        } } ) )
        expect( read_launch_defaults( options ) ).toMatchObject( {
            agent: `codex`, mode: `mudbox`, clone: false, yolo: true,
        } )

    } )

} )

describe( `interactive launch menu`, () => {

    it( `accepts names beginning with a dash as literal names`, async () => {
        const menu = await open_menu( { name: `--wip` } )
        menu.input.write( `\r` )
        expect( await menu.result ).toMatchObject( { flags: { name: `--wip` }, passthrough: [] } )
    } )

    it( `restores the screen if enabling raw input fails`, async () => {
        const input = new PassThrough()
        const output = new PassThrough()
        let rendered = ``
        input.isTTY = true
        output.isTTY = true
        output.on( `data`, chunk => rendered += chunk.toString() )
        input.setRawMode = () => {
            throw new Error( `terminal disconnected` )
        }
        await expect( launch_menu( { ...options, input, output } ) ).rejects.toThrow( `terminal disconnected` )
        expect( rendered ).toContain( `\x1b[?25h\x1b[?1049l` )
    } )

    it( `rejects redirected input or output before changing the terminal`, async () => {

        for( const redirected of [ `input`, `output` ] ) {
            const input = new PassThrough()
            const output = new PassThrough()
            let raw_changed = false
            input.isTTY = redirected !== `input`
            output.isTTY = redirected !== `output`
            input.setRawMode = () => raw_changed = true

            await expect( launch_menu( { ...options, input, output } ) ).rejects.toThrow( /interactive terminal/ )
            expect( raw_changed ).toBe( false )
            expect( output.readableLength ).toBe( 0 )
        }

    } )

    it( `restores terminal state on EOF or input failure`, async () => {

        const ended = await open_menu()
        ended.input.end()
        expect( await ended.result ).toBeNull()
        expect( ended.raw_modes ).toEqual( [ true, false ] )
        expect( ended.rendered() ).toEndWith( `\x1b[?25h\x1b[?1049l` )
        expect( ended.output.listenerCount( `resize` ) ).toBe( 0 )

        const failed = await open_menu()
        failed.input.emit( `error`, new Error( `terminal disconnected` ) )
        await expect( failed.result ).rejects.toThrow( `terminal disconnected` )
        expect( failed.raw_modes ).toEqual( [ true, false ] )
        expect( failed.input.isPaused() ).toBe( true )
        expect( failed.rendered() ).toEndWith( `\x1b[?25h\x1b[?1049l` )

    } )

    it( `preserves a caller's existing raw and flowing input state`, async () => {

        const menu = await open_menu( {}, { raw: true, flowing: true } )
        menu.input.write( `\x03` )
        expect( await menu.result ).toBeNull()
        expect( menu.raw_modes ).toEqual( [ true, true ] )
        expect( menu.input.readableFlowing ).toBe( true )
        menu.input.pause()

    } )

    it( `edits the second-line name and toggles all flags using terminal keys`, async () => {

        await save_launch_defaults( parse_args( [ `claude` ] ), options )
        const menu = await open_menu( { name: `draft` } )

        menu.input.write( `${ right }${ down }\x7f\x7f\x7f\x7f\x7ffix login${ down } ${ down } ${ down } ${ down } ${ down } \r` )
        expect( await menu.result ).toMatchObject( {
            verb: `start`, agent: `codex`, passthrough: [],
            flags: { name: `fix login`, docker: true, devices: true, adb: true, ios: true, yolo: true, clone: true, loop: true, sandbox: false, mudbox: false },
        } )
        expect( menu.raw_modes ).toEqual( [ true, false ] )
        expect( menu.input.isPaused() ).toBe( true )
        expect( menu.input.listenerCount( `keypress` ) ).toBe( 0 )

    } )

    it( `keeps ADB, iOS and the free-text rows behind Advanced and never remembers them`, async () => {

        await save_launch_defaults( parse_args( [ `claude` ] ), options )
        const menu = await open_menu()

        // Collapsed: Advanced is the last row, and its rows are not drawn
        expect( menu.rendered() ).toContain( `Advanced ▸` )
        expect( menu.rendered() ).not.toContain( `Ports` )

        // Open Advanced (row 8), then ADB, skip iOS, Mac, Windows, AGENTS.md, Read transcripts and Host, type ports, log and args
        menu.input.write( `${ down.repeat( 8 ) } ${ down } ${ down.repeat( 7 ) }5173, 3000:80${ down }on${ down }--model "opus 4"\r` )
        const cmd = await menu.result
        expect( cmd.flags ).toMatchObject( { adb: true, ios: false, devices: false, log: `` } )
        expect( cmd.flags.ports ).toEqual( [ `5173:5173`, `3000:80` ] )
        expect( cmd.passthrough ).toEqual( [ `--model`, `opus 4` ] )
        expect( menu.rendered() ).toContain( `Ports` )

        // Only the top-level switches are remembered, Devices included
        save_launch_defaults( cmd, options )
        expect( read_launch_defaults( options ) ).not.toHaveProperty( `adb` )
        const stored = readFileSync( options.defaults_path, `utf8` )
        for( const secret of [ `5173`, `model`, `adb`, `ports` ] ) expect( stored ).not.toContain( secret )

        const devices = await open_menu()
        devices.input.write( `${ down.repeat( 3 ) } \r` )
        const chosen = await devices.result
        expect( chosen.flags ).toMatchObject( { devices: true, adb: true, ios: true } )
        save_launch_defaults( chosen, options )
        expect( read_launch_defaults( options ) ).toMatchObject( { devices: true } )

    } )

    it( `picks a DNS preset under Advanced; the default adds no flag`, async () => {

        await save_launch_defaults( parse_args( [ `claude` ] ), options )

        // Advanced, then the DNS row after Args
        const menu = await open_menu()
        expect( menu.rendered() ).not.toContain( `DNS` )
        menu.input.write( `${ down.repeat( 8 ) } ${ down.repeat( 11 ) }` )
        await new Promise( resolve => setTimeout( resolve, 20 ) )
        expect( menu.rendered() ).toContain( `›   DNS     ‹ CF Malware Blocked ›  1.1.1.2, 1.0.0.2` )
        menu.input.write( `${ right }${ right }` )
        await new Promise( resolve => setTimeout( resolve, 20 ) )
        expect( menu.rendered() ).toContain( `‹ Host default ›  this machine's resolvers` )
        menu.input.write( `\r` )
        expect( ( await menu.result ).flags.dns ).toBe( `host` )

        const plain = await open_menu()
        plain.input.write( `\r` )
        expect( ( await plain.result ).flags.dns ).toBe( false )

    } )

    it( `picks a Claude subscription under Advanced and shows its usage`, async () => {

        await save_launch_defaults( parse_args( [ `claude` ] ), options )
        const probed = []
        const accounts = {
            list_accounts: () => [ { name: `default`, token: `a` }, { name: `work`, token: `b` } ],
            cached_usage: () => ( { default: { headroom: 90 } } ),
            probe_usage: async list => {
                probed.push( list.map( ( { name } ) => name ) )
                return [ { name: `default`, status: `ok`, headroom: 70 }, { name: `work`, status: `ok`, headroom: 25 } ]
            },
        }

        // Advanced, then the Account row after Args and DNS; probe once, cached value first
        const menu = await open_menu( accounts )
        expect( menu.rendered() ).not.toContain( `Account` )
        menu.input.write( `${ down.repeat( 8 ) } ${ down.repeat( 12 ) }` )
        await new Promise( resolve => setTimeout( resolve, 20 ) )
        expect( menu.rendered() ).toContain( `first with room → default, 10% used` )
        expect( menu.rendered() ).toContain( `first with room → default, 30% used` )

        menu.input.write( `${ right }${ right }` )
        await new Promise( resolve => setTimeout( resolve, 20 ) )
        expect( menu.rendered() ).toContain( `‹ work ›  75% used` )
        menu.input.write( `\r` )
        expect( ( await menu.result ).flags.account ).toBe( `work` )
        expect( probed ).toEqual( [ [ `default`, `work` ] ] )

        // Auto adds no flag; other agents and `init` get no row
        const auto = await open_menu( accounts )
        auto.input.write( `\r` )
        expect( ( await auto.result ).flags.account ).toBe( false )

        // A typo stays selected so the launch can reject it; a failed probe reads as unknown
        const typo = await open_menu( { ...accounts, initial: { account: `wrok` }, probe_usage: async () => [ { name: `default`, status: `error`, headroom: null } ] } )
        typo.input.write( `${ down.repeat( 20 ) }${ right }` )
        await new Promise( resolve => setTimeout( resolve, 20 ) )
        expect( typo.rendered() ).toContain( `first with room` )
        expect( typo.rendered() ).not.toContain( `→ default` )
        typo.input.write( `${ left }\r` )
        expect( ( await typo.result ).flags.account ).toBe( `wrok` )

        // A fork's auto keeps the parent's account, and says so
        const fork = await open_menu( { ...accounts, submit: `fork` } )
        fork.input.write( `${ down.repeat( 8 ) } ${ down.repeat( 11 ) }` )
        await new Promise( resolve => setTimeout( resolve, 20 ) )
        expect( fork.rendered() ).toContain( `‹ inherit ›  parent's account` )
        fork.input.write( `\x03` )
        await fork.result

        const save = await open_menu( { ...accounts, submit: `save` } )
        save.input.write( `${ down.repeat( 8 ) } ` )
        await new Promise( resolve => setTimeout( resolve, 20 ) )
        expect( save.rendered() ).not.toContain( `Account` )
        save.input.write( `\x03` )
        await save.result

    } )

    it( `reports a bad port under the menu instead of launching`, async () => {

        const menu = await open_menu()
        menu.input.write( `${ down.repeat( 8 ) } ${ down.repeat( 8 ) }nope\r` )
        await new Promise( resolve => setTimeout( resolve, 50 ) )
        expect( menu.rendered() ).toMatch( /Invalid --port/ )
        menu.input.write( `\x03` )
        expect( await menu.result ).toBeNull()

    } )

    it( `starts with remembered agent and flags, and accepts Enter from the model row`, async () => {

        await save_launch_defaults( parse_args( [ `opencode`, `--yolo`, `--loop`, `--mudbox` ] ), options )
        const menu = await open_menu()
        menu.input.write( `\r` )

        expect( await menu.result ).toMatchObject( {
            agent: `opencode`, flags: { name: false, yolo: true, loop: true, mudbox: true, sandbox: false },
        } )

    } )

    it( `cycles models in both directions and keeps clone compatible with modes`, async () => {

        await save_launch_defaults( parse_args( [ `claude`, `--clone` ] ), options )
        const menu = await open_menu()
        menu.input.write( `${ left }${ right }${ down.repeat( 7 ) }${ right }\r` )

        expect( await menu.result ).toMatchObject( {
            agent: `claude`, flags: { clone: false, sandbox: true, mudbox: false },
        } )

        const second = await open_menu()
        second.input.write( `${ down.repeat( 7 ) }${ left }${ up.repeat( 2 ) } \r` )
        expect( await second.result ).toMatchObject( {
            flags: { clone: true, sandbox: false, mudbox: false },
        } )

    } )

    it( `cancels with Escape or Ctrl+C without changing preferences`, async () => {

        await save_launch_defaults( parse_args( [ `claude` ] ), options )
        const before = readFileSync( options.defaults_path, `utf8` )

        for( const cancel of [ `\x1b`, `\x03` ] ) {
            const menu = await open_menu()
            menu.input.write( `${ right }${ cancel }` )
            expect( await menu.result ).toBeNull()
            expect( menu.raw_modes ).toEqual( [ true, false ] )
            expect( menu.input.isPaused() ).toBe( true )
        }

        expect( readFileSync( options.defaults_path, `utf8` ) ).toBe( before )

    } )

    it( `validates a name before launching and allows correcting it`, async () => {

        const menu = await open_menu( { name: `123` } )
        menu.input.write( `\r` )
        await new Promise( resolve => setImmediate( resolve ) )
        expect( menu.input.isRaw ).toBe( true )
        expect( menu.rendered() ).toMatch( /reserved|numbers|name/i )

        menu.input.write( `${ down }\x7f\x7f\x7frelease\r` )
        expect( await menu.result ).toMatchObject( { flags: { name: `release` } } )

    } )

} )

describe( `environment section`, () => {

    const groups = [
        { title: `Github`, default: true, keys: [ `GH_TOKEN`, `GIT_AUTHOR_EMAIL` ] },
        { title: `Apple`, default: false, keys: [ `APPLE_ID` ] },
        { title: null, default: true, keys: [ `LOOSE` ] },
    ]
    const with_groups = { read_groups: () => groups }

    it( `sends the rc defaults as --env-exclude without opening the section`, async () => {
        const menu = await open_menu( with_groups )
        expect( menu.rendered() ).toContain( `Environment ▸  3/4 ~/.babysitrc variables passed` )
        menu.input.write( `\r` )
        expect( ( await menu.result ).flags.env_exclude ).toEqual( [ `APPLE_ID` ] )
    } )

    it( `expands a group with → and toggles one variable with Space`, async () => {
        const menu = await open_menu( with_groups )
        // ↑ wraps to the Environment row, → opens it, ↓ Github, → expands it, ↓ GH_TOKEN
        menu.input.write( `${ up }${ right }${ down }${ right }${ down } ` )
        await new Promise( resolve => setImmediate( resolve ) )
        expect( menu.rendered() ).toContain( `[-] ▾ Github` )
        expect( menu.rendered() ).toContain( `    [ ] GH_TOKEN` )
        expect( menu.rendered() ).toContain( `  [x] LOOSE` )
        menu.input.write( `\r` )
        expect( ( await menu.result ).flags.env_exclude ).toEqual( [ `GH_TOKEN`, `APPLE_ID` ] )
    } )

    it( `picks or clears a whole group with Space`, async () => {
        const menu = await open_menu( with_groups )
        menu.input.write( `${ up }${ right }${ down } ${ down } \r` )
        expect( ( await menu.result ).flags.env_exclude ).toEqual( [ `GH_TOKEN`, `GIT_AUTHOR_EMAIL` ] )
    } )

    it( `prefers flags, then this workspace's picks, over group defaults`, async () => {
        const typed = await open_menu( { ...with_groups, initial: { env_exclude: [ `LOOSE` ] } } )
        typed.input.write( `\r` )
        expect( ( await typed.result ).flags.env_exclude ).toEqual( [ `LOOSE` ] )

        const picks = { GH_TOKEN: false, GIT_AUTHOR_EMAIL: true, APPLE_ID: true, LOOSE: true }
        save_launch_defaults( { ...parse_args( [ `claude` ] ), env_picks: picks }, options )
        expect( read_launch_defaults( options ).env ).toEqual( picks )
        const saved = await open_menu( with_groups )
        saved.input.write( `\r` )
        const chosen = await saved.result
        expect( chosen.flags.env_exclude ).toEqual( [ `GH_TOKEN` ] )
        expect( chosen.env_picks ).toEqual( picks )
    } )

    it( `never carries one workspace's picks into a new one`, () => {
        save_launch_defaults( { ...parse_args( [ `claude` ] ), env_picks: { APPLE_ID: true } }, options )
        expect( read_launch_defaults( { ...options, cwd: root } ).env ).toEqual( {} )
    } )

    it( `keeps an exclusion the rc no longer lists`, async () => {
        const menu = await open_menu( { ...with_groups, initial: { env_exclude: [ `SHELL_ONLY` ] } } )
        menu.input.write( `\r` )
        expect( ( await menu.result ).flags.env_exclude ).toEqual( [ `SHELL_ONLY` ] )
    } )

    it( `hides the section when host context is ignored, sending no list`, async () => {
        const menu = await open_menu( { ...with_groups, initial: { ignore_host_agents_md: true } } )
        expect( menu.rendered() ).not.toContain( `Environment` )
        menu.input.write( `\r` )
        expect( ( await menu.result ).flags.env_exclude ).toBeNull()
    } )

} )

describe( `restart menu`, () => {

    const session = {
        babysit_id: `s1`, agent: `codex`, name: `api`, modifiers: [ `yolo`, `adb` ], ports: [ `3000:3000` ],
        launch_spec: { args: [ `--model`, `gpt-6` ] },
    }

    // Menu seam that records what it was opened with and answers like the real menu
    const recording = answer => {
        const opened = []
        const menu = async options => {
            opened.push( options )
            return answer( options )
        }
        return { opened, menu }
    }

    it( `prefills the menu with the session as it runs`, async () => {
        const { opened, menu } = recording( () => null )
        expect( await restart_from_menu( session, { menu } ) ).toBeNull()
        expect( opened[0] ).toMatchObject( {
            name: `api`, submit: `restart`,
            initial: { agent: `codex`, mode: `regular`, yolo: true, docker: false, devices: false, adb: true, clone: false, ports: [ `3000:3000` ], args: [ `--model`, `gpt-6` ] },
        } )
    } )

    it( `returns every switch, unchecked ones included, plus the agent arguments`, async () => {
        const { menu } = recording( () => ( { ...parse_args( [ `codex`, `--docker`, `--devices`, `--name=api` ] ), passthrough: [ `--model`, `gpt-7` ] } ) )
        const chosen = await restart_from_menu( session, { menu } )
        expect( chosen.modes ).toMatchObject( { docker: true, devices: true, adb: true, ios: true, mac: true, windows: true, yolo: false, name: `api`, ports: [] } )
        expect( chosen.modes.account ).toBeUndefined()
        expect( chosen.passthrough ).toEqual( [ `--model`, `gpt-7` ] )
    } )

    it( `fixes the agent and workspace, and refuses modes that would lose the conversation`, async () => {
        const { opened, menu } = recording( () => null )
        await restart_from_menu( { ...session, clone_path: `/clones/s1`, launch_spec: { args: [], log: `` } }, { menu } )
        const [ { validate, fixed, initial } ] = opened
        expect( fixed ).toEqual( [ `agent`, `clone`, `host` ] )
        expect( initial.log ).toBe( true )
        expect( () => validate( parse_args( [ `codex`, `--sandbox` ] ) ) ).toThrow( `Sandbox has no conversation storage` )
        expect( () => validate( parse_args( [ `codex`, `--clone`, `--docker` ] ) ) ).not.toThrow()
    } )

    it( `ignores keys on fixed rows`, async () => {
        const menu = await open_menu( { initial: { agent: `codex` }, fixed: [ `agent` ] } )
        menu.input.write( right )
        menu.input.write( `\r` )
        expect( ( await menu.result ).agent ).toBe( `codex` )
        expect( menu.rendered() ).toContain( `codex  (fixed)` )
    } )

    it( `shows a refusal under the real menu instead of submitting`, async () => {
        const menu = await open_menu( { validate: () => {
            throw new Error( `nope` )
        } } )
        menu.input.write( `\r` )
        await new Promise( resolve => setImmediate( resolve ) )
        expect( menu.rendered() ).toContain( `nope` )
        menu.input.write( `\x1b` )
        await new Promise( resolve => setTimeout( resolve, 80 ) )
        expect( await menu.result ).toBeNull()
    } )

} )
