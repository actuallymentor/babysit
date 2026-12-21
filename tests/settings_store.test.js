import { afterEach, describe, expect, it } from 'bun:test'
import { spawnSync } from 'child_process'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { SETTINGS, SETTINGS_CONTAINER_PATH, apply_settings, published_settings, read_settings, settings_mounts, write_setting } from '../src/settings/store.js'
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

        writeFileSync( options.path, `{ nope` )
        expect( read_settings( options ) ).toEqual( {} )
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
        expect( published_settings( { ...options, env: {} } ) ).toEqual( [ { name: KEY, label: SETTINGS[ KEY ].label, hint: SETTINGS[ KEY ].hint, set: false, in_rc: false } ] )
        expect( published_settings( { ...options, env: { [ KEY ]: `rc` } } )[ 0 ] ).toMatchObject( { set: false, in_rc: true } )
        write_setting( KEY, `secret-value`, options )
        const published = published_settings( { ...options, env: { [ KEY ]: `secret-value` } } )
        expect( published[ 0 ] ).toMatchObject( { set: true, in_rc: false } )
        expect( JSON.stringify( published ) ).not.toContain( `secret-value` )
    } )

    it( `uploads a private env copy only when something is set, read like the entrypoint does`, () => {
        const options = store()
        expect( settings_mounts( options ) ).toEqual( [] )
        write_setting( KEY, `k'ey $HOME`, options )
        const [ mount ] = settings_mounts( options )
        directories.push( mount.cleanup )

        expect( mount ).toMatchObject( { type: `copy`, target: SETTINGS_CONTAINER_PATH } )
        expect( readFileSync( mount.source, `utf8` ) ).toBe( `${ KEY }=k'ey $HOME\n` )

        // The entrypoint's own loop: literal lines, never evaluated
        const entrypoint = readFileSync( new URL( `../src/docker/assets/entrypoint.sh`, import.meta.url ), `utf8` )
        expect( entrypoint ).toContain( SETTINGS_CONTAINER_PATH )
        const script = `while IFS= read -r line || [ -n "$line" ]; do [ -n "$line" ] && export "\${line?}"; done < "$1"; printf %s "$${ KEY }"`
        const out = spawnSync( `bash`, [ `-c`, script, `x`, mount.source ], { encoding: `utf8`, env: { PATH: process.env.PATH } } )
        expect( out.stdout ).toBe( `k'ey $HOME` )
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
