import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'

import { repo_key_for } from '../src/asks/store.js'
import { ask_session, create_logos, logos_enabled, read_pick, read_repository } from '../src/web_host/logos.js'
import { create_publisher } from '../src/web_host/publisher.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'

const names_in = async ( ...args ) => ( await read_repository( ...args ) ).images.map( ( { name } ) => name )
const SVG = `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 10 10"><path d="M0 0h10v10z"/></svg>`

let dir
beforeEach( () => dir = mkdtempSync( join( tmpdir(), `babysit-logos-` ) ) )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

// A real git repository: `files` by path, all of them known to git
const repository = ( name, files ) => {
    const path = join( dir, name )
    for( const [ file, content ] of Object.entries( files ) ) {
        mkdirSync( dirname( join( path, file ) ), { recursive: true } )
        writeFileSync( join( path, file ), content )
    }
    execFileSync( `git`, [ `init`, `--quiet` ], { cwd: path } )
    execFileSync( `git`, [ `add`, `--all` ], { cwd: path } )
    return path
}

describe( `what is asked`, () => {

    it( `lists the images in git, the likeliest names first, never what can't be shown`, async () => {
        const path = repository( `app`, { 'README.md': `x`, 'docs/deep/logo.svg': SVG, 'photo.jpg': `x`, 'icon.png': `x`, 'icons/close.svg': SVG, 'huge-logo.svg': `x`.repeat( 600_000 ), 'lfs-logo.png': `version https://git-lfs.github.com/spec/v1\noid sha256:1`, 'node_modules/a/logo.svg': SVG } )
        writeFileSync( join( path, `untracked-logo.svg` ), SVG )
        expect( await names_in( path ) ).toEqual( [ `icon.png`, `docs/deep/logo.svg`, `icons/close.svg`, `photo.jpg` ] )
        expect( await names_in( repository( `plain`, { 'a.svg': SVG, 'b.txt': `x` } ) ) ).toEqual( [ `a.svg` ] )
        mkdirSync( join( dir, `no-git` ) )
        expect( await names_in( join( dir, `no-git` ) ) ).toEqual( [] )
        expect( read_repository( path, { run_command: async () => {
            throw new Error( `timed out` )
        } } ) ).rejects.toThrow( `timed out` )
    } )

    it( `reads only a README that is in git`, async () => {
        const path = repository( `app`, { 'logo.svg': SVG } )
        writeFileSync( join( path, `README.md` ), `my own notes` )
        expect( ( await read_repository( path ) ).readme ).toBe( `` )
        execFileSync( `git`, [ `add`, `--all` ], { cwd: path } )
        expect( ( await read_repository( path ) ).readme ).toBe( `my own notes` )
    } )

    it( `takes a path from the list or "none", and nothing else`, () => {
        const images = [ { name: `web/icon.svg` }, { name: `logo.png` } ]
        expect( read_pick( `\`web/icon.svg\`\n`, images ) ).toBe( `web/icon.svg` )
        expect( read_pick( `The square one:\nlogo.png`, images ) ).toBe( `logo.png` )
        expect( read_pick( `None.`, images ) ).toBe( null )
        for( const bad of [ ``, `../../etc/passwd`, `icon.svg`, `web/icon.svg or logo.png`, undefined ] ) expect( () => read_pick( bad, images ) ).toThrow()
    } )

} )

describe( `who is asked`, () => {

    const asked = async ( session, seams = {} ) => {
        const calls = []
        await ask_session( session, `which`, { accounts: () => [], run_command: async ( command, args, options ) => calls.push( { command, args, options } ), ...seams } )
        return calls
    }
    const host = { env: { PATH: `/bin` }, accounts: () => [ { name: `work`, token: `t1` } ], resolve_bin: name => `/bin/${ name }` }

    it( `the thread's own agent, in its container; OpenCode on the thread's own model`, async () => {
        for( const [ agent, cli ] of [ [ `claude`, `claude` ], [ `codex`, `codex` ], [ `antigravity`, `agy` ], [ `opencode`, `opencode` ] ] ) {
            const calls = await asked( { agent, container_id: `c1`, launch_spec: { args: [ `--model`, `openai/gpt-6-luna` ] } } )
            expect( calls ).toHaveLength( 1 )
            const [ { args } ] = calls
            expect( args ).toContain( `c1` )
            expect( args.slice( args.indexOf( `env` ), args.indexOf( `env` ) + 3 ) ).toEqual( [ `env`, `OPENCODE_PERMISSION={"*":"deny"}`, cli ] )
            if( agent === `opencode` ) expect( args.slice( -3 ) ).toEqual( [ `--model`, `openai/gpt-6-luna`, `which` ] )
        }
    } )

    it( `on the host for a host thread, with its account and profile folder, never in Docker`, async () => {
        const [ claude ] = await asked( { agent: `claude`, runtime: `host`, claude_account: `work` }, host )
        expect( claude.command ).toBe( `/bin/claude` )
        expect( claude.options.env.CLAUDE_CODE_OAUTH_TOKEN ).toBe( `t1` )
        expect( claude.options.cwd ).not.toBe( process.cwd() )
        const [ codex ] = await asked( { agent: `codex`, runtime: `host`, launch_spec: { environment: { CODEX_HOME: `/profiles/work` } } }, host )
        expect( codex.command ).toBe( `/bin/codex` )
        expect( codex.options.env.CODEX_HOME ).toBe( `/profiles/work` )
        // Started with the default profile, while this service has one of its own
        const [ plain ] = await asked( { agent: `codex`, runtime: `host`, claude_account: `old`, launch_spec: { environment: {} } }, { ...host, env: { PATH: `/bin`, CODEX_HOME: `/profiles/service` } } )
        expect( plain.options.env.CODEX_HOME ).not.toBe( `/profiles/service` )
        // A colleague's account is looked up among theirs
        const owners = []
        await asked( { agent: `claude`, runtime: `host`, claude_account: `work`, owner: `u_ada` }, { ...host, accounts: ( { owner } ) => owners.push( owner ) && [ { name: `work`, token: `t2` } ] } )
        expect( owners ).toEqual( [ `u_ada` ] )
    } )

    it( `nobody when its account is gone or its CLI is not installed`, async () => {
        expect( asked( { agent: `claude`, runtime: `host`, claude_account: `old` }, host ) ).rejects.toThrow( `account` )
        expect( asked( { agent: `claude`, runtime: `host` }, { ...host, resolve_bin: () => null } ) ).rejects.toThrow( `not installed` )
    } )

} )

describe( `the logos`, () => {

    const START = Date.parse( `2026-12-28T12:00:00Z` )
    const thread = ( name, extra = {} ) => ( { babysit_id: name, thread_id: name, tmux_session: name, container_id: name, agent: `claude`, pwd: join( dir, name ), started_at: `2026-12-28T11:00:00Z`, ...extra } )
    const live = new Set( [ `app`, `site`, `cast` ] )
    const key = name => repo_key_for( join( dir, name ) )

    // `answers`: per agent, what it says (an Error: it fails). `later( minutes )` moves the clock and looks again
    const world = ( answers, records = [ thread( `app` ) ] ) => {
        const state = { now: START, on: true, prompts: [], changes: 0 }
        const options = {
            path: join( dir, `logos.json` ), bridge_dir: join( dir, `bridge` ), now: () => state.now, enabled: () => state.on, on_change: () => state.changes += 1,
            ask: async ( { agent }, prompt ) => {
                state.prompts.push( { agent, prompt } )
                if( answers[ agent ] instanceof Error ) throw answers[ agent ]
                return answers[ agent ]
            },
        }
        const logos = create_logos( options )
        const later = async ( minutes = 0 ) => {
            state.now += minutes * 60_000
            logos.look( records, live )
            await logos.settled()
            return state.prompts.length
        }
        return { state, options, logos, later }
    }
    const shown = id => readFileSync( join( dir, `bridge`, `state`, `logos`, id ), `utf8` )

    it( `are asked for once per repository, and survive a restart and a new bridge folder`, async () => {
        repository( `app`, { 'logo.svg': SVG, 'README.md': `# Casts video` } )
        repository( `site`, { 'readme.txt': `no images here` } )
        const { state, options, logos, later } = world( { claude: `logo.svg` }, [ thread( `app` ), thread( `app`, { babysit_id: `app-2` } ), thread( `site` ) ] )

        for( let pass = 0; pass < 4; pass++ ) await later()
        // The one without images costs no question
        expect( state.prompts ).toHaveLength( 1 )
        expect( state.prompts[ 0 ].prompt ).toContain( `# Casts video` )
        expect( state.changes ).toBe( 1 )
        const published = logos.published()
        expect( Object.keys( published ) ).toEqual( [ key( `app` ) ] )

        // The next start of the service still has it; a lost folder is filled again without asking
        const restarted = create_logos( options )
        expect( restarted.published() ).toEqual( published )
        rmSync( join( dir, `bridge` ), { recursive: true } )
        expect( restarted.published() ).toEqual( {} )
        restarted.look( [ thread( `app` ) ], live )
        await restarted.settled()
        expect( restarted.published() ).toEqual( published )
        expect( shown( published[ key( `app` ) ] ) ).toBe( SVG )
        expect( state.prompts ).toHaveLength( 1 )
    } )

    it( `follow the file by themselves; asked again only when it is gone`, async () => {
        const path = repository( `app`, { 'logo.svg': SVG } )
        const { state, logos, later } = world( { claude: `logo.svg` } )
        await later()
        const { [ key( `app` ) ]: before } = logos.published()

        // Drawn anew under the same name
        writeFileSync( join( path, `logo.svg` ), SVG.replace( `M0 0`, `M1 1` ) )
        expect( await later( 59 ) ).toBe( 1 )
        expect( logos.published()[ key( `app` ) ] ).toBe( before )
        expect( await later( 1 ) ).toBe( 1 )
        const { [ key( `app` ) ]: after } = logos.published()
        expect( after ).not.toBe( before )
        expect( readdirSync( join( dir, `bridge`, `state`, `logos` ) ) ).toEqual( [ after ] )

        // More images are no reason to ask, or to change it
        writeFileSync( join( path, `icon.png` ), `x` )
        execFileSync( `git`, [ `add`, `--all` ], { cwd: path } )
        expect( await later( 60 ) ).toBe( 1 )
        expect( logos.published()[ key( `app` ) ] ).toBe( after )

        // Emptied, or left to Git LFS: the good copy stays
        for( const content of [ ``, `version https://git-lfs.github.com/spec/v1\n` ] ) {
            writeFileSync( join( path, `logo.svg` ), content )
            await later( 60 )
            expect( logos.published()[ key( `app` ) ] ).toBe( after )
        }
        writeFileSync( join( path, `logo.svg` ), SVG.replace( `M0 0`, `M1 1` ) )
        state.prompts.length = 1

        // Git fails: a reason to try again, not to forget it
        renameSync( join( path, `.git`, `index` ), join( path, `.git`, `kept` ) )
        writeFileSync( join( path, `.git`, `index` ), `broken` )
        expect( await later( 60 ) ).toBe( 1 )
        expect( logos.published()[ key( `app` ) ] ).toBe( after )
        renameSync( join( path, `.git`, `kept` ), join( path, `.git`, `index` ) )

        // Another branch, without it: nothing to ask, and it stays
        renameSync( join( path, `icon.png` ), join( dir, `icon.png` ) )
        renameSync( join( path, `logo.svg` ), join( dir, `logo.svg` ) )
        expect( await later( 60 ) ).toBe( 1 )
        expect( logos.published()[ key( `app` ) ] ).toBe( after )
        renameSync( join( dir, `logo.svg` ), join( path, `logo.svg` ) )
        expect( await later( 60 ) ).toBe( 1 )

        // Renamed: asked again. The old one stays until there is an answer
        renameSync( join( path, `logo.svg` ), join( path, `brand.svg` ) )
        execFileSync( `git`, [ `add`, `--all` ], { cwd: path } )
        expect( await later( 60 ) ).toBe( 2 )
        expect( logos.published()[ key( `app` ) ] ).toBe( after )
        expect( state.prompts[ 1 ].prompt ).toContain( `brand.svg` )
    } )

    it( `go when the file is gone and none of the others is it`, async () => {
        const path = repository( `app`, { 'logo.svg': SVG, 'chart.svg': SVG } )
        const answers = { claude: `logo.svg` }
        const { state, logos, later } = world( answers )
        await later()
        expect( Object.keys( logos.published() ) ).toEqual( [ key( `app` ) ] )
        rmSync( join( path, `logo.svg` ) )
        execFileSync( `git`, [ `add`, `--all` ], { cwd: path } )
        answers.claude = `none`
        expect( await later( 60 ) ).toBe( 2 )
        expect( logos.published() ).toEqual( {} )
        expect( state.changes ).toBe( 2 )
        expect( await later( 60 ) ).toBe( 2 )
    } )

    it( `remember that there is none, until there are other images to pick from`, async () => {
        const path = repository( `app`, { 'partner-logo.svg': SVG } )
        const { logos, later } = world( { claude: `none` } )
        expect( await later() ).toBe( 1 )
        expect( await later( 60 ) ).toBe( 1 )
        expect( logos.published() ).toEqual( {} )
        writeFileSync( join( path, `logo.svg` ), SVG )
        execFileSync( `git`, [ `add`, `--all` ], { cwd: path } )
        expect( await later( 60 ) ).toBe( 2 )
    } )

    it( `wait an hour after a failure, then try the repository's next thread; never another agent's login`, async () => {
        repository( `app`, { 'logo.svg': SVG } )
        const alone = world( { claude: new Error( `down` ), codex: `logo.svg` } )
        expect( await alone.later() ).toBe( 1 )
        expect( await alone.later( 59 ) ).toBe( 1 )
        expect( await alone.later( 1 ) ).toBe( 2 )
        expect( await alone.later( 60 ) ).toBe( 3 )
        expect( new Set( alone.state.prompts.map( ( { agent } ) => agent ) ) ).toEqual( new Set( [ `claude` ] ) )

        // A made-up file is a failure too
        const both = world( { claude: `made-up.svg`, codex: `logo.svg` }, [ thread( `app` ), thread( `app`, { babysit_id: `app-2`, agent: `codex` } ) ] )
        await both.later()
        expect( both.logos.published() ).toEqual( {} )
        await both.later( 60 )
        expect( both.state.prompts.map( ( { agent } ) => agent ) ).toEqual( [ `claude`, `codex` ] )
        expect( Object.keys( both.logos.published() ) ).toEqual( [ key( `app` ) ] )
    } )

    it( `never come from outside the repository`, async () => {
        writeFileSync( join( dir, `secret.svg` ), SVG )
        mkdirSync( join( dir, `outside` ) )
        writeFileSync( join( dir, `outside`, `logo.svg` ), SVG )
        const path = repository( `app`, { 'assets/logo.svg': SVG } )
        symlinkSync( join( dir, `secret.svg` ), join( path, `logo.svg` ) )
        execFileSync( `git`, [ `add`, `logo.svg` ], { cwd: path } )
        // Known to git as a folder, a link by now
        rmSync( join( path, `assets` ), { recursive: true } )
        symlinkSync( join( dir, `outside` ), join( path, `assets` ) )
        const { logos, later } = world( { claude: `assets/logo.svg` } )
        expect( await later() ).toBe( 0 )
        expect( logos.published() ).toEqual( {} )
    } )

    it( `need a thread that runs, has settled, is no sandbox and has no options of its own`, async () => {
        repository( `app`, { 'logo.svg': SVG } )
        for( const extra of [ { modifiers: [ `sandbox` ] }, { launch_spec: { args: [], unsupported: true } }, { tmux_session: `gone` }, { frozen_at: `2026-12-28T11:30:00Z` }, { container_id: null }, { started_at: `2026-12-28T11:59:50Z` } ] ) expect( await world( { claude: `logo.svg` }, [ thread( `app`, extra ) ] ).later() ).toBe( 0 )
    } )

    it( `can be turned off while the service runs; a config nobody can read counts as off`, async () => {
        repository( `app`, { 'logo.svg': SVG } )
        const { state, logos, later } = world( { claude: `logo.svg` } )
        state.on = false
        expect( await later() ).toBe( 0 )
        state.on = true
        await later()
        state.on = false
        expect( logos.published() ).toEqual( {} )

        const config_path = join( dir, `config.yaml` )
        for( const [ yaml, on ] of [ [ `web: { logos: false }`, false ], [ `web: {}`, true ], [ `web: { logos: `, false ] ] ) {
            writeFileSync( config_path, yaml )
            expect( logos_enabled( { config_path } ) ).toBe( on )
        }
    } )

    it( `reach the web in the fleet, one pass after they are found`, async () => {
        repository( `app`, { 'logo.svg': SVG } )
        const { logos, options } = world( { claude: `logo.svg` } )
        initialize_web_bridge( { directory: options.bridge_dir } )
        const published = {}
        const publisher = create_publisher( {
            bridge_dir: options.bridge_dir, threads_root: join( dir, `threads` ), asks_root: join( dir, `asks` ), artifacts_root: join( dir, `artifacts` ), files_root: join( dir, `files` ), prefs_path: join( dir, `prefs.json` ),
            archive_root: () => null, publish: ( name, body ) => published[ name ] = body, publish_thread_fn: () => {}, sessions: () => [ thread( `app` ) ], live_tmux: async () => live, logos,
        } )
        await publisher.publish_all()
        await logos.settled()
        await publisher.publish_all()
        expect( published.fleet.logos ).toEqual( { [ key( `app` ) ]: expect.stringMatching( /^[a-f0-9]{12}$/ ) } )
    } )

} )
