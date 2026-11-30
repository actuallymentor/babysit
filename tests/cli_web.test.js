import { describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, readFileSync, realpathSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { parse } from 'yaml'

import { cmd_web } from '../src/cli/web.js'
import { parse_args } from '../src/cli/parse.js'
import { edit_roots, listed_roots } from '../src/web_host/roots_config.js'
import { read_web_roots } from '../src/web_host/authorize.js'

describe( `babysit web init`, () => {

    it( `prints the token once and safe Compose mount guidance`, async () => {
        const lines = []
        const paths = {
            access_dir: `/host/$account/web/access`,
            access: `/host/$account/web/access/access.json`,
            state: `/host/$account/web/state`,
            requests: `/host/$account/web/requests`,
            inflight: `/host/$account/web/inflight`,
        }

        const installs = []
        await cmd_web( { web_verb: `init` }, {
            initialize: () => ( { token: `one-time-token`, paths } ),
            print: line => lines.push( line ),
            // Never the real user service manager
            dispatcher: { install: async () => ( installs.push( 1 ), [ `Web dispatcher: enabled babysit-web.service` ] ) },
            roots: { list: () => [] },
        } )
        expect( installs ).toHaveLength( 1 )

        const output = lines.join( `\n` )
        expect( output.match( /one-time-token/g ) ).toHaveLength( 1 )
        expect( output ).toContain( `Add this service to your Docker Compose stack:` )
        expect( output ).toContain( `services:\n  babysit-web:` )
        expect( output ).toContain( `image: actuallymentor/babysit-web:latest` )
        expect( output ).toContain( `user: "${ process.getuid() }:${ process.getgid() }"` )
        expect( output ).toContain( `source: "/host/$$account/web/access"` )
        expect( output ).toContain( `source: "/host/$$account/web/state"` )
        expect( output ).toContain( `source: "/host/$$account/web/requests"` )
        expect( output ).toContain( `BABYSIT_WEB_PUBLIC_ORIGIN: "\${BABYSIT_WEB_PUBLIC_ORIGIN:?Set the public HTTPS origin}"` )
        expect( output ).toContain( `name: "\${BABYSIT_WEB_PROXY_NETWORK:-proxy}"` )
        expect( output ).toContain( `docker compose up -d babysit-web` )
        expect( output ).not.toContain( `docker run` )
        expect( output ).not.toContain( `${ paths.inflight }:/bridge/inflight` )
        expect( output ).toContain( `Never mount ${ paths.inflight }` )
        expect( output ).toContain( `Web dispatcher: enabled babysit-web.service` )
        expect( output ).toContain( `babysit web roots add ~/dev` )

        const compose_start = output.indexOf( `services:` )
        const compose_end = output.indexOf( `\n\nSet BABYSIT_WEB_PUBLIC_ORIGIN`, compose_start )
        const compose = parse( output.slice( compose_start, compose_end ) )
        expect( compose.services[ `babysit-web` ].networks ).toEqual( [ `proxy` ] )
        expect( compose.networks.proxy.external ).toBe( true )
    } )

    it( `keeps the production and local Compose examples structurally valid`, () => {
        const production = parse( readFileSync( new URL( `../examples/compose.web.yml`, import.meta.url ), `utf8` ) )
        const local = parse( readFileSync( new URL( `../examples/compose.web.local.yml`, import.meta.url ), `utf8` ) )

        expect( production.services[ `babysit-web` ].networks ).toEqual( [ `proxy` ] )
        expect( production.networks.proxy.external ).toBe( true )
        expect( production.services[ `babysit-web` ].environment.BABYSIT_WEB_PUBLIC_ORIGIN ).toContain( `:?Set the public HTTPS origin` )
        expect( production.services[ `babysit-web` ].volumes ).toHaveLength( 3 )
        expect( production.services[ `babysit-web` ].volumes.every( ( { source } ) => source.includes( `BABYSIT_WEB_BRIDGE_DIR` ) ) ).toBe( true )
        expect( local.services[ `babysit-web` ].ports ).toEqual( [ `127.0.0.1:3000:3000` ] )
        expect( local.services[ `babysit-web` ].environment.BABYSIT_WEB_ALLOW_INSECURE_HTTP ).toBe( `1` )
        expect( local.services[ `babysit-web` ].volumes ).toHaveLength( 3 )
        expect( local.services[ `babysit-web` ].volumes.every( ( { source } ) => source.includes( `BABYSIT_WEB_BRIDGE_DIR` ) ) ).toBe( true )
    } )

} )

describe( `babysit web init --remove / serve`, () => {

    it( `removes only the dispatcher service, and serve runs the dispatcher`, async () => {
        const lines = []
        const calls = []
        const dispatcher = {
            install: async () => calls.push( `install` ),
            remove: async () => ( calls.push( `remove` ), [ `Removed the web dispatcher` ] ),
            serve: async () => calls.push( `serve` ),
        }
        await cmd_web( { web_verb: `init`, flags: { remove: true } }, { initialize: () => calls.push( `initialize` ), print: line => lines.push( line ), dispatcher } )
        await cmd_web( { web_verb: `serve`, flags: {} }, { initialize: () => calls.push( `initialize` ), print: line => lines.push( line ), dispatcher } )
        expect( calls ).toEqual( [ `remove`, `serve` ] )
        expect( lines ).toEqual( [ `Removed the web dispatcher` ] )
    } )

} )

describe( `babysit web key`, () => {

    const run = async ( cmd, keys ) => {
        const lines = []
        await cmd_web( { web_verb: `key`, ...cmd }, { keys, print: line => lines.push( line ) } )
        return lines.join( `\n` )
    }

    it( `prints a new key with a ready curl line`, async () => {
        const output = await run( { key_action: `add`, key_name: `grafana` }, { add: () => `bsk_secret` } )
        expect( output ).toContain( `API key grafana (shown once, read-only): bsk_secret` )
        expect( output ).toContain( `Authorization: Bearer bsk_secret` )
    } )

    it( `lists names and dates, never hashes`, async () => {
        const output = await run( { key_action: `list` }, { list: () => [ { name: `grafana`, token_sha256: `abc`, created_at: `2026-10-18T00:00:00.000Z` } ] } )
        expect( output ).toBe( `grafana  2026-10-18T00:00:00.000Z` )
        expect( await run( { key_action: `list` }, { list: () => [] } ) ).toContain( `No API keys` )
    } )

    it( `removes by name`, async () => {
        const removed = []
        expect( await run( { key_action: `remove`, key_name: `grafana` }, { remove: name => removed.push( name ) } ) ).toBe( `Removed API key grafana.` )
        expect( removed ).toEqual( [ `grafana` ] )
    } )

} )

describe( `babysit web roots`, () => {

    const make_home = () => {
        const home = mkdtempSync( join( tmpdir(), `babysit-web-roots-` ) )
        mkdirSync( join( home, `dev`, `api` ), { recursive: true } )
        mkdirSync( join( home, `work` ), { recursive: true } )
        return home
    }

    it( `adds, lists and removes roots while keeping comments and other keys`, () => {
        const home = make_home()
        const path = join( home, `.babysitrc.yaml` )
        writeFileSync( path, `# my settings\nconfig:\n  idle_timeout_s: 30 # tuned\n` )
        try {
            expect( edit_roots( `add`, [ `~/dev`, join( home, `work` ) ], { path, home, cwd: home } ).changed ).toEqual( [ `~/dev`, `~/work` ] )
            // Adding a folder already covered by an entry changes nothing
            expect( edit_roots( `add`, [ `dev` ], { path, home, cwd: home } ).changed ).toEqual( [] )
            expect( listed_roots( { path } ) ).toEqual( [ `~/dev`, `~/work` ] )

            const text = readFileSync( path, `utf8` )
            expect( text ).toContain( `# my settings` )
            expect( text ).toContain( `idle_timeout_s: 30 # tuned` )
            expect( parse( text ).web.roots ).toEqual( [ `~/dev`, `~/work` ] )

            expect( edit_roots( `remove`, [ `~/work` ], { path, home, cwd: home } ).roots ).toEqual( [ `~/dev` ] )
            expect( () => edit_roots( `remove`, [ `~/nope` ], { path, home, cwd: home } ) ).toThrow( /Not a web root/ )
            expect( () => edit_roots( `add`, [ `~/missing` ], { path, home, cwd: home } ) ).toThrow( /No such folder/ )
        } finally {
            rmSync( home, { recursive: true, force: true } )
        }
    } )

    it( `creates the config file when missing and the dispatcher reads the result`, () => {
        const home = make_home()
        const path = join( home, `.babysitrc.yaml` )
        try {
            edit_roots( `add`, [ `~/dev` ], { path, home, cwd: home } )
            const { roots } = read_web_roots( { read_config: () => parse( readFileSync( path, `utf8` ) ), home } )
            expect( roots ).toEqual( [ realpathSync( join( home, `dev` ) ) ] )
        } finally {
            rmSync( home, { recursive: true, force: true } )
        }
    } )

    it( `parses and prints through the CLI`, async () => {
        expect( parse_args( [ `web`, `roots`, `add`, `~/dev`, `~/work` ] ) ).toMatchObject( { web_verb: `roots`, roots_action: `add`, roots_folders: [ `~/dev`, `~/work` ] } )
        expect( parse_args( [ `web`, `roots` ] ) ).toMatchObject( { web_verb: `roots`, roots_action: null } )
        expect( () => parse_args( [ `web`, `roots`, `wipe` ] ) ).toThrow( /Usage/ )
        expect( () => parse_args( [ `web`, `roots`, `add` ] ) ).toThrow( /needs a folder/ )

        const lines = []
        await cmd_web( { web_verb: `roots`, roots_action: null }, { print: line => lines.push( line ), roots: { list: () => [] } } )
        expect( lines.join( `\n` ) ).toContain( `babysit web roots add ~/dev` )
    } )

} )
