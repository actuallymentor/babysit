import { describe, it, expect, afterEach } from 'bun:test'
import { existsSync, mkdtempSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'
import { fileURLToPath } from 'url'

import { NOTHING_TO_MOUNT, require_transcripts, transcript_mounts } from '../src/sessions/transcript_access.js'
import { SENTINEL } from '../src/sessions/archive_remote.js'
import { build_docker_command_args } from '../src/docker/run.js'
import { host_refusal } from '../src/modes/host.js'
import { build_system_prompt, ensure_clone_safety_prompt } from '../src/modes/prompt.js'
import { read_transcripts } from '../src/system_prompt/index.js'
import { parse_args } from '../src/cli/parse.js'
import { modifiers_from_flags, flags_from_modifiers } from '../src/cli/registry.js'
import { codex } from '../src/agents/codex.js'

// A second filesystem stands in for the share; tmpfs differs from the tmp disk here
const SHARE_PARENT = `/dev/shm`
const has_second_fs = existsSync( SHARE_PARENT ) && statSync( SHARE_PARENT ).dev !== statSync( tmpdir() ).dev

const made = []
const temp = ( parent = tmpdir() ) => {
    const path = mkdtempSync( join( parent, `babysit-access-` ) )
    made.push( path )
    return path
}
afterEach( () => made.splice( 0 ).forEach( path => rmSync( path, { recursive: true, force: true } ) ) )

const no_gpu = () => {
    throw new Error( `ENOENT` )
}

const bind = ( path, id = `a1` ) => writeFileSync( join( path, SENTINEL ), JSON.stringify( { babysit_archive: 1, id } ) )

describe( `--read-transcripts`, () => {

    it( `parses as a launch switch and survives resume as a modifier`, () => {
        const { flags, passthrough } = parse_args( [ `claude`, `--read-transcripts` ] )
        expect( flags.read_transcripts ).toBe( true )
        expect( passthrough ).toEqual( [] )
        expect( modifiers_from_flags( { yolo: true, read_transcripts: true } ) ).toEqual( [ `yolo`, `read-transcripts` ] )
        expect( flags_from_modifiers( [ `read-transcripts` ] ).read_transcripts ).toBe( true )
    } )

    it( `mounts the local archive, creating it private when missing`, async () => {
        const local = join( temp(), `transcripts` )
        const mounts = await transcript_mounts( { config: { transcript_archive: local, transcript_remote: false } } )
        expect( mounts ).toEqual( [ { source: local, target: `/transcripts/local` } ] )
        expect( statSync( local ).mode & 0o777 ).toBe( 0o700 )
    } )

    it( `mounts nothing when the archive is off`, async () => {
        expect( await transcript_mounts( { config: { transcript_archive: false, transcript_remote: false } } ) ).toEqual( [] )
    } )

    it.skipIf( !has_second_fs )( `adds the remote share only while its sentinel matches the binding`, async () => {
        const local = temp()
        const share = temp( SHARE_PARENT )
        const config = { transcript_archive: local, transcript_remote: { path: share, id: `a1` } }

        // Unmounted (no sentinel): left out
        expect( ( await transcript_mounts( { config } ) ).map( mount => mount.target ) ).toEqual( [ `/transcripts/local` ] )

        // Someone else's archive: left out
        bind( share, `other` )
        expect( ( await transcript_mounts( { config } ) ).map( mount => mount.target ) ).toEqual( [ `/transcripts/local` ] )

        bind( share )
        expect( await transcript_mounts( { config } ) ).toEqual( [
            { source: local, target: `/transcripts/local` },
            { source: share, target: `/transcripts/remote` },
        ] )
    } )

    it.skipIf( !has_second_fs )( `mounts the remote alone when the local archive is off`, async () => {
        const share = temp( SHARE_PARENT )
        bind( share )
        const config = { transcript_archive: false, transcript_remote: { path: share, id: `a1` } }
        expect( await transcript_mounts( { config } ) ).toEqual( [ { source: share, target: `/transcripts/remote` } ] )
    } )

    it( `refuses a fresh launch with nothing to mount; a resume only warns`, () => {
        expect( () => require_transcripts( [] ) ).toThrow( NOTHING_TO_MOUNT )
        expect( require_transcripts( [], { resuming: true } ) ).toEqual( [] )
        const mounts = [ { source: `/a`, target: `/transcripts/local` } ]
        expect( require_transcripts( mounts ) ).toBe( mounts )
    } )

    it( `leaves a hung share out instead of hanging the launch`, async () => {
        const local = temp()
        const config = { transcript_archive: local, transcript_remote: { path: `/mnt/dead`, id: `a1` } }
        const started = Date.now()
        const mounts = await transcript_mounts( { config, timeout_ms: 50, check: () => new Promise( () => {} ) } )
        expect( Date.now() - started ).toBeLessThan( 1000 )
        expect( mounts ).toEqual( [ { source: local, target: `/transcripts/local` } ] )
    } )

    it( `bind-mounts each archive read-only and names the root`, () => {
        const args = build_docker_command_args( {
            agent: codex, workspace: `/tmp/empty`, mode: { yolo: true, read_transcripts: true }, agent_args: [], creds_mounts: [],
            config: { isolate_dependencies: false }, modifiers: [ `yolo` ],
            transcript_mounts: [ { source: `/h/.babysit/transcripts`, target: `/transcripts/local` }, { source: `/mnt/nas`, target: `/transcripts/remote` } ],
            chrome_seccomp_profile_path: fileURLToPath( new URL( `../src/docker/chrome-seccomp.json`, import.meta.url ) ),
            gpu_probe: { endpoint: `context:default`, exists: () => false, list: () => [], stat: no_gpu },
        } ).join( ` ` )
        expect( args ).toContain( `-v /h/.babysit/transcripts:/transcripts/local:ro` )
        expect( args ).toContain( `-v /mnt/nas:/transcripts/remote:ro` )
        expect( args ).toContain( `-e BABYSIT_TRANSCRIPTS=/transcripts` )
    } )

    it( `is refused on the host runtime, where nothing enforces read-only`, () => {
        const refusal = host_refusal( { flags: { read_transcripts: true }, mode: { host: true }, agent: `claude`, platform: `linux` } )
        expect( refusal ).toContain( `--read-transcripts` )
    } )

    it( `tells the agent where to look, even under a custom prompt`, () => {
        expect( build_system_prompt( { read_transcripts: true } ) ).toContain( read_transcripts )
        expect( build_system_prompt( {} ) ).not.toContain( read_transcripts )
        expect( ensure_clone_safety_prompt( `Custom.`, { read_transcripts: true } ) ).toBe( `Custom.\n\n${ read_transcripts }` )
    } )

} )

describe( `--read-transcripts across sessions`, () => {

    it( `a fork inherits it; --no-read-transcripts drops it`, async () => {
        const { merge_fork_flags } = await import( '../src/cli/fork.js' )
        const parent = { babysit_id: `p`, name: `p`, agent: `claude`, modifiers: [ `read-transcripts` ] }
        expect( merge_fork_flags( parent, {} ).read_transcripts ).toBe( true )
        expect( merge_fork_flags( parent, { unset: [ `read-transcripts` ] } ).read_transcripts ).toBe( false )
    } )

    it( `only a host or read-transcripts session may message one that has it`, async () => {
        const { message_refusal, privilege_of } = await import( '../src/threads/privilege.js' )
        const target = { modifiers: [ `read-transcripts` ] }
        expect( message_refusal( privilege_of( { modifiers: [] } ), target ) ).toBe( `transcripts` )
        expect( message_refusal( privilege_of( { modifiers: [ `read-transcripts` ] } ), target ) ).toBe( null )
    } )

} )
