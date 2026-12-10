import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
    advanced_summary, all_devices, compact_port, device_count, disabled_reasons, group_on, launch_defaults,
    legacy_fields, options_of_session, port_error, request_fields, summary_of, toggle_devices, toggle_group,
} from '../src/modules/launch_options.js'
import { LAUNCH_SWITCHES, RESTART_SWITCHES } from '../server/protocol.js'

const GROUPS = [ { title: `GitHub`, keys: [ `GH_TOKEN` ], default: true }, { title: `Stripe`, keys: [ `STRIPE_KEY` ], default: false } ]

describe( `launch options`, () => {

    it( `Devices: all kinds or none; a partial set counts`, () => {
        const some = { ...launch_defaults(), adb: true, mac: true }
        assert.equal( device_count( some ), 2 )
        assert.equal( all_devices( some ), false )
        assert.equal( all_devices( toggle_devices( some ) ), true )
        assert.equal( device_count( toggle_devices( toggle_devices( some ) ) ), 0 )
        assert.equal( summary_of( some ), `Regular · YOLO · Clone · Devices 2/4` )
    } )

    it( `ports: compact form, range and syntax errors`, () => {
        assert.equal( compact_port( `3000:3000` ), `3000` )
        assert.equal( compact_port( `8080:80` ), `8080:80` )
        assert.equal( port_error( `3000` ), null )
        assert.match( port_error( `70000` ), /1–65535/ )
        assert.match( port_error( `abc` ), /3000/ )
    } )

    it( `env groups: defaults until picked; shell-only exclusions survive a toggle`, () => {
        assert.equal( group_on( GROUPS[1], null ), false )
        assert.deepEqual( toggle_group( GROUPS[0], null, GROUPS ), [ `STRIPE_KEY`, `GH_TOKEN` ] )
        assert.deepEqual( toggle_group( GROUPS[1], [ `SHELL_ONLY`, `STRIPE_KEY` ], GROUPS ), [ `SHELL_ONLY` ] )
    } )

    it( `host runtime disables container flags and drops them from the request`, () => {
        const options = { ...launch_defaults(), host: true, docker: true, adb: true, ports: [ `3000` ] }
        assert.equal( disabled_reasons( options, { agent: `claude` } ).docker, `Not with Host runtime` )
        assert.equal( disabled_reasons( launch_defaults(), { agent: `opencode` } ).host, `Claude and Codex only` )
        const fields = request_fields( options )
        assert.equal( fields.docker, false )
        assert.equal( fields.adb, false )
        assert.equal( `ports` in fields, false )
    } )

    it( `restart: prefilled from the session; unknown facts and fixed switches never travel`, () => {
        const legacy = options_of_session( { modifiers: [ `yolo`, `clone`, `mac` ], launch: null } )
        assert.equal( legacy.ports, null )
        const fields = request_fields( legacy, { restart: true } )
        assert.deepEqual( Object.keys( fields ).filter( key => !RESTART_SWITCHES.includes( key ) && key !== `mode` ), [] )
        assert.equal( fields.mac, true )
        const known = options_of_session( { modifiers: [], launch: { ports: [ `3000:3000` ], dns: null, env_exclude: [ `A` ] } } )
        assert.deepEqual( request_fields( known, { restart: true } ), { ...request_fields( known, { restart: true } ), ports: [ `3000` ], env_exclude: [ `A` ], dns: `cf-malware` } )
    } )

    it( `every request key is one the host protocol accepts`, () => {
        const keys = Object.keys( request_fields( { ...launch_defaults(), ports: [ `1` ], env_exclude: [], dns: `google`, account: `w` } ) )
        assert.deepEqual( keys.filter( key => ![ ...LAUNCH_SWITCHES, `mode`, `ports`, `env_exclude`, `dns`, `account` ].includes( key ) ), [] )
        assert.deepEqual( Object.keys( legacy_fields( launch_defaults() ) ), [ `mode`, `yolo`, `clone`, `loop`, `docker` ] )
        assert.equal( advanced_summary( launch_defaults() ), `Account auto · default DNS` )
    } )

} )
