import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'

import { repo_key_for } from '../src/asks/store.js'
import { picture_files, read_drawing } from '../src/web_host/picture_svg.js'
import { create_publisher } from '../src/web_host/publisher.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'
import { artists_of, create_pictures, pictures_enabled, PICTURE_COLORS, repo_notes } from '../src/web_host/pictures.js'

const drawing = ( inside = ``, root = `viewBox="0 0 400 400"` ) => `<svg xmlns="http://www.w3.org/2000/svg" ${ root }><title>A robot</title><style>.a{animation:up 4s infinite}@keyframes up{50%{transform:translateY(20px)}}</style><rect class="a" width="400" height="400" fill="#28a"/>${ inside }</svg>`

let dir
beforeEach( () => dir = mkdtempSync( join( tmpdir(), `babysit-pictures-` ) ) )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

describe( `a drawing in a model's answer`, () => {

    it( `is found between words and code fences, in our own frame`, () => {
        const { svg, subject } = read_drawing( `Here you go:\n\`\`\`svg\n${ drawing( `<!-- eyes --><use xlink:href="#eye"/>`, `width="400" height="400" fill="none" viewBox="0 0 400 400"` ) }\n\`\`\`` )
        expect( subject ).toBe( `A robot` )
        expect( svg ).toStartWith( `<svg xmlns="http://www.w3.org/2000/svg" viewBox="0 0 400 400" fill="none">` )
        expect( svg ).not.toContain( `eyes` )
        expect( svg ).toContain( `<use href="#eye"/>` )
    } )

    it( `is refused when it runs, loads or leads anywhere`, () => {
        for( const bad of [
            `<script>alert(1)</script>`, `<foreignObject><p>x</p></foreignObject>`, `<image href="https://x.test/a.png"/>`, `<a href="#x"><g/></a>`,
            `<g onload="alert(1)"/>`, `<use href="https://x.test/a.svg#b"/>`, `<use xlink:href="data:image/svg+xml,x"/>`, `<rect fill="url(https://x.test/a)"/>`,
            `<rect style="fill:url('//x.test')"/>`, `<style>@import "https://x.test"</style>`, `<style>.b{fill:u\\72l(x)}</style>`, `<g>&xxe;</g>`, `<![CDATA[x]]>`, `<g id="b"><use href="#a"/><use href="#a"/></g>`,
            `<mask id="b"><g mask="url(#a)"/></mask>`, `<clipPath id="b"><rect style="clip-path:url(#a)"/></clipPath>`, `<style>.b{mask:url(#a)}</style>`,
            `<style>.b{-webkit-mask-image:url(#a)}</style>`, `<mask id="b" mask="url(#a)"><g/></mask>`, `<use href="#a"/>`.repeat( 61 ), `<animate attributeName="x"/>`,
        ] ) expect( () => read_drawing( drawing( bad ) ), bad ).toThrow()
        expect( () => read_drawing( drawing( `<mask id="a" style="mask-type:alpha"><rect fill="url(#sky)"/></mask><g mask="url(#a)"/><rect fill="url(#sky)"/><rect style="fill:url('#sky')"/>` ) ) ).not.toThrow()
    } )

    it( `is refused when a browser could not show it, or it stands still`, () => {
        for( const bad of [ ``, `I can't draw.`, drawing( `<g>` ), drawing( `</g>` ), drawing( `<g a="1" a="2"/>` ), drawing( `<g a=1/>` ), drawing( `<g></g/>` ), drawing( `<style>.a{animation:up 1s !im!importantportant}</style>` ), `x`.repeat( 100_001 ) + drawing(), drawing( `<g sketch:name="a"/>` ), drawing( `<use href="#a" xlink:href="#a"/>` ), drawing( ``, `viewBox="0 0 24 24"` ), drawing().replace( /<style>.*<\/style>/, `` ), drawing( `<path d="${ `M0 0`.repeat( 9_000 ) }"/>` ) ] ) expect( () => read_drawing( bad ) ).toThrow()
    } )

    it( `has a copy that stands still`, () => {
        // Whatever the model insists on, standing still wins
        const { moving, still } = picture_files( read_drawing( drawing( `<style>.a{animation:up 1s infinite !/* */important}</style>` ) ).svg )
        expect( still.match( /important/g ) ).toHaveLength( 1 )
        expect( still ).toContain( `<style>*{animation:none!important}</style>` )
        expect( moving ).toContain( `prefers-reduced-motion` )
    } )

} )

describe( `what a repository says about itself`, () => {

    it( `is its description, README and file names, never what a link leads to`, () => {
        writeFileSync( join( dir, `package.json` ), `{"description":"Casts video"}` )
        writeFileSync( join( dir, `readme.md` ), `# Cast\n${ `long `.repeat( 3_000 ) }` )
        const notes = repo_notes( dir )
        expect( notes ).toStartWith( `Casts video\n\n# Cast` )
        expect( notes ).toContain( `Files: package.json, readme.md` )
        expect( notes.length ).toBeLessThan( 5_200 )

        const linked = join( dir, `linked` )
        mkdirSync( linked )
        writeFileSync( join( dir, `secret` ), `token` )
        symlinkSync( join( dir, `secret` ), join( linked, `README.md` ) )
        expect( repo_notes( linked ) ).toBe( `Files: README.md` )
        expect( repo_notes( join( dir, `gone` ) ) ).toBe( `` )
    } )

} )

describe( `who draws`, () => {

    const asked = async ( session, seams = {} ) => {
        const calls = []
        const artists = artists_of( session, { accounts: () => [], run_command: async ( command, args, options ) => calls.push( { command, args, options } ), ...seams } )
        for( const { ask } of artists ) await ask( `draw` )
        return { names: artists.map( ( { name } ) => name ), calls }
    }

    it( `the thread's own agent first, then every other login; none is needed in particular`, async () => {
        for( const agent of [ `claude`, `codex`, `antigravity`, `opencode` ] ) {
            const { names } = await asked( { agent, container_id: `c1` } )
            expect( names[ 0 ] ).toBe( agent )
            expect( [ ...names ].sort() ).toEqual( [ `antigravity`, `claude`, `codex`, `opencode` ] )
        }
    } )

    it( `in the thread's container, OpenCode without tools and on the thread's own model`, async () => {
        const { calls } = await asked( { agent: `opencode`, container_id: `c1`, launch_spec: { args: [ `--model`, `openai/gpt-6-luna` ] } } )
        const [ { args } ] = calls
        expect( args ).toContain( `c1` )
        expect( args.slice( -8 ) ).toEqual( [ `env`, `OPENCODE_PERMISSION={"*":"deny"}`, `opencode`, `run`, `--pure`, `--model`, `openai/gpt-6-luna`, `draw` ] )
    } )

    it( `on the host for a host thread, never in Docker, with its own account`, async () => {
        const { calls } = await asked( { agent: `claude`, runtime: `host`, claude_account: `work` }, { env: { PATH: `/bin` }, accounts: () => [ { name: `work`, token: `t1` } ], resolve_bin: name => `/bin/${ name }` } )
        expect( calls.map( ( { command } ) => command ) ).toEqual( [ `/bin/claude`, `/bin/codex`, `/bin/agy`, `/usr/bin/env` ] )
        expect( calls.map( ( { options } ) => options.env.CLAUDE_CODE_OAUTH_TOKEN ) ).toEqual( [ `t1`, undefined, undefined, undefined ] )
        expect( calls[ 0 ].options.cwd ).not.toBe( process.cwd() )
    } )

} )

describe( `the pictures`, () => {

    const NOW = Date.parse( `2026-12-26T12:00:00Z` )
    const thread = ( name, extra = {} ) => ( { babysit_id: name, thread_id: name, tmux_session: name, container_id: name, agent: `claude`, pwd: join( dir, name ), started_at: `2026-12-26T11:00:00Z`, ...extra } )
    const live = new Set( [ `app`, `site`, `cast` ] )
    const key = name => repo_key_for( join( dir, name ) )

    let on = true
    // `answers`: per artist, what it says (an Error: its login fails)
    const world = ( answers, { now = () => NOW } = {} ) => {
        const prompts = []
        const options = { path: join( dir, `pictures.json` ), bridge_dir: join( dir, `bridge` ), now, enabled: () => on, artists: () => Object.entries( answers ).map( ( [ name, answer ] ) => ( { name, ask: async prompt => {
            prompts.push( { name, prompt } )
            const said = typeof answer === `function` ? answer() : answer
            if( said instanceof Error ) throw said
            return said
        } } ) ) }
        return { prompts, options, pictures: create_pictures( options ) }
    }
    const files = () => readdirSync( join( dir, `bridge`, `state`, `pictures` ) ).sort()

    it( `are drawn once per repository, one at a time, each in a color of its own`, async () => {
        const { pictures, prompts, options } = world( { claude: drawing() } )
        const records = [ thread( `app` ), thread( `app`, { babysit_id: `app-2` } ), thread( `site` ), thread( `cast` ) ]

        expect( pictures.published() ).toEqual( {} )
        for( let pass = 0; pass < 5; pass++ ) {
            pictures.draw_missing( records, live )
            pictures.draw_missing( records, live )
            await pictures.settled()
        }

        expect( prompts ).toHaveLength( 3 )
        const published = pictures.published()
        const hues = [ `app`, `site`, `cast` ].map( name => published[ key( name ) ].hue )
        expect( new Set( hues ).size ).toBe( 3 )
        prompts.forEach( ( { prompt }, index ) => expect( prompt ).toContain( `mid-tone ${ PICTURE_COLORS.get( hues[ index ] ) }` ) )

        // The next start of the service still has them, and puts their files back
        rmSync( join( dir, `bridge` ), { recursive: true } )
        expect( create_pictures( options ).published() ).toEqual( published )
        const { id } = published[ key( `app` ) ]
        expect( files() ).toEqual( [ `${ id }-still.svg`, `${ id }.svg` ].sort() )
        expect( readFileSync( join( dir, `bridge`, `state`, `pictures`, `${ id }-still.svg` ), `utf8` ) ).toContain( `animation:none` )
    } )

    it( `come from the next login when one is missing, or answers without a drawing`, async () => {
        const { pictures, prompts } = world( { codex: new Error( `not logged in` ), claude: `I can't draw`, antigravity: drawing(), opencode: drawing() } )
        pictures.draw_missing( [ thread( `app` ) ], live )
        await pictures.settled()
        expect( prompts.map( ( { name } ) => name ) ).toEqual( [ `codex`, `claude`, `antigravity` ] )
        expect( Object.keys( pictures.published() ) ).toEqual( [ key( `app` ) ] )
    } )

    it( `wait longer after every time no login could draw`, async () => {
        let now = NOW
        const { pictures, prompts } = world( { claude: new Error( `down` ) }, { now: () => now } )
        const tries_after = async minutes => {
            now += minutes * 60_000
            pictures.draw_missing( [ thread( `app` ) ], live )
            await pictures.settled()
            return prompts.length
        }
        expect( await tries_after( 0 ) ).toBe( 1 )
        expect( await tries_after( 9 ) ).toBe( 1 )
        expect( await tries_after( 1 ) ).toBe( 2 )
        expect( await tries_after( 19 ) ).toBe( 2 )
        expect( await tries_after( 1 ) ).toBe( 3 )
    } )

    it( `need a thread that runs and has settled`, () => {
        const { pictures, prompts } = world( { claude: drawing() } )
        const idle = [ thread( `closed` ), thread( `app`, { frozen_at: `2026-12-26T11:30:00Z` } ), thread( `site`, { started_at: `2026-12-26T11:59:50Z` } ), thread( `cast`, { container_id: null } ), thread( `app`, { modifiers: [ `sandbox` ] } ) ]
        pictures.draw_missing( idle, live )
        expect( pictures.settled() ).toBe( null )
        expect( prompts ).toHaveLength( 0 )
    } )

    it( `are drawn again when asked: another subject in the same color, the old one kept until then`, async () => {
        let answer = drawing()
        const { pictures, prompts } = world( { claude: () => answer } )
        const records = [ thread( `app` ), thread( `closed` ) ]
        pictures.draw_missing( records, live )
        await pictures.settled()
        const { [ key( `app` ) ]: first } = pictures.published()

        answer = new Error( `limit reached` )
        await expect( pictures.redraw( key( `app` ), records, live ) ).rejects.toThrow( `No login` )
        expect( pictures.published()[ key( `app` ) ] ).toEqual( first )

        answer = drawing( `<circle r="9"/>` )
        await pictures.redraw( key( `app` ), records, live )
        const { [ key( `app` ) ]: second } = pictures.published()
        expect( second.id ).not.toBe( first.id )
        expect( second.hue ).toBe( first.hue )
        expect( prompts.at( -1 ).prompt ).toContain( `The last picture showed "A robot"` )
        expect( files() ).toEqual( [ `${ second.id }-still.svg`, `${ second.id }.svg` ].sort() )

        // Three taps are one drawing
        const asked = prompts.length
        const taps = await Promise.allSettled( [ 1, 2, 3 ].map( () => pictures.redraw( key( `app` ), records, live ) ) )
        expect( taps.map( ( { status } ) => status ) ).toEqual( [ `fulfilled`, `rejected`, `rejected` ] )
        expect( prompts.length - asked ).toBe( 1 )

        // Nor two when it is being drawn already, unasked
        const site = [ thread( `site` ) ]
        pictures.draw_missing( site, live )
        await expect( pictures.redraw( key( `site` ), site, live ) ).rejects.toThrow( `Already drawing` )
        await pictures.settled()

        // What a sandbox thread keeps to itself stays there, also with another thread's login
        await expect( pictures.redraw( key( `cast` ), [ thread( `cast`, { modifiers: [ `sandbox` ] } ), ...records ], live ) ).rejects.toThrow( `only has sandbox threads, or none` )

        // Never on a colleague's login
        await expect( pictures.redraw( key( `app` ), [ thread( `app`, { owner: `u_aaaaaaaaaaaa` } ) ], live ) ).rejects.toThrow( `start or resume one` )

        // A repository whose threads are closed borrows a running one's login
        await pictures.redraw( key( `closed` ), records, live )
        expect( Object.keys( pictures.published() ) ).toHaveLength( 3 )
        await expect( pictures.redraw( key( `app` ), records, new Set() ) ).rejects.toThrow( `start or resume one` )
        await expect( pictures.redraw( `nope`, records, live ) ).rejects.toThrow( `only has sandbox threads, or none` )
    } )

    it( `can be turned off, and on again, while the service runs`, async () => {
        const { pictures, prompts } = world( { claude: drawing() } )
        const records = [ thread( `app` ), thread( `site` ) ]
        pictures.draw_missing( records, live )
        await pictures.settled()

        on = false
        pictures.draw_missing( records, live )
        expect( pictures.settled() ).toBe( null )
        expect( pictures.published() ).toEqual( {} )
        await expect( pictures.redraw( key( `app` ), records, live ) ).rejects.toThrow( `turned off` )
        on = true
        expect( Object.keys( pictures.published() ) ).toEqual( [ key( `app` ) ] )
        expect( prompts ).toHaveLength( 1 )

        const config_path = join( mkdtempSync( join( tmpdir(), `pictures-config-` ) ), `rc.yaml` )
        expect( pictures_enabled( { config_path } ) ).toBe( true )
        writeFileSync( config_path, `web:\n  pictures: false\n` )
        expect( pictures_enabled( { config_path } ) ).toBe( false )

        // A typo elsewhere in the file does not turn them back on
        writeFileSync( config_path, `web:\n  pictures: false\nfoo: [ 1\n` )
        expect( pictures_enabled( { config_path } ) ).toBe( false )
        rmSync( dirname( config_path ), { recursive: true } )
    } )

    it( `reach the web in the fleet, one pass after they are drawn`, async () => {
        const { pictures, options } = world( { claude: drawing() } )
        initialize_web_bridge( { directory: options.bridge_dir } )
        const published = {}
        const publisher = create_publisher( {
            bridge_dir: options.bridge_dir, threads_root: join( dir, `threads` ), asks_root: join( dir, `asks` ), artifacts_root: join( dir, `artifacts` ), files_root: join( dir, `files` ), prefs_path: join( dir, `prefs.json` ),
            archive_root: () => null, publish: ( name, body ) => published[ name ] = body, publish_thread_fn: () => {}, sessions: () => [ thread( `app` ) ], live_tmux: async () => live, pictures,
        } )
        await publisher.publish_all()
        await pictures.settled()
        await publisher.publish_all()
        expect( published.fleet.pictures[ key( `app` ) ] ).toEqual( { id: expect.stringMatching( /^[a-f0-9]{12}$/ ), hue: 195 } )
        expect( published.fleet.host_features ).toContain( `pictures` )
    } )

} )
