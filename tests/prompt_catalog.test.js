import { afterEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { DEFAULT_PROMPTS } from '../src/babysit/prompts.js'
import { load_config } from '../src/babysit/yaml.js'
import { build_system_prompt, has_own_start, ensure_clone_safety_prompt } from '../src/modes/prompt.js'
import { change_prompt, published_prompts } from '../src/settings/prompt_catalog.js'
import { fill_prompt, prompt_text, read_prompt_overrides, write_prompt_overrides } from '../src/settings/prompt_store.js'
import { DOCKER_PROMPT_MARKER, HOST_PROMPT_MARKER } from '../src/system_prompt/index.js'
import { build_title_prompt } from '../src/threads/title.js'
import { KIND_POLICY } from '../src/users/grants.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'
import { create_publisher } from '../src/web_host/publisher.js'
import { MAX_PROMPT_OVERRIDE_BYTES, PROMPT_KEYS, valid_prompt_override, validate_host_request } from '../src/web_bridge/protocol.js'

const directories = []
const make_directory = () => {
    const directory = mkdtempSync( join( tmpdir(), `babysit-prompt-catalog-` ) )
    directories.push( directory )
    return directory
}
const store = () => ( { path: join( make_directory(), `nested`, `prompts.json` ) } )
afterEach( () => directories.splice( 0 ).forEach( directory => rmSync( directory, { recursive: true, force: true } ) ) )

const NO_YAML = { yaml_path: `/nonexistent/babysitrc.yaml` }
const texts_by_key = () => Object.fromEntries( published_prompts( { path: `/nonexistent/prompts.json`, ...NO_YAML } ).prompts.map( ( { key, text } ) => [ key, text ] ) )

// Every combination of switches that changes the prompt
const PATHS = { workspace: `/home/me/app`, original: `/home/me/original`, scratch: `/tmp/scratch`, workspace_kind: `workspace`, repos: [ `api`, `web` ] }
const MODES = [
    {}, { yolo: true }, { sandbox: true }, { mudbox: true }, { clone: true }, { clone: true, colleague: true }, { clone: true, colleague: true, colleague_github: true },
    { docker: true, adb: true, ios: true, mac: true, windows: true, read_transcripts: true, ignore_host_agents_md: true, yolo: true },
    ...[ {}, { yolo: true }, { clone: true }, { mudbox: true }, { sandbox: true } ].map( mode => ( { ...mode, host: true } ) ),
]

describe( `prompt catalogue`, () => {

    it( `explains every prompt, and each default could be saved as it is`, () => {
        const { prompts, own_start, saved_defaults } = published_prompts( { path: `/nonexistent/prompts.json`, ...NO_YAML } )
        expect( prompts.filter( prompt => !prompt.locked ).map( ( { key } ) => key ) ).toEqual( PROMPT_KEYS )
        for( const { label, hint, group, text, custom } of prompts ) {
            for( const field of [ label, hint, group ] ) expect( field.trim() ).not.toBe( `` )
            expect( valid_prompt_override( text ) ).toBe( true )
            expect( custom ).toBe( null )
        }
        expect( own_start ).toBe( false )
        expect( saved_defaults.map( ( { name } ) => name ) ).toEqual( [ `remindme`, `safeclose` ] )
        // A changed text here could close a thread that still has work
        expect( prompts.filter( prompt => prompt.locked ).map( ( { key } ) => key ) ).toEqual( [ `close_check` ] )
    } )

    it( `sends exactly the bundled prompt when every default is saved as an override`, () => {
        const texts = texts_by_key()
        for( const mode of MODES ) {
            expect( build_system_prompt( mode, { ...PATHS, texts } ) ).toBe( build_system_prompt( mode, PATHS ) )
            expect( ensure_clone_safety_prompt( `Mine.`, mode, { ...PATHS, texts } ) ).toBe( ensure_clone_safety_prompt( `Mine.`, mode, PATHS ) )
        }
    } )

    it( `uses the admin's texts, fills in the paths and keeps the marker readers know it by`, () => {
        const docker = build_system_prompt( { clone: true, yolo: true }, { ...PATHS, texts: { start: `Hello.`, yolo: `Go.` } } )
        expect( docker.startsWith( `${ DOCKER_PROMPT_MARKER } Hello.\n\n` ) ).toBe( true )
        expect( docker.endsWith( `\n\nGo.` ) ).toBe( true )
        expect( docker ).toContain( `Clone: /workspace is a copy` )

        // A container's own paths, never the host folder behind them
        expect( build_system_prompt( {}, { ...PATHS, workspace_kind: `repo`, texts: { start: `In {workspace}, from {original}.` } } ) ).toBe( `${ DOCKER_PROMPT_MARKER } In /workspace, from /original.` )

        const texts = { start_host: `Work in {workspace}. {protection}`, host_open: `Careful.`, host_guarded: `Fenced to {scratch}.`, clone_host: `Copy of {original}.` }
        expect( build_system_prompt( { host: true, clone: true }, { ...PATHS, workspace_kind: `repo`, texts } ) ).toBe( `${ HOST_PROMPT_MARKER } Work in /home/me/app. Careful.\n\nCopy of /home/me/original.` )
        expect( build_system_prompt( { host: true, sandbox: true }, { ...PATHS, texts } ) ).toStartWith( `${ HOST_PROMPT_MARKER } Work in /tmp/scratch. Fenced to /tmp/scratch.` )
        // Left out of an own opening prompt, the protection text still goes along, once
        for( const mode of [ { host: true }, { host: true, sandbox: true } ] ) {
            const own = build_system_prompt( mode, { ...PATHS, workspace_kind: `repo`, texts: { start_host: `Hi.`, host_open: `Careful.`, host_guarded: `Careful.` } } )
            expect( own ).toStartWith( `${ HOST_PROMPT_MARKER } Hi.\n\nCareful.` )
            expect( own.split( `Careful.` ).length ).toBe( 2 )
        }
        // Safety texts ride along on a custom launch prompt in the admin's words, once
        expect( ensure_clone_safety_prompt( `Mine.`, { clone: true }, { texts: { clone: `Leave it.` } } ) ).toBe( `Mine.\n\nLeave it.` )
        expect( ensure_clone_safety_prompt( `Leave it.`, { clone: true }, { texts: { clone: `Leave it.` } } ) ).toBe( `Leave it.` )
    } )

    it( `fills placeholders once and leaves quoted code alone`, () => {
        expect( fill_prompt( `{workspace} {repos} { channel: 'x' } {other}`, { workspace: `{repos}`, repos: `a` } ) ).toBe( `{repos} a { channel: 'x' } {other}` )
    } )

    it( `shows what ~/.babysitrc.yaml says as the text to go back to`, () => {
        const yaml_path = join( make_directory(), `rc.yaml` )
        writeFileSync( yaml_path, `prompts:\n    loop: From the file\nconfig:\n    initial_prompt: Mine\n` )
        const found = published_prompts( { path: `/nonexistent/prompts.json`, yaml_path } )
        expect( found.prompts.find( ( { key } ) => key === `loop` ) ).toMatchObject( { text: `From the file`, bundled: DEFAULT_PROMPTS.loop, from_yaml: true, custom: null } )
        expect( found.own_start ).toBe( true )
        // A typo in it never takes the page down
        writeFileSync( yaml_path, `prompts: [ : nope` )
        expect( published_prompts( { path: `/nonexistent/prompts.json`, yaml_path } ).own_start ).toBe( false )
    } )

} )

describe( `prompt overrides`, () => {

    it( `reaches the web server's folder through the real publisher`, async () => {
        const root = make_directory()
        const bridge_dir = join( root, `bridge` )
        initialize_web_bridge( { directory: bridge_dir } )
        const options = { path: join( root, `prompts.json` ), ...NO_YAML }
        const publisher = create_publisher( {
            bridge_dir, prompts: () => published_prompts( options ), sessions: () => [], archive_root: () => null, prefs_path: join( root, `prefs.json` ),
            threads_root: join( root, `threads` ), asks_root: join( root, `asks` ), artifacts_root: join( root, `artifacts` ), files_root: join( root, `files` ),
        } )
        change_prompt( `loop`, `Go on`, options )
        expect( await publisher.publish_all() ).toContain( `prompts` )
        const document = JSON.parse( readFileSync( join( bridge_dir, `state`, `host`, `prompts.json` ), `utf8` ) )
        expect( document.prompts.find( ( { key } ) => key === `loop` ).custom ).toBe( `Go on` )
    } )

    it( `saves privately, resets one or all, keeps a newer Babysit's entries and refuses to overwrite a broken file`, () => {
        const options = store()
        expect( prompt_text( `loop`, `Keep going`, options ) ).toBe( `Keep going` )
        expect( change_prompt( `loop`, `Go on`, options ) ).toBe( `Saved Loop` )
        expect( prompt_text( `loop`, `Keep going`, options ) ).toBe( `Go on` )
        expect( statSync( options.path ).mode & 0o777 ).toBe( 0o600 )
        expect( published_prompts( { ...options, ...NO_YAML } ).prompts.find( ( { key } ) => key === `loop` ) ).toMatchObject( { text: DEFAULT_PROMPTS.loop, custom: `Go on` } )

        write_prompt_overrides( { yolo: `Go.`, title: `Short.` }, options )
        expect( change_prompt( `yolo`, undefined, options ) ).toBe( `YOLO is back to its default` )
        expect( read_prompt_overrides( options ) ).toEqual( { loop: `Go on`, title: `Short.` } )

        const { values } = JSON.parse( readFileSync( options.path, `utf8` ) )
        writeFileSync( options.path, JSON.stringify( { protocol: 1, values: { ...values, future: `keep` } } ) )
        change_prompt( `all`, undefined, options )
        expect( JSON.parse( readFileSync( options.path, `utf8` ) ).values ).toEqual( { future: `keep` } )
        expect( read_prompt_overrides( options ) ).toEqual( {} )

        writeFileSync( options.path, `{ nope` )
        expect( read_prompt_overrides( options ) ).toEqual( {} )
        expect( published_prompts( { ...options, ...NO_YAML } ).problem ).toContain( `Unreadable prompts file` )
        expect( () => change_prompt( `loop`, `x`, options ) ).toThrow( `Unreadable prompts file` )
        expect( () => write_prompt_overrides( { nope: `x` }, store() ) ).toThrow( `Unknown prompt` )
    } )

    it( `layers nudges: default < ~/.babysitrc.yaml < Babysit Web < the workspace`, () => {
        const directory = make_directory()
        const global_path = join( directory, `rc.yaml` )
        writeFileSync( global_path, `prompts:\n    loop: global\n    recovery: global\n    watchdog: global\n` )
        writeFileSync( join( directory, `babysit.yaml` ), `prompts:\n    loop: workspace\n` )
        const { config } = load_config( directory, { global_path, web_prompts: { loop: `web`, recovery: `web`, yolo: `not a nudge` } } )
        expect( config.prompts ).toEqual( { ...DEFAULT_PROMPTS, watchdog: `global`, recovery: `web`, loop: `workspace` } )

        // The opening prompt too: an own one in the web beats the global file, not the workspace
        const start = options => load_config( directory, { global_path, default_initial_prompt: `built`, ...options } ).config.initial_prompt
        writeFileSync( global_path, `config:\n    initial_prompt: global\n` )
        expect( [ start( {} ), start( { web_start: true } ) ] ).toEqual( [ `global`, `built` ] )
        writeFileSync( join( directory, `babysit.yaml` ), `config:\n    initial_prompt: workspace\n` )
        expect( start( { web_start: true } ) ).toBe( `workspace` )
        expect( [ has_own_start( {}, { start: `x` } ), has_own_start( { host: true }, { start: `x` } ) ] ).toEqual( [ true, false ] )
    } )

    it( `background helpers keep their data and answer format around the admin's text`, () => {
        const prompt = build_title_prompt( `Fix the login`, `One word.` )
        expect( prompt ).toContain( `<message>\nFix the login\n</message>` )
        expect( prompt ).toEndWith( `Reply with only the title: One word.` )
    } )

    it( `the request: admin only, known prompts, clean text that fits`, () => {
        const request = fields => validate_host_request( { protocol: 1, request_id: `00000000-0000-4000-8000-000000000001`, kind: `prompt`, ...fields } )
        expect( KIND_POLICY.prompt ).toBe( `admin` )
        for( const fine of [ { key: `loop`, value: `Go\non` }, { key: `loop` }, { key: `all` } ] ) expect( () => request( fine ) ).not.toThrow()
        for( const bad of [ {}, { key: `close_check`, value: `x` }, { key: `all`, value: `x` }, { key: `loop`, value: `` }, { key: `loop`, value: ` x` }, { key: `loop`, value: `a\u0007` }, { key: `loop`, value: `x`.repeat( MAX_PROMPT_OVERRIDE_BYTES + 1 ) } ] ) expect( () => request( bad ) ).toThrow()
        expect( existsSync( `/nonexistent/prompts.json` ) ).toBe( false )
    } )

} )
