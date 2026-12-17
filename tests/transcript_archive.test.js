import { afterEach, beforeEach, describe, it, expect } from 'bun:test'
import { mkdtempSync, mkdirSync, readFileSync, readdirSync, rmSync, writeFileSync, existsSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'

import { spawnSync } from 'child_process'

import { MIRROR_SCRIPT, archive_index_entry, archive_session_transcripts, start_transcript_archiver } from '../src/sessions/transcript_archive.js'
import { run } from '../src/utils/exec.js'

const session = { babysit_id: `b1`, agent: `codex`, pwd: `/work/repo`, started_at: `2026-11-07T10:00:00.000Z`, container_id: `c1`, image_id: `sha256:${ `a`.repeat( 64 ) }` }

describe( `transcript archive`, () => {

    it( `does nothing when the archive is off`, async () => {
        const calls = []
        expect( await archive_session_transcripts( session, { root: null, run_command: async ( ...call ) => calls.push( call ) } ) ).toBe( false )
        expect( calls ).toEqual( [] )
    } )

    it( `mirrors the state volumes offline, as the host user, and writes the index`, async () => {
        const root = mkdtempSync( join( tmpdir(), `babysit-archive-` ) )
        const calls = []
        expect( await archive_session_transcripts( session, { root, run_command: async ( ...call ) => calls.push( call ) } ) ).toBe( true )
        const [ [ , args ] ] = calls
        const line = args.join( ` ` )
        expect( line ).toContain( `--network none` )
        expect( line ).toMatch( /-v babysit-codex-sessions-[a-f0-9]{12}:\/src\/0 / )
        expect( line ).toMatch( /-v babysit-codex-sqlite-[a-f0-9]{12}:\/src\/1 / )
        expect( line ).toContain( `${ join( root, `volumes` ) }:/archive` )
        expect( args ).toContain( session.image_id )
        const index = JSON.parse( readFileSync( join( root, `sessions`, `b1.json` ), `utf8` ) )
        expect( index ).toMatchObject( { babysit_id: `b1`, agent: `codex`, workspace: `/work/repo` } )
        expect( index.transcripts[ 0 ] ).toMatch( /^volumes\/babysit-codex-sessions-/ )
        rmSync( root, { recursive: true, force: true } )
    } )

    it( `copies a sandbox's state out of its container and drops credential files`, async () => {
        const root = mkdtempSync( join( tmpdir(), `babysit-archive-` ) )
        const sandbox = { ...session, agent: `opencode`, modifiers: [ `sandbox` ] }
        const calls = []
        const copy_out = async ( docker, source, out ) => {
            calls.push( source )
            // Simulate the unpacked copy landing, auth file included
            mkdirSync( join( out, `storage` ), { recursive: true } )
            writeFileSync( join( out, `auth.json` ), `{}` )
            writeFileSync( join( out, `storage`, `message.json` ), `{}` )
        }
        await archive_session_transcripts( sandbox, { root, copy_out } )
        expect( calls[ 0 ] ).toBe( `c1:/home/node/.local/share/opencode/.` )
        const out = join( root, `sandbox`, `b1`, `opencode` )
        expect( existsSync( join( out, `auth.json` ) ) ).toBe( false )
        expect( existsSync( join( out, `storage`, `message.json` ) ) ).toBe( true )
        expect( archive_index_entry( sandbox, [ { target: `/home/node/.local/share/opencode` } ] ).transcripts ).toEqual( [ `sandbox/b1/opencode` ] )
        rmSync( root, { recursive: true, force: true } )
    } )

    it( `stages a sandbox copy outside the archive root, and a failed pass keeps the last good copy`, async () => {
        const root = mkdtempSync( join( tmpdir(), `babysit-archive-` ) )
        const sandbox = { ...session, agent: `opencode`, modifiers: [ `sandbox` ] }
        const landed = []
        const copy_out = async ( docker, source, out ) => {
            // --read-transcripts mounts the root: an unfiltered copy must never land in it
            landed.push( out.startsWith( `${ root }/` ) )
            writeFileSync( join( out, `auth.json` ), `{}` )
            writeFileSync( join( out, `message.json` ), `{}` )
        }
        await archive_session_transcripts( sandbox, { root, copy_out } )
        expect( landed ).toEqual( [ false ] )
        const out = join( root, `sandbox`, `b1`, `opencode` )
        expect( existsSync( join( out, `message.json` ) ) ).toBe( true )
        expect( existsSync( join( out, `auth.json` ) ) ).toBe( false )

        const gone = async () => {
            throw new Error( `No such container` )
        }
        expect( await archive_session_transcripts( sandbox, { root, copy_out: gone } ) ).toBe( false )
        expect( existsSync( join( out, `message.json` ) ) ).toBe( true )
        expect( existsSync( `${ root }.staging/b1` ) ).toBe( false )
        expect( existsSync( `${ root }.staging/b1.previous` ) ).toBe( false )
        rmSync( root, { recursive: true, force: true } )
        rmSync( `${ root }.staging`, { recursive: true, force: true } )
    } )

    it( `the archiver never overlaps runs and stop awaits the one in flight`, async () => {
        let active = 0
        let peak = 0
        let runs = 0
        const archive = async () => {
            active++
            runs++
            peak = Math.max( peak, active )
            await new Promise( resolve => setTimeout( resolve, 20 ) )
            active--
        }
        const archiver = start_transcript_archiver( session, { archive, interval_ms: 5 } )
        archiver.run()
        await new Promise( resolve => setTimeout( resolve, 60 ) )
        await archiver.stop()
        expect( peak ).toBe( 1 )
        expect( runs ).toBeGreaterThan( 1 )
        expect( active ).toBe( 0 )
    } )

    // The real generated script: filtering, SQLite snapshots, incremental passes
    it.skipIf( spawnSync( `python3`, [ `--version` ] ).status !== 0 )( `the mirror script skips credentials, snapshots SQLite in WAL mode, and copies only changes`, () => {
        const work = mkdtempSync( join( tmpdir(), `babysit-mirror-` ) )
        const source = join( work, `src` )
        const archive = join( work, `out` )
        mkdirSync( join( source, `nested` ), { recursive: true } )
        writeFileSync( join( source, `auth.json` ), `{"token":"secret"}` )
        writeFileSync( join( source, `.credentials.json` ), `{}` )
        writeFileSync( join( source, `nested`, `chat.jsonl` ), `{"role":"user"}\n` )
        const setup = `import sqlite3,sys\nd=sqlite3.connect(sys.argv[1]);d.execute('pragma journal_mode=wal');d.execute('create table t(x)');d.execute("insert into t values ('kept')");d.commit()\nimport os;os._exit(0)`
        expect( spawnSync( `python3`, [ `-c`, setup, join( source, `state.sqlite` ) ] ).status ).toBe( 0 )

        const mirror = () => spawnSync( `python3`, [ `-c`, MIRROR_SCRIPT, archive, source, `vol` ], { encoding: `utf8` } )
        const first = mirror()
        expect( first.status ).toBe( 0 )
        expect( first.stdout.trim() ).toBe( `2` )
        expect( existsSync( join( archive, `vol`, `auth.json` ) ) ).toBe( false )
        expect( existsSync( join( archive, `vol`, `.credentials.json` ) ) ).toBe( false )
        expect( readFileSync( join( archive, `vol`, `nested`, `chat.jsonl` ), `utf8` ) ).toContain( `user` )
        const read = `import sqlite3,sys;print(sqlite3.connect(sys.argv[1]).execute('select x from t').fetchone()[0])`
        expect( spawnSync( `python3`, [ `-c`, read, join( archive, `vol`, `state.sqlite` ) ], { encoding: `utf8` } ).stdout.trim() ).toBe( `kept` )

        // Nothing changed: nothing copied
        expect( mirror().stdout.trim() ).toBe( `0` )
        rmSync( work, { recursive: true, force: true } )
    } )


    describe.skipIf( spawnSync( `python3`, [ `--version` ] ).status !== 0 )( `host sessions`, () => {

        let work
        let root
        beforeEach( () => {
            work = mkdtempSync( join( tmpdir(), `babysit-host-archive-` ) )
            root = join( work, `archive` )
        } )
        afterEach( () => rmSync( work, { recursive: true, force: true } ) )

        // Runs the real host python, recording every command
        const archive = async record => {
            const calls = []
            const run_command = ( command, args, ...rest ) => calls.push( [ command, ...args ] ) && run( command, args, ...rest )
            const ran = await archive_session_transcripts( record, { root, run_command, ship: async () => {} } )
            return { ran, calls }
        }

        const write = ( path, text = `{}\n` ) => {
            mkdirSync( dirname( path ), { recursive: true } )
            writeFileSync( path, text )
        }

        const host_record = ( agent, state, extra = {} ) => ( {
            babysit_id: `h1`, agent, pwd: `/work/repo`, runtime: `host`, agent_session_id: `root-id`,
            host_launch: { python: `python3`, roots: { state } }, ...extra,
        } )

        it( `mirrors only the Claude conversation and its subagents, without Docker`, async () => {

            const projects = join( work, `claude`, `projects` )
            write( join( projects, `-work-repo`, `root-id.jsonl` ), `{"type":"user"}\n` )
            write( join( projects, `-work-repo`, `root-id`, `subagents`, `agent-a.jsonl` ) )
            write( join( projects, `-work-repo`, `stranger.jsonl` ) )
            write( join( projects, `-elsewhere`, `other.jsonl` ) )

            const { ran, calls } = await archive( host_record( `claude`, [ projects, join( work, `claude`, `plans` ) ] ) )
            expect( ran ).toBe( true )
            expect( calls.map( ( [ command ] ) => command ) ).toEqual( [ `python3` ] )
            expect( calls[ 0 ][ 1 ] ).toBe( `-I` )

            const out = join( root, `host`, `h1`, `claude`, `projects` )
            expect( readdirSync( out ) ).toEqual( [ `-work-repo` ] )
            expect( readdirSync( join( out, `-work-repo` ) ).sort() ).toEqual( [ `root-id`, `root-id.jsonl` ] )
            expect( readFileSync( join( out, `-work-repo`, `root-id.jsonl` ), `utf8` ) ).toContain( `user` )
            expect( existsSync( join( out, `-work-repo`, `root-id`, `subagents`, `agent-a.jsonl` ) ) ).toBe( true )

            const index = JSON.parse( readFileSync( join( root, `sessions`, `h1.json` ), `utf8` ) )
            expect( index.transcripts ).toEqual( [ `host/h1/claude/projects` ] )

        } )

        it( `mirrors the Codex root rollout and its descendants by ancestry, not by started_at`, async () => {

            const sessions = join( work, `codex`, `sessions` )
            const rollout = ( day, id, source ) => write(
                join( sessions, `2026`, `11`, day, `rollout-2026-11-${ day }T10-00-00-${ id }.jsonl` ),
                `${ JSON.stringify( { type: `session_meta`, payload: { id, source } } ) }\n`,
            )
            rollout( `07`, `root-id`, `cli` )
            // Current shape, then the flattened one older builds wrote
            rollout( `08`, `child`, { subagent: { thread_spawn: { parent_thread_id: `root-id`, depth: 1 } } } )
            rollout( `09`, `grandchild`, { subagent: { parent_thread_id: `child` } } )
            rollout( `08`, `stranger`, `cli` )
            rollout( `08`, `stranger-child`, { subagent: { thread_spawn: { parent_thread_id: `stranger` } } } )

            // A resume moved started_at past every child; ancestry still finds them
            const record = host_record( `codex`, [ sessions, join( work, `codex` ) ], { started_at: `2026-11-10T00:00:00.000Z` } )
            expect( ( await archive( record ) ).ran ).toBe( true )

            const out = join( root, `host`, `h1`, `codex`, `sessions`, `2026`, `11` )
            const copied = [ `07`, `08`, `09` ].flatMap( day => existsSync( join( out, day ) ) ? readdirSync( join( out, day ) ) : [] )
            expect( copied.map( name => name.replace( /^rollout-[\dT-]{19}-/, `` ) ).sort() ).toEqual( [ `child.jsonl`, `grandchild.jsonl`, `root-id.jsonl` ] )
            expect( JSON.parse( readFileSync( join( root, `sessions`, `h1.json` ), `utf8` ) ).transcripts ).toEqual( [ `host/h1/codex/sessions` ] )

        } )

        it( `skips OpenCode and sessions without a native id`, async () => {

            for( const record of [ host_record( `opencode`, [ work ] ), host_record( `claude`, [ work ], { agent_session_id: null } ) ] ) {
                expect( await archive( record ) ).toEqual( { ran: false, calls: [] } )
            }
            expect( existsSync( root ) ).toBe( false )

        } )

    } )

} )
