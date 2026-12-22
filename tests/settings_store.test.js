import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { SETTINGS, SETTINGS_BOOTSTRAP_PATH, SETTINGS_CONTAINER_PATH, apply_settings, published_settings, read_settings, settings_mounts, write_setting } from '../src/settings/store.js'
import { KIND_POLICY } from '../src/users/grants.js'
import { SETTING_NAMES, validate_host_request } from '../src/web_bridge/protocol.js'

const KEY = `ARTIFICIAL_ANALYSIS_API_KEY`

const directories = []
const store = () => {
    const directory = mkdtempSync( join( tmpdir(), `babysit-settings-` ) )
    directories.push( directory )
    return { path: join( directory, `nested`, `settings.json` ) }
}
afterEach( () => directories.splice( 0 ).forEach( directory => rmSync( directory, { recursive: true, force: true } ) ) )

describe( `settings store`, () => {

    it( `saves privately, clears, and ignores unknown or broken entries`, () => {
        const options = store()
        expect( read_settings( options ) ).toEqual( {} )
        write_setting( KEY, `abc`, options )
        expect( read_settings( options ) ).toEqual( { [ KEY ]: `abc` } )
        expect( statSync( options.path ).mode & 0o777 ).toBe( 0o600 )

        writeFileSync( options.path, JSON.stringify( { protocol: 1, values: { [ KEY ]: `ok`, OTHER: `x` } } ) )
        expect( read_settings( options ) ).toEqual( { [ KEY ]: `ok` } )
        write_setting( KEY, null, options )
        expect( read_settings( options ) ).toEqual( {} )

        // A newer Babysit's entries survive a save from this one
        writeFileSync( options.path, JSON.stringify( { protocol: 1, values: { [ KEY ]: `ok`, FUTURE_KEY: `keep` } } ) )
        write_setting( KEY, `new`, options )
        expect( JSON.parse( readFileSync( options.path, `utf8` ) ).values ).toEqual( { [ KEY ]: `new`, FUTURE_KEY: `keep` } )

        // Unreadable: reads as none, but a save refuses to overwrite it
        writeFileSync( options.path, `{ nope` )
        expect( read_settings( options ) ).toEqual( {} )
        expect( () => write_setting( KEY, `x`, options ) ).toThrow( `Unreadable Babysit settings file` )
    } )

    it( `refuses unknown names and values that could split an env line`, () => {
        const options = store()
        expect( () => write_setting( `PATH`, `x`, options ) ).toThrow( `Unknown setting` )
        for( const value of [ `a\nb`, ` padded`, `a\u0000b` ] ) expect( () => write_setting( KEY, value, options ) ).toThrow( `Invalid value` )
    } )

    it( `wins over the rc in an environment and gives the rc value back when cleared`, () => {
        const options = store()
        const env = { [ KEY ]: `from-rc` }
        write_setting( KEY, `from-web`, options )
        apply_settings( env, options )
        expect( env[ KEY ] ).toBe( `from-web` )
        // A second pass keeps the rc value as the one to restore
        apply_settings( env, options )
        write_setting( KEY, null, options )
        apply_settings( env, options )
        expect( env[ KEY ] ).toBe( `from-rc` )

        const bare = {}
        write_setting( KEY, `from-web`, options )
        apply_settings( bare, options )
        write_setting( KEY, null, options )
        apply_settings( bare, options )
        expect( Object.hasOwn( bare, KEY ) ).toBe( false )
    } )

    it( `publishes whether each is set, never the value`, () => {
        const options = store()
        expect( published_settings( { ...options, env: {} } ) ).toEqual( [ { name: KEY, label: SETTINGS[ KEY ].label, hint: SETTINGS[ KEY ].hint, set: false, on_host: false } ] )
        expect( published_settings( { ...options, env: { [ KEY ]: `rc` } } )[ 0 ] ).toMatchObject( { set: false, on_host: true } )

        // With a web value applied, the host's own is the one it replaced
        write_setting( KEY, `secret-value`, options )
        const without_own = {}
        apply_settings( without_own, options )
        const published = published_settings( { ...options, env: without_own } )
        expect( published[ 0 ] ).toMatchObject( { set: true, on_host: false } )
        expect( JSON.stringify( published ) ).not.toContain( `secret-value` )
        const with_own = { [ KEY ]: `rc` }
        apply_settings( with_own, options )
        expect( published_settings( { ...options, env: with_own } )[ 0 ] ).toMatchObject( { set: true, on_host: true } )
    } )

    it( `uploads a private bootstrap only when something is set, or passes on a nested session's own`, () => {
        const options = { ...store(), inherited_path: join( directories[ directories.length - 1 ], `absent.env` ) }
        expect( settings_mounts( options ) ).toEqual( [] )

        write_setting( KEY, `k'ey $HOME`, options )
        const [ mount ] = settings_mounts( options )
        directories.push( mount.cleanup )
        expect( mount ).toMatchObject( { type: `copy`, target: SETTINGS_BOOTSTRAP_PATH } )
        expect( readFileSync( mount.source, `utf8` ) ).toBe( `${ KEY }=k'ey $HOME\n` )
        expect( statSync( mount.source ).mode & 0o777 ).toBe( 0o600 )

        // Inside a session: no host store, but the container's own copy
        const inherited = { ...store(), inherited_path: mount.source }
        const [ nested ] = settings_mounts( inherited )
        directories.push( nested.cleanup )
        expect( readFileSync( nested.source, `utf8` ) ).toBe( `${ KEY }=k'ey $HOME\n` )
    } )

    it( `wins over the rc and its exclusions in the real entrypoint, read literally`, () => {
        const home = mkdtempSync( join( tmpdir(), `babysit-settings-entry-` ) )
        directories.push( home )

        // run_agent's own lines, from the rc source to the settings read, pointed at a temp home
        const entrypoint = readFileSync( new URL( `../src/docker/assets/entrypoint.sh`, import.meta.url ), `utf8` )
        const start = entrypoint.indexOf( `        if [ -f /home/node/.babysitrc ]; then` )
        const end = entrypoint.indexOf( `unset setting_line`, start )
        expect( start ).toBeGreaterThan( 0 )
        expect( end ).toBeGreaterThan( start )
        const block = `${ entrypoint.slice( start, entrypoint.indexOf( `fi`, end ) + 2 ) }\nprintf %s "\${${ KEY }-unset}"`.replaceAll( `/home/node`, home )

        writeFileSync( join( home, `.babysitrc` ), `${ KEY }=from-rc\n` )
        const run = env => spawnSync( `bash`, [ `-c`, block ], { encoding: `utf8`, env: { PATH: process.env.PATH, ...env } } ).stdout

        // Excluded and nothing set in the web: gone
        expect( run( { BABYSIT_RC_EXCLUDE: KEY } ) ).toBe( `unset` )
        // Set in the web: wins over the rc and its exclusion, never evaluated as shell
        writeFileSync( join( home, `.babysit-settings.env` ), `${ KEY }=$(echo web) 'x'\n` )
        expect( run( { BABYSIT_RC_EXCLUDE: KEY } ) ).toBe( `$(echo web) 'x'` )
        expect( run( {} ) ).toBe( `$(echo web) 'x'` )
    } )

    it( `applies at CLI boot over ~/.babysitrc, only in the first process of a tree`, () => {
        const home = mkdtempSync( join( tmpdir(), `babysit-settings-boot-` ) )
        directories.push( home )
        writeFileSync( join( home, `.babysitrc` ), `${ KEY }=from-rc\n` )
        write_setting( KEY, `from-web`, { path: join( home, `.babysit`, `settings.json` ) } )

        const boot = new URL( `../src/boot_babysitrc.js`, import.meta.url ).pathname
        const run = env => spawnSync( process.execPath, [ `-e`, `await import( ${ JSON.stringify( boot ) } ); process.stdout.write( process.env.${ KEY } || 'unset' )` ], {
            encoding: `utf8`, env: { PATH: process.env.PATH, HOME: home, BABYSIT_HOME: join( home, `.babysit` ), ...env },
        } ).stdout

        expect( run( {} ) ).toBe( `from-web` )
        // A child of a booted process keeps what it inherited
        expect( run( { BABYSIT_RC_LOADED: `1`, [ KEY ]: `inherited` } ) ).toBe( `inherited` )
    } )

} )

describe( `setting request`, () => {

    const request = fields => ( { protocol: 1, request_id: `00000000-0000-4000-8000-000000000001`, kind: `setting`, ...fields } )

    it( `knows the same names as the host, admin only`, () => {
        expect( SETTING_NAMES ).toEqual( Object.keys( SETTINGS ) )
        expect( KIND_POLICY.setting ).toBe( `admin` )
    } )

    it( `takes a known name and an optional single-line value`, () => {
        expect( validate_host_request( request( { name: KEY, value: `abc` } ) ).value ).toBe( `abc` )
        expect( validate_host_request( request( { name: KEY } ) ).name ).toBe( KEY )
        expect( () => validate_host_request( request( { name: `PATH`, value: `x` } ) ) ).toThrow( `Unknown setting` )
        for( const value of [ ``, `a\nb`, ` x`, 5, `x`.repeat( 4_097 ) ] ) expect( () => validate_host_request( request( { name: KEY, value } ) ) ).toThrow( `Invalid setting value` )
    } )

} )
