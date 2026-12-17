import { describe, it, expect } from 'bun:test'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { execFileSync } from 'child_process'
import { tmpdir } from 'os'
import { join } from 'path'
import { PassThrough } from 'stream'

import {
    DEFAULT_TRANSCRIPT_ARCHIVE,
    default_babysit_config,
    normalise_auth_check_agents,
    normalise_transcript_archive,
    read_babysit_config,
    write_babysit_config,
} from '../src/babysit/config.js'
import {
    cmd_config,
    format_auth_check_agents,
    parse_auth_check_agent_selection,
} from '../src/cli/config.js'

describe( `babysit config`, () => {

    it( `keeps legacy auth selection readable for compatibility`, () => {
        expect( default_babysit_config().auth_check_agents ).toEqual( [ `codex`, `claude` ] )
        expect( read_babysit_config( { config_path: `/tmp/does-not-exist-babysit-config.json` } ).auth_check_agents )
            .toEqual( [ `codex`, `claude` ] )
    } )

    it( `keeps auto_update when only the auth agents change, and the reverse`, () => {
        const directory = mkdtempSync( join( tmpdir(), `babysit-config-merge-` ) )
        const config_path = join( directory, `config.json` )
        write_babysit_config( { auto_update: true }, { config_path } )
        write_babysit_config( { auth_check_agents: [ `claude` ] }, { config_path } )
        expect( read_babysit_config( { config_path } ) ).toMatchObject( { version: 2, auth_check_agents: [ `claude` ], auto_update: true } )
        write_babysit_config( { auto_update: false }, { config_path } )
        expect( read_babysit_config( { config_path } ).auth_check_agents ).toEqual( [ `claude` ] )
        // Off stays off through unrelated writes
        write_babysit_config( { auth_check_agents: [ `codex` ] }, { config_path } )
        expect( read_babysit_config( { config_path } ).auto_update ).toBe( false )
        rmSync( directory, { recursive: true, force: true } )
    } )

    it( `turns automatic updates on by default, also for configs written before the default changed`, () => {
        const directory = mkdtempSync( join( tmpdir(), `babysit-config-auto-` ) )
        const config_path = join( directory, `config.json` )
        expect( default_babysit_config().auto_update ).toBe( true )
        expect( read_babysit_config( { config_path } ).auto_update ).toBe( true )
        writeFileSync( config_path, JSON.stringify( { version: 1, auth_check_agents: [ `claude` ] } ) )
        expect( read_babysit_config( { config_path } ).auto_update ).toBe( true )
        // v1 stored false for everyone (the old default): not an opt-out
        writeFileSync( config_path, JSON.stringify( { version: 1, auto_update: false } ) )
        expect( read_babysit_config( { config_path } ).auto_update ).toBe( true )
        // A v2 false is a real choice
        writeFileSync( config_path, JSON.stringify( { version: 2, auto_update: false } ) )
        expect( read_babysit_config( { config_path } ).auto_update ).toBe( false )
        rmSync( directory, { recursive: true, force: true } )
    } )

    it( `normalises auth-check agent selections`, () => {
        expect(
            normalise_auth_check_agents( [ `Codex`, `claude`, `codex`, `missing`, `` ] )
        ).toEqual( [ `codex`, `claude` ] )
        expect( normalise_auth_check_agents( `bad input` ) ).toEqual( [ `codex`, `claude` ] )
    } )

    it( `parses direct auth-check agent input`, () => {
        expect( parse_auth_check_agent_selection( `codex, opencode` ) ).toEqual( [ `codex`, `opencode` ] )
        expect( parse_auth_check_agent_selection( `all` ) ).toEqual( [ `claude`, `codex`, `opencode`, `antigravity` ] )
        expect( parse_auth_check_agent_selection( `none` ) ).toEqual( [] )
        expect( parse_auth_check_agent_selection( ``, { current: [ `opencode` ] } ) ).toEqual( [ `opencode` ] )
        expect( () => parse_auth_check_agent_selection( `codex,missing` ) ).toThrow( /Unsupported agent/ )
    } )

    it( `formats auth-check agent lists`, () => {
        expect( format_auth_check_agents( [ `codex`, `claude` ] ) ).toBe( `codex, claude` )
        expect( format_auth_check_agents( [] ) ).toBe( `none` )
    } )

    it( `writes auth-check agents through the config command`, async () => {
        const dir = mkdtempSync( join( tmpdir(), `babysit-config-` ) )
        const config_path = join( dir, `config.json` )
        const output = new PassThrough()
        let rendered = ``

        output.on( `data`, chunk => {
            rendered += chunk.toString()
        } )

        try {
            await cmd_config( {
                flags: {
                    auth_check_agents: `codex,opencode`,
                },
            }, {
                output,
                config_path,
            } )

            const saved = JSON.parse( readFileSync( config_path, `utf-8` ) )

            expect( saved.auth_check_agents ).toEqual( [ `codex`, `opencode` ] )
            expect( rendered ).toContain( `Legacy authentication selection saved: codex, opencode` )
            expect( rendered ).toContain( `deprecated` )
        } finally {
            rmSync( dir, { recursive: true, force: true } )
        }
    } )

    it( `shows non-tty config guidance without writing`, async () => {
        const input = new PassThrough()
        const output = new PassThrough()
        let rendered = ``

        input.isTTY = false
        output.on( `data`, chunk => {
            rendered += chunk.toString()
        } )

        await cmd_config( { flags: {} }, { input, output } )

        expect( rendered ).toContain( `Startup authentication: active agent plus supported host-installed CLIs` )
        expect( rendered ).toContain( `babysit doctor --auth` )
        expect( rendered ).toContain( `Legacy authentication selection: codex, claude` )
    } )

    it( `prints effective CLI paths without creating settings or exposing credentials`, () => {
        const directory = mkdtempSync( join( tmpdir(), `babysit-config-status-` ) )
        const home = join( directory, `account` )
        const state = join( directory, `custom state` )
        const web = join( directory, `web` )
        const marker = join( home, `rc-was-sourced` )
        const secret = `do-not-print-this-test-secret`
        mkdirSync( home )
        writeFileSync( join( home, `.babysitrc` ), `touch '${ marker }'\nTOKEN=${ secret }\n` )
        const env = { ...process.env, HOME: home, BABYSIT_HOME: state,
            BABYSIT_WEB_BRIDGE_DIR: web, BABYSIT_TMUX_SOCKET: `config-test`,
            BABYSIT_DOCKER_IMAGE: `example/babysit:test`,
        }
        delete env.BABYSIT_HOST_BABYSITRC
        delete env.BABYSIT_RC_LOADED

        try {
            const run_config = () => execFileSync( process.execPath, [ `src/index.js`, `config` ], { env, encoding: `utf8` } )
            const output = run_config()
            for( const expected of [ `${ state } (BABYSIT_HOME)`, join( state, `sessions` ), join( state, `clones` ), web, `config-test`, `example/babysit:test`, `Recovery installed:` ] ) {
                expect( output ).toContain( expected )
            }
            expect( output ).not.toContain( secret )
            expect( existsSync( state ) ).toBe( false )
            expect( existsSync( web ) ).toBe( false )
            // The CLI sources ~/.babysitrc on every run, but never prints its values
            expect( existsSync( marker ) ).toBe( true )

            mkdirSync( state )
            writeFileSync( join( state, `launch-defaults.json` ), JSON.stringify( { global: { agent: `opencode`, mode: `mudbox`, yolo: true } } ) )
            const configured = run_config()
            expect( configured ).toMatch( /Menu default agent:\s+opencode/ )
            expect( configured ).toMatch( /Menu default mode:\s+mudbox/ )
            expect( configured ).toContain( `yolo on` )
        } finally {
            rmSync( directory, { recursive: true, force: true } )
        }
    } )

} )

describe( `transcript archive setting`, () => {

    it( `normalises paths, off and default`, () => {
        expect( normalise_transcript_archive( undefined ) ).toBe( DEFAULT_TRANSCRIPT_ARCHIVE )
        expect( normalise_transcript_archive( `off` ) ).toBe( false )
        expect( normalise_transcript_archive( false ) ).toBe( false )
        expect( normalise_transcript_archive( `default` ) ).toBe( DEFAULT_TRANSCRIPT_ARCHIVE )
        expect( normalise_transcript_archive( `/srv/archive` ) ).toBe( `/srv/archive` )
        expect( normalise_transcript_archive( `~/archive` ) ).toMatch( /^\/.+\/archive$/ )
        expect( normalise_transcript_archive( `rel/dir` ) ).toBe( join( process.cwd(), `rel/dir` ) )
    } )

    it( `config --transcripts saves the path or off, keeping other settings`, async () => {
        const directory = mkdtempSync( join( tmpdir(), `babysit-config-transcripts-` ) )
        const config_path = join( directory, `config.json` )
        write_babysit_config( { auto_update: true }, { config_path } )
        const output = new PassThrough()
        await cmd_config( { flags: { transcripts: `/srv/archive` } }, { output, config_path } )
        expect( read_babysit_config( { config_path } ) ).toMatchObject( { auto_update: true, transcript_archive: `/srv/archive` } )
        await cmd_config( { flags: { transcripts: `off` } }, { output, config_path } )
        expect( read_babysit_config( { config_path } ).transcript_archive ).toBe( false )
        expect( output.read().toString() ).toContain( `Transcript archive: off` )
        rmSync( directory, { recursive: true, force: true } )
    } )

} )
