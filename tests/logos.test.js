import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, renameSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'

import { repo_key_for } from '../src/asks/store.js'
import { create_logos, find_images, logos_enabled, models_of, read_pick } from '../src/web_host/logos.js'
import { create_publisher } from '../src/web_host/publisher.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'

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

    it( `lists the images in git, only the likely names when there are any`, async () => {
        const path = repository( `app`, { 'README.md': `x`, 'docs/deep/logo.svg': SVG, 'photo.jpg': `x`, 'icon.png': `x`, 'node_modules/a/logo.svg': SVG } )
        writeFileSync( join( path, `untracked-logo.svg` ), SVG )
        expect( await find_images( path ) ).toEqual( [ `icon.png`, `docs/deep/logo.svg` ] )
        expect( await find_images( repository( `plain`, { 'a.svg': SVG, 'b.txt': `x` } ) ) ).toEqual( [ `a.svg` ] )
        mkdirSync( join( dir, `no-git` ) )
        expect( await find_images( join( dir, `no-git` ) ) ).toEqual( [] )
    } )

    it( `takes a path from the list or "none", and nothing else`, () => {
        const images = [ `web/icon.svg`, `logo.png` ]
        expect( read_pick( `\`web/icon.svg\`\n`, images ) ).toBe( `web/icon.svg` )
        expect( read_pick( `The square one:\nlogo.png`, images ) ).toBe( `logo.png` )
        expect( read_pick( `None.`, images ) ).toBe( null )
        for( const bad of [ ``, `../../etc/passwd`, `icon.svg`, `web/icon.svg or logo.png`, undefined ] ) expect( () => read_pick( bad, images ) ).toThrow()
    } )

} )

describe( `who is asked`, () => {

    const asked = async ( session, seams = {} ) => {
        const calls = []
        const models = models_of( session, { accounts: () => [], run_command: async ( command, args, options ) => calls.push( { command, args, options } ), ...seams } )
        for( const { ask } of models ) await ask( `which` )
        return { names: models.map( ( { name } ) => name ), calls }
    }

    it( `the thread's own agent first, then every other login`, async () => {
        for( const agent of [ `claude`, `codex`, `antigravity`, `opencode` ] ) {
            const { names } = await asked( { agent, container_id: `c1` } )
            expect( names[ 0 ] ).toBe( agent )
            expect( [ ...names ].sort() ).toEqual( [ `antigravity`, `claude`, `codex`, `opencode` ] )
        }
    } )

    it( `in the thread's container, OpenCode without tools and on the thread's own model`, async () => {
        const { calls: [ { args } ] } = await asked( { agent: `opencode`, container_id: `c1`, launch_spec: { args: [ `--model`, `openai/gpt-6-luna` ] } } )
        expect( args ).toContain( `c1` )
        expect( args.slice( -8 ) ).toEqual( [ `env`, `OPENCODE_PERMISSION={"*":"deny"}`, `opencode`, `run`, `--pure`, `--model`, `openai/gpt-6-luna`, `which` ] )
    } )

    it( `on the host for a host thread, never in Docker, with its own account`, async () => {
        const { calls } = await asked( { agent: `claude`, runtime: `host`, claude_account: `work` }, { env: { PATH: `/bin` }, accounts: () => [ { name: `work`, token: `t1` } ], resolve_bin: name => `/bin/${ name }` } )
        expect( calls.map( ( { command } ) => command ) ).toEqual( [ `/bin/claude`, `/bin/codex`, `/bin/agy`, `/usr/bin/env` ] )
        expect( calls.map( ( { options } ) => options.env.CLAUDE_CODE_OAUTH_TOKEN ) ).toEqual( [ `t1`, undefined, undefined, undefined ] )
        expect( calls[ 0 ].options.cwd ).not.toBe( process.cwd() )
    } )

} )

describe( `the logos`, () => {

    const START = Date.parse( `2026-12-28T12:00:00Z` )
    const thread = ( name, extra = {} ) => ( { babysit_id: name, thread_id: name, tmux_session: name, container_id: name, agent: `claude`, pwd: join( dir, name ), started_at: `2026-12-28T11:00:00Z`, ...extra } )
    const live = new Set( [ `app`, `site`, `cast` ] )
    const key = name => repo_key_for( join( dir, name ) )

    // `answers`: per login, what it says (an Error: it fails). `later( minutes )` moves the clock and looks again
    const world = ( answers, records = [ thread( `app` ) ] ) => {
        const state = { now: START, on: true, prompts: [], changes: 0 }
        const options = {
            path: join( dir, `logos.json` ), bridge_dir: join( dir, `bridge` ), now: () => state.now, enabled: () => state.on, on_change: () => state.changes += 1,
            models: () => Object.entries( answers ).map( ( [ name, answer ] ) => ( { name, ask: async prompt => {
                state.prompts.push( { name, prompt } )
                if( answer instanceof Error ) throw answer
                return answer
            } } ) ),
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

        rmSync( join( dir, `bridge` ), { recursive: true } )
        expect( create_logos( options ).published() ).toEqual( published )
        expect( shown( published[ key( `app` ) ] ) ).toBe( SVG )
    } )

    it( `follow the file by themselves; asked again only when the images change, "none" included`, async () => {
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

        // Renamed: the images changed, so it is asked again; the old logo stays until there is an answer
        renameSync( join( path, `logo.svg` ), join( path, `brand.svg` ) )
        execFileSync( `git`, [ `add`, `--all` ], { cwd: path } )
        state.prompts.length = 0
        expect( await later( 60 ) ).toBe( 1 )
        expect( logos.published()[ key( `app` ) ] ).toBe( after )
    } )

    it( `remember that there is none`, async () => {
        repository( `app`, { 'partner-logo.svg': SVG } )
        const { logos, later } = world( { claude: `none` } )
        expect( await later() ).toBe( 1 )
        expect( await later( 60 ) ).toBe( 1 )
        expect( logos.published() ).toEqual( {} )
    } )

    it( `come from the next login when one fails or makes up a file; after all failed it waits longer each time`, async () => {
        repository( `app`, { 'logo.svg': SVG } )
        const second = world( { codex: new Error( `not logged in` ), claude: `made-up.svg`, antigravity: `logo.svg`, opencode: `logo.svg` } )
        await second.later()
        expect( second.state.prompts.map( ( { name } ) => name ) ).toEqual( [ `codex`, `claude`, `antigravity` ] )
        expect( Object.keys( second.logos.published() ) ).toEqual( [ key( `app` ) ] )

        rmSync( second.options.path )
        const { later } = world( { claude: new Error( `down` ) } )
        expect( await later() ).toBe( 1 )
        expect( await later( 9 ) ).toBe( 1 )
        expect( await later( 1 ) ).toBe( 2 )
        expect( await later( 19 ) ).toBe( 2 )
        expect( await later( 1 ) ).toBe( 3 )
    } )

    it( `never come from outside the repository, or from a file too large to show`, async () => {
        writeFileSync( join( dir, `secret.svg` ), SVG )
        mkdirSync( join( dir, `outside` ) )
        writeFileSync( join( dir, `outside`, `logo.svg` ), SVG )
        const path = repository( `app`, { 'huge-logo.svg': `x`.repeat( 600_000 ), 'assets/logo.svg': SVG } )
        symlinkSync( join( dir, `secret.svg` ), join( path, `logo.svg` ) )
        // Known to git as a folder, a link by now
        rmSync( join( path, `assets` ), { recursive: true } )
        symlinkSync( join( dir, `outside` ), join( path, `assets` ) )
        execFileSync( `git`, [ `add`, `logo.svg` ], { cwd: path } )
        const { logos, later } = world( { claude: `logo.svg` } )
        expect( await later() ).toBe( 0 )
        expect( logos.published() ).toEqual( {} )
    } )

    it( `need a thread that runs, has settled and is no sandbox`, async () => {
        repository( `app`, { 'logo.svg': SVG } )
        for( const extra of [ { modifiers: [ `sandbox` ] }, { tmux_session: `gone` }, { frozen_at: `2026-12-28T11:30:00Z` }, { container_id: null }, { started_at: `2026-12-28T11:59:50Z` } ] ) expect( await world( { claude: `logo.svg` }, [ thread( `app`, extra ) ] ).later() ).toBe( 0 )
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
