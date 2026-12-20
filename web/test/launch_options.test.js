import { describe, it } from 'node:test'
import assert from 'node:assert/strict'
import {
    EFFORTS, MODELS, MODEL_ID, advanced_summary, default_of, effort_segments, all_devices, compact_port, device_count, disabled_reasons, group_on, launch_defaults,
    legacy_fields, mount_hint, options_of_session, port_error, request_fields, summary_of, toggle_devices, toggle_group, toggle_mount,
} from '../src/modules/launch_options.js'
import { AGENTS, EFFORTS as HOST_EFFORTS, LAUNCH_SETTING, LAUNCH_SWITCHES, RESTART_SWITCHES } from '../server/protocol.js'

const GROUPS = [ { title: `GitHub`, keys: [ `GH_TOKEN` ], default: true }, { title: `Stripe`, keys: [ `STRIPE_KEY` ], default: false } ]

describe( `launch options`, () => {

    it( `default_of reads the host's defaults, the isolated model for launches without host preferences`, () => {
        const fleet = { defaults: { codex: { model: `gpt-6.2-sol`, isolated_model: `gpt-6.3-astra`, effort: `medium` } } }
        assert.deepEqual( default_of( fleet, `codex` ), { model: `gpt-6.2-sol`, effort: `medium` } )
        assert.deepEqual( default_of( fleet, `codex`, true ), { model: `gpt-6.3-astra`, effort: `medium` } )
        // An older host or an agent that picks its own: nothing to name
        assert.deepEqual( default_of( fleet, `antigravity` ), { model: null, effort: null } )
        assert.deepEqual( default_of( {}, `codex` ), { model: null, effort: null } )
    } )

    it( `effort segments name the host's default level instead of a bare Default`, () => {
        assert.deepEqual( effort_segments( `codex`, ``, { fallback: `medium` } ), {
            options: [ [ `minimal`, `minimal` ], [ `low`, `low` ], [ ``, `medium (default)` ], [ `high`, `high` ], [ `xhigh`, `xhigh` ] ],
            value: ``,
        } )
        // An explicit default level checks the default segment; another pick stays as is
        assert.equal( effort_segments( `claude`, `medium`, { fallback: `medium` } ).value, `` )
        assert.equal( effort_segments( `claude`, `high`, { fallback: `medium` } ).value, `high` )
        // No known default (older host, Antigravity), or `` meaning the parent's launch: a labelled `` segment
        assert.deepEqual( effort_segments( `codex`, `` ).options[ 0 ], [ ``, `Default` ] )
        assert.deepEqual( effort_segments( `codex`, ``, { fallback: `bogus` } ).options[ 0 ], [ ``, `Default` ] )
        assert.deepEqual( effort_segments( `codex`, `medium`, { inherit: `Parent's launch`, fallback: `medium` } ), { options: [ [ ``, `Parent's launch` ], ...EFFORTS.codex.map( level => [ level, level ] ) ], value: `medium` } )
    } )

    it( `launch and fork model and effort rules match the host's, so the sheet never offers what the dispatcher refuses`, () => {
        assert.deepEqual( EFFORTS, HOST_EFFORTS )
        assert.equal( MODEL_ID.source, LAUNCH_SETTING.source )
        for( const agent of AGENTS ) {
            assert.ok( Array.isArray( MODELS[ agent ] ) && MODELS[ agent ].length > 0, `suggestions for ${ agent }` )
            for( const model of MODELS[ agent ] ) assert.ok( LAUNCH_SETTING.test( model ), `${ agent } model ${ model } must pass protocol` )
        }
    } )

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

    it( `env groups: defaults until picked; the list is rebuilt from every chip, shell-only keys survive`, () => {
        assert.equal( group_on( GROUPS[1], null ), false )
        assert.deepEqual( toggle_group( GROUPS[0], null, GROUPS ), [ `GH_TOKEN`, `STRIPE_KEY` ] )
        assert.deepEqual( toggle_group( GROUPS[1], [ `SHELL_ONLY`, `STRIPE_KEY` ], GROUPS ), [ `SHELL_ONLY` ] )
    } )

    it( `restart env: a default-off group added since launch shows off and stays excluded when another chip moves`, () => {
        const groups = [ ...GROUPS, { title: `Prod`, keys: [ `PROD_KEY` ], default: false } ]
        const session = { modifiers: [], launch: { ports: [], dns: null, env_exclude: [ `STRIPE_KEY` ], env_known: [ `GH_TOKEN`, `STRIPE_KEY` ] } }
        const options = options_of_session( session, groups )
        assert.equal( group_on( groups[2], options.env_exclude ), false )
        // Untouched: no list travels, the host resolves its own
        assert.equal( `env_exclude` in request_fields( options, { restart: true } ), false )
        const next = { ...options, env_exclude: toggle_group( groups[0], options.env_exclude, groups ), env_dirty: true }
        assert.deepEqual( request_fields( next, { restart: true } ).env_exclude.sort(), [ `GH_TOKEN`, `PROD_KEY`, `STRIPE_KEY` ] )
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

    it( `read transcripts: off by default, read from the session, sent explicitly, summarised under Advanced`, () => {
        assert.equal( launch_defaults().read_transcripts, false )
        const options = options_of_session( { modifiers: [ `read-transcripts` ], launch: { ports: [], dns: `cf-malware`, env_exclude: [], env_known: [] } } )
        assert.equal( options.read_transcripts, true )
        assert.equal( request_fields( options, { restart: true } ).read_transcripts, true )
        // Turned off on restart: said explicitly; off from the start: left out (older hosts refuse the key)
        assert.equal( request_fields( { ...options, read_transcripts: false }, { restart: true } ).read_transcripts, false )
        assert.equal( `read_transcripts` in request_fields( launch_defaults() ), false )
        assert.match( advanced_summary( options ), /Read transcripts/ )
    } )

    it( `restart: a key new to a default-off group stays out; host runtime sends no DNS, AGENTS.md or loop`, () => {
        const groups = [ { title: `Stripe`, keys: [ `STRIPE_KEY`, `STRIPE_NEW` ], default: false } ]
        const session = { modifiers: [ `host` ], launch: { ports: [], dns: `cf-malware`, env_exclude: [], env_known: [ `STRIPE_KEY` ] } }
        const options = options_of_session( session, groups )
        assert.deepEqual( options.env_exclude, [ `STRIPE_NEW` ] )
        const fields = request_fields( { ...options, ignore_host_agents_md: true }, { restart: true } )
        assert.equal( `dns` in fields, false )
        assert.equal( fields.ignore_host_agents_md, false )
        assert.equal( `loop` in fields, false )
        assert.equal( `read_transcripts` in request_fields( { ...options, read_transcripts: true }, { restart: true } ), false )
        assert.match( disabled_reasons( options, { agent: `claude`, restart: true } ).read_transcripts, /Host runtime/ )
        assert.match( disabled_reasons( options, { agent: `claude`, restart: true } ).loop, /queue/ )
        assert.match( disabled_reasons( { ...options, env_exclude: null }, { agent: `claude`, restart: true } ).env, /Unknown/ )
        // Lists too long to publish whole arrive as null: locked, no crash
        const unknown = options_of_session( { modifiers: [], launch: { ports: null, dns: null, env_exclude: [ `A` ], env_known: null } }, groups )
        assert.equal( unknown.ports, null )
        assert.equal( unknown.env_exclude, null )
    } )

    it( `restart: unknown facts, fixed switches and untouched env never travel`, () => {
        const legacy = options_of_session( { modifiers: [ `yolo`, `clone`, `mac` ], launch: null } )
        assert.equal( legacy.ports, null )
        assert.match( disabled_reasons( legacy, { agent: `claude`, restart: true } ).ports, /Unknown/ )
        const fields = request_fields( legacy, { restart: true } )
        assert.deepEqual( Object.keys( fields ).filter( key => !RESTART_SWITCHES.includes( key ) && key !== `mode` ), [] )
        assert.equal( fields.mac, true )
        const known = options_of_session( { modifiers: [], launch: { clone: true, ports: [ `3000:3000` ], dns: null, env_exclude: [ `A` ], env_known: null } } )
        assert.equal( known.clone, true )
        assert.deepEqual( request_fields( known, { restart: true } ), { ...request_fields( known, { restart: true } ), ports: [ `3000` ], dns: `cf-malware` } )
        assert.equal( `env_exclude` in request_fields( known, { restart: true } ), false )
        // Host runtime: no container keys worth sending
        const host = options_of_session( { modifiers: [ `host` ], launch: { ports: [], dns: null, env_exclude: null } } )
        assert.equal( `ports` in request_fields( host, { restart: true } ), false )
    } )

    it( `named mounts: picks only on launch, a touched list on restart, none on host runtime`, () => {
        const picked = { ...launch_defaults(), mounts: toggle_mount( `nas`, [] ) }
        assert.deepEqual( request_fields( picked ).mounts, [ `nas` ] )
        assert.equal( `mounts` in request_fields( launch_defaults() ), false )
        // A mount the host stopped offering is never sent
        assert.equal( `mounts` in request_fields( picked, { offered: [ `media` ] } ), false )
        assert.deepEqual( request_fields( { ...picked, mounts: [ `nas`, `gone` ] }, { offered: [ `nas` ] } ).mounts, [ `nas` ] )
        assert.equal( `mounts` in request_fields( { ...picked, host: true } ), false )
        assert.match( disabled_reasons( { ...picked, host: true }, { agent: `claude` } ).mounts, /Host runtime/ )
        assert.equal( summary_of( picked ), `Regular · YOLO · Clone · nas` )

        const session = options_of_session( { modifiers: [], launch: { clone: false, ports: [], dns: null, env_exclude: null, env_known: null, mounts: [ `nas` ] } } )
        assert.deepEqual( session.mounts, [ `nas` ] )
        assert.equal( `mounts` in request_fields( session, { restart: true } ), false )
        // Turning the last one off sends an empty list: the host then binds none
        assert.deepEqual( request_fields( { ...session, mounts: toggle_mount( `nas`, session.mounts ), mounts_dirty: true }, { restart: true } ).mounts, [] )
        // Older monitors publish none: unknown, locked
        const legacy = options_of_session( { modifiers: [], launch: { clone: false, ports: [] } } )
        assert.equal( legacy.mounts, null )
        assert.match( disabled_reasons( legacy, { agent: `claude`, restart: true } ).mounts, /Unknown/ )
        assert.equal( mount_hint( { name: `nas`, target: `/mnt/nas`, readonly: true } ), `/mnt/nas · read-only · host folder from babysit mounts` )
    } )

    it( `every request key is one the host protocol accepts`, () => {
        const keys = Object.keys( request_fields( { ...launch_defaults(), ports: [ `1` ], env_exclude: [], mounts: [ `nas` ], dns: `google`, account: `w` } ) )
        assert.deepEqual( keys.filter( key => ![ ...LAUNCH_SWITCHES, `mode`, `ports`, `env_exclude`, `mounts`, `dns`, `account` ].includes( key ) ), [] )
        assert.deepEqual( Object.keys( legacy_fields( launch_defaults() ) ), [ `mode`, `yolo`, `clone`, `loop`, `docker` ] )
        assert.equal( advanced_summary( launch_defaults() ), `Account auto · default DNS` )
    } )

} )
