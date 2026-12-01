import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { chmodSync, existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, symlinkSync, utimesSync, writeFileSync } from 'node:fs'
import { spawn } from 'node:child_process'
import { randomUUID } from 'node:crypto'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

import {
    cleanup_host_launch, host_entry_alive, release_run_workspace, remove_host_session, stop_host_session, sweep_stale_host_sessions, with_scratch_lock,
} from '../src/runtime/host/teardown.js'
import { HOST_ROOTS, recorded_root, scratch_dir, state_root } from '../src/runtime/host/layout.js'
import { acquire_session_lock } from '../src/sessions/lock.js'
import { create_host_tmp } from '../src/runtime/host/sandbox.js'
import { BABYSIT_DIR } from '../src/utils/paths.js'
import { get_boot_id } from '../src/utils/process_identity.js'
import { MAX_HELPER_GROUPS, next_groups } from '../src/runtime/host/groups.js'

const SCOPE = `tmux-spawn-0b6f1d4e-1c2d-4e5f-8a9b-0c1d2e3f4a5b.scope`
const owned = ( extra = {} ) => ( { version: 1, entry_pid: 4242, pgid: 4242, start_time: `99`, boot_id: `b`, agent_pid: 4243, scope: SCOPE, ...extra } )

// A fake world: which processes are alive, which signals were sent, which systemctl calls ran
const world = ( { alive = true, scope_active = true, survives_term = false } = {} ) => {
    const state = { alive, signals: [], systemctl: [] }
    return {
        state,
        seams: {
            alive: () => state.alive,
            boot_id: () => `b`,
            // The leader's /proc identity: gone once the group died
            identity: () => state.alive ? `99` : null,
            kill: ( pid, signal ) => {
                if( !state.alive ) throw Object.assign( new Error( `ESRCH` ), { code: `ESRCH` } )
                if( signal === 0 ) return
                state.signals.push( [ pid, signal ] )
                if( !survives_term || signal === `SIGKILL` ) state.alive = false
            },
            run_command: async ( command, args ) => {
                state.systemctl.push( args.slice( 1 ).join( ` ` ) )
                if( args[ 1 ] === `is-active` ) return scope_active ? `active\n` : `inactive\n`
                state.alive = false
                return ``
            },
            sleep: async () => {},
        },
    }
}

describe( `stop_host_session`, () => {

    it( `TERMs the live group, then stops a still-active scope`, async () => {
        const { state, seams } = world()
        const result = await stop_host_session( { babysit_id: `a` }, {}, { ...seams, read: () => owned() } )
        expect( state.signals ).toEqual( [ [ -4242, `SIGTERM` ] ] )
        expect( state.systemctl ).toEqual( [ `is-active ${ SCOPE }`, `stop ${ SCOPE }` ] )
        expect( result ).toMatchObject( { signalled: true, scope_stopped: true } )
    } )

    it( `stops a recovered session's own babysit-host scope, never a foreign unit`, async () => {
        const recovered = `babysit-host-abc-1f2e.scope`
        const { state, seams } = world( { alive: false } )
        await stop_host_session( { babysit_id: `a` }, {}, { ...seams, read: () => owned( { scope: recovered } ) } )
        expect( state.systemctl ).toEqual( [ `is-active ${ recovered }`, `stop ${ recovered }` ] )
        const foreign = world( { alive: false } )
        await stop_host_session( { babysit_id: `a` }, {}, { ...foreign.seams, read: () => owned( { scope: `ssh.service` } ) } )
        expect( foreign.state.systemctl ).toEqual( [] )
    } )

    it( `talks to the user manager with the resolved bus env (boot-recovered monitors lack it)`, async () => {
        const { seams } = world( { alive: false } )
        const envs = []
        const run_command = async ( command, args, options ) => {
            envs.push( options?.env )
            return seams.run_command( command, args )
        }
        const bus = { XDG_RUNTIME_DIR: `/run/user/1000`, DBUS_SESSION_BUS_ADDRESS: `unix:path=/run/user/1000/bus` }
        await stop_host_session( { babysit_id: `a` }, {}, { ...seams, run_command, read: () => owned(), manager_env: () => bus } )
        expect( envs ).toEqual( [ bus, bus ] )
    } )

    it( `stops the scope even after the entry died (normal exit with stragglers)`, async () => {
        const { state, seams } = world( { alive: false } )
        await stop_host_session( { babysit_id: `a` }, {}, { ...seams, read: () => owned() } )
        expect( state.signals ).toEqual( [] )
        expect( state.systemctl ).toEqual( [ `is-active ${ SCOPE }`, `stop ${ SCOPE }` ] )
    } )

    it( `sends no signal when the pid identity does not match (reused pid)`, async () => {
        const { state, seams } = world()
        const read = () => owned( { scope: null } )
        await stop_host_session( { babysit_id: `a` }, {}, { ...seams, read, identity: () => `other` } )
        expect( state.signals ).toEqual( [] )
        await stop_host_session( { babysit_id: `a` }, {}, { ...seams, read, boot_id: () => `rebooted` } )
        expect( state.signals ).toEqual( [] )
    } )

    it( `still signals the group once the leader is gone`, async () => {
        const { state, seams } = world( { survives_term: true } )
        await stop_host_session( { babysit_id: `a` }, { grace_ms: 300 }, { ...seams, read: () => owned( { scope: null } ), identity: () => null } )
        expect( state.signals ).toEqual( [ [ -4242, `SIGTERM` ], [ -4242, `SIGKILL` ] ] )
    } )

    it( `kills a TERM-resistant child left in the group after its leader exited (real processes)`, async () => {
        // Leader prints the child's pid and exits; the child ignores TERM and stays in the group
        const leader = spawn( `sh`, [ `-c`, `(trap "" TERM; exec sleep 60) & echo $!` ], { detached: true, stdio: [ `ignore`, `pipe`, `ignore` ] } )
        let out = ``
        leader.stdout.on( `data`, chunk => out += chunk )
        await new Promise( resolve => leader.on( `exit`, resolve ) )
        const child = Number( out.trim() )
        const exists = pid => {
            try {
                return !/^\S+ \(.*\) Z/.test( readFileSync( `/proc/${ pid }/stat`, `utf8` ) )
            } catch {
                return false
            }
        }
        try {
            expect( exists( child ) ).toBe( true )
            const record = { version: 1, entry_pid: leader.pid, pgid: leader.pid, start_time: `gone`, boot_id: get_boot_id(), scope: null }
            const result = await stop_host_session( { babysit_id: `a` }, { grace_ms: 300 }, { read: () => record } )
            expect( result.signalled ).toBe( true )
            for( let waited = 0; exists( child ) && waited < 2_000; waited += 50 ) await new Promise( resolve => setTimeout( resolve, 50 ) )
            expect( exists( child ) ).toBe( false )
        } finally {
            try {
                process.kill( child, `SIGKILL` )
            } catch {}
        }
    } )

    it( `falls back to KILL on the group without a scope`, async () => {
        const { state, seams } = world( { survives_term: true } )
        await stop_host_session( { babysit_id: `a` }, { grace_ms: 300 }, { ...seams, read: () => owned( { scope: null } ) } )
        expect( state.signals ).toEqual( [ [ -4242, `SIGTERM` ], [ -4242, `SIGKILL` ] ] )
        expect( state.systemctl ).toEqual( [] )
    } )

    it( `signals the pid alone when the entry does not lead its group`, async () => {
        const { state, seams } = world()
        await stop_host_session( { babysit_id: `a` }, {}, { ...seams, read: () => owned( { pgid: 1, scope: null } ) } )
        expect( state.signals ).toEqual( [ [ 4242, `SIGTERM` ] ] )
    } )

    it( `signals recorded detached groups with the entry group, only on identity match`, async () => {
        const { state, seams } = world( { survives_term: true } )
        const groups = [
            { role: `codex-app-server`, pgid: 5000, start_time: `50` },
            { role: `codex-completion-helper`, pgid: 6000, start_time: `60` },
            { role: `codex-completion-helper`, pgid: 7000, start_time: `70` },
        ]
        // 5000 matches, 6000's leader is gone (members may live), 7000's pid was reused
        const leaders = { 4242: `99`, 5000: `50`, 6000: null, 7000: `other` }
        const kill = ( pid, signal ) => {
            if( signal !== 0 ) state.signals.push( [ pid, signal ] )
        }
        await stop_host_session( { babysit_id: `a` }, { grace_ms: 300 }, { ...seams, kill, read: () => owned( { scope: null, groups } ), identity: pid => leaders[ pid ] } )
        expect( state.signals ).toEqual( [
            [ -4242, `SIGTERM` ], [ -5000, `SIGTERM` ], [ -6000, `SIGTERM` ],
            [ -4242, `SIGKILL` ], [ -5000, `SIGKILL` ], [ -6000, `SIGKILL` ],
        ] )
    } )

    it( `reaches escaped groups without a scope, never across a reboot`, async () => {
        const { state, seams } = world()
        const groups = [ { role: `codex-app-server`, pgid: 5000, start_time: `50` } ]
        const kill = ( pid, signal ) => {
            if( signal !== 0 ) state.signals.push( [ pid, signal ] )
            else throw new Error( `ESRCH` )
        }
        // Entry already gone (normal exit), app-server escaped the pane group
        const identity = pid => ( { 5000: `50` } )[ pid ] || null
        const result = await stop_host_session( { babysit_id: `a` }, {}, { ...seams, kill, identity, read: () => owned( { scope: null, start_time: `99`, groups } ) } )
        expect( state.signals ).toContainEqual( [ -5000, `SIGTERM` ] )
        expect( state.signals ).toContainEqual( [ -5000, `SIGKILL` ] )
        expect( result.signalled ).toBe( true )

        state.signals.length = 0
        await stop_host_session( { babysit_id: `a` }, {}, { ...seams, kill, identity, boot_id: () => `rebooted`, read: () => owned( { scope: null, groups } ) } )
        expect( state.signals ).toEqual( [] )
    } )

    it( `is a no-op without an ownership record`, async () => {
        const { state, seams } = world()
        expect( await stop_host_session( { babysit_id: `a` }, {}, { ...seams, read: () => null } ) ).toEqual( { signalled: false, scope: null, scope_stopped: false } )
        expect( state.signals.length + state.systemctl.length ).toBe( 0 )
    } )

} )

describe( `host_entry_alive`, () => {

    it( `requires the same boot and start time`, () => {
        const same = { boot_id: () => `b`, identity: () => `99` }
        expect( host_entry_alive( owned(), same ) ).toBe( true )
        expect( host_entry_alive( owned(), { ...same, boot_id: () => `rebooted` } ) ).toBe( false )
        expect( host_entry_alive( owned(), { ...same, identity: () => null } ) ).toBe( false )
        expect( host_entry_alive( null, same ) ).toBe( false )
    } )

} )

describe( `host session files`, () => {

    let root
    let roots
    const id = `20261201-120000-abcdef123456`
    const session = () => ( { babysit_id: id, runtime: `host`, completion_capture: { launch_id: randomUUID() }, control_id: randomUUID() } )
    const populate = record => {
        const dir = join( roots.sessions, id )
        mkdirSync( join( dir, `receipts` ), { recursive: true, mode: 0o700 } )
        for( const name of [ `launch.json`, `account.env`, `owned.json`, `initial_prompt.txt` ] ) writeFileSync( join( dir, name ), `x`, { mode: 0o600 } )
        writeFileSync( join( dir, `receipts`, `l.exit.json` ), `{}` )
        mkdirSync( join( roots.run, id, `bin` ), { recursive: true } )
        mkdirSync( `/tmp/.babysit-completion-${ record.completion_capture.launch_id }`, { mode: 0o700 } )
        mkdirSync( `/tmp/.babysit-control-${ record.control_id }`, { mode: 0o700 } )
        return dir
    }

    beforeEach( () => {
        root = mkdtempSync( join( tmpdir(), `babysit-host-teardown-` ) )
        roots = { sessions: join( root, `sessions` ), run: join( root, `run` ) }
    } )
    afterEach( () => rmSync( root, { recursive: true, force: true } ) )

    it( `session end removes secrets, run dir and /tmp dirs, keeping recovery evidence`, () => {
        const record = session()
        const dir = populate( record )
        cleanup_host_launch( record, roots )
        expect( readdirSync( dir ).sort() ).toEqual( [ `initial_prompt.txt`, `owned.json`, `receipts` ] )
        expect( existsSync( join( roots.run, id ) ) ).toBe( false )
        expect( existsSync( `/tmp/.babysit-completion-${ record.completion_capture.launch_id }` ) ).toBe( false )
        expect( existsSync( `/tmp/.babysit-control-${ record.control_id }` ) ).toBe( false )
    } )

    it( `session end removes restricted Claude's short private TMPDIR`, () => {
        const tmp = create_host_tmp()
        const record = { ...session(), host_launch: { version: 1, tmp } }
        populate( record )
        cleanup_host_launch( record, roots )
        expect( existsSync( tmp ) ).toBe( false )
    } )

    it( `a user close removes everything`, () => {
        const record = session()
        populate( record )
        remove_host_session( record, roots )
        expect( existsSync( join( roots.sessions, id ) ) ).toBe( false )
    } )

    it( `the sweep cleans dead launches, skips live ones, Docker records and foreign dirs`, async () => {
        const record = session()
        const dir = populate( record )
        mkdirSync( join( roots.sessions, `.locks` ), { recursive: true } )
        mkdirSync( join( roots.sessions, `orphan-1` ) )
        writeFileSync( join( roots.sessions, `orphan-1`, `account.env` ), `x` )
        mkdirSync( join( roots.sessions, `foreign-1` ) )
        writeFileSync( join( roots.sessions, `foreign-1`, `notes.txt` ), `x` )
        const records = { [ id ]: record }
        const stopped = []
        const sweep = alive => sweep_stale_host_sessions( { roots, load: name => records[ name ] || null, owner_alive: () => alive, entry_alive: () => false, stop: async ( { babysit_id } ) => stopped.push( babysit_id ) } )

        expect( await sweep( true ) ).toEqual( [ `orphan-1` ] )
        expect( existsSync( join( dir, `account.env` ) ) ).toBe( true )

        expect( await sweep( false ) ).toEqual( [ id ] )
        expect( stopped ).toEqual( [ `orphan-1`, id ] )
        expect( readdirSync( dir ).sort() ).toEqual( [ `initial_prompt.txt`, `owned.json`, `receipts` ] )
        expect( existsSync( join( roots.sessions, `foreign-1` ) ) ).toBe( true )
        expect( existsSync( join( roots.sessions, `.locks` ) ) ).toBe( true )

        // A crash mid-write strands write_private_file temporaries: secrets too
        writeFileSync( join( dir, `account.env.123.tmp` ), `x` )
        writeFileSync( join( dir, `launch.json.123.tmp` ), `x` )
        expect( await sweep( false ) ).toEqual( [ id ] )
        expect( readdirSync( dir ).sort() ).toEqual( [ `initial_prompt.txt`, `owned.json`, `receipts` ] )
        mkdirSync( join( roots.sessions, `orphan-2` ) )
        writeFileSync( join( roots.sessions, `orphan-2`, `launch.json.9.tmp` ), `x` )
        expect( await sweep( false ) ).toEqual( [ `orphan-2` ] )
        expect( existsSync( join( roots.sessions, `orphan-2` ) ) ).toBe( false )

        // Nothing left to clean: not reported again, not stopped again; a Docker record is never touched
        stopped.length = 0
        expect( await sweep( false ) ).toEqual( [] )
        expect( stopped ).toEqual( [] )
        records[ id ] = { ...record, runtime: undefined }
        writeFileSync( join( dir, `account.env` ), `x` )
        expect( await sweep( false ) ).toEqual( [] )
    } )

    it( `an unreadable (chmod 000) dir in the temp root is still removed, and so is the rest`, () => {
        const tmp = create_host_tmp()
        mkdirSync( join( tmp, `locked`, `deep` ), { recursive: true } )
        writeFileSync( join( tmp, `locked`, `deep`, `f` ), `x` )
        chmodSync( join( tmp, `locked` ), 0o000 )
        const record = { ...session(), host_launch: { version: 1, tmp } }
        const dir = populate( record )
        cleanup_host_launch( record, roots )
        expect( existsSync( tmp ) ).toBe( false )
        expect( existsSync( join( roots.run, id ) ) ).toBe( false )
        expect( existsSync( join( dir, `account.env` ) ) ).toBe( false )
        expect( existsSync( `/tmp/.babysit-control-${ record.control_id }` ) ).toBe( false )
    } )

    it( `a linked sessions base never loses files, even when the run root is safe`, async () => {
        // ~/.babysit → victim: victim/sessions/<id>/account.env must survive
        const victim = join( root, `victim` )
        mkdirSync( join( victim, `sessions`, id ), { recursive: true, mode: 0o700 } )
        writeFileSync( join( victim, `sessions`, id, `account.env` ), `keep` )
        symlinkSync( victim, join( root, `home` ) )
        const linked = { sessions: join( root, `home`, `sessions` ), run: roots.run }
        mkdirSync( join( roots.run, id ), { recursive: true } )
        const record = session()

        cleanup_host_launch( record, linked )
        remove_host_session( record, linked )
        await sweep_stale_host_sessions( { roots: linked, load: () => record, owner_alive: () => false, entry_alive: () => false, stop: async () => {} } )
        expect( readFileSync( join( victim, `sessions`, id, `account.env` ), `utf8` ) ).toBe( `keep` )
    } )

    it( `the sweep stops a crashed session's groups and scope before deleting its files`, async () => {
        const record = session()
        const dir = populate( record )
        const order = []
        await sweep_stale_host_sessions( {
            roots, load: () => record, owner_alive: () => false, entry_alive: () => false,
            stop: async ( { babysit_id }, options, { read } ) => order.push( [ babysit_id, existsSync( join( dir, `account.env` ) ), typeof read ] ),
        } )
        expect( order ).toEqual( [ [ id, true, `function` ] ] )
        expect( existsSync( join( dir, `account.env` ) ) ).toBe( false )
    } )

} )

describe( `host layout`, () => {

    it( `run and scratch roots live in the XDG state dir, outside the babysit dir; P1 run dirs are legacy`, () => {
        expect( state_root( { HOME: `/h` } ) ).toBe( `/h/.local/state/babysit` )
        expect( state_root( { HOME: `/h`, XDG_STATE_HOME: `/x` } ) ).toBe( `/x/babysit` )
        expect( state_root( { HOME: `/h`, XDG_STATE_HOME: `relative` } ) ).toBe( `/h/.local/state/babysit` )
        expect( HOST_ROOTS.run ).toBe( join( state_root(), `run` ) )
        expect( HOST_ROOTS.scratch ).toBe( join( state_root(), `sandboxes` ) )
        expect( HOST_ROOTS.legacy_run ).toBe( join( BABYSIT_DIR, `run` ) )
        expect( HOST_ROOTS.run.startsWith( `${ BABYSIT_DIR }/` ) ).toBe( false )
        expect( scratch_dir( `t-1`, { scratch: `/s` } ) ).toBe( `/s/t-1` )
        expect( () => scratch_dir( `../x`, { scratch: `/s` } ) ).toThrow( /Invalid host session id/ )
    } )

} )

describe( `host scratch dirs`, () => {

    let root
    let roots
    const thread = `20261130-090000-0123456789ab`
    const path = () => join( roots.scratch, thread )
    const record = ( id, extra = {} ) => ( { babysit_id: id, runtime: `host`, run_workspace: path(), modifiers: [ `host`, `mudbox` ], status: `exited`, ...extra } )
    const make = () => {
        mkdirSync( join( path(), `.claude` ), { recursive: true, mode: 0o700 } )
        writeFileSync( join( path(), `work.txt` ), `x` )
    }

    beforeEach( () => {
        root = mkdtempSync( join( tmpdir(), `babysit-host-scratch-` ) )
        roots = { sessions: join( root, `sessions` ), run: join( root, `state`, `run` ), scratch: join( root, `state`, `sandboxes` ), legacy_run: join( root, `run` ) }
    } )
    afterEach( () => rmSync( root, { recursive: true, force: true } ) )

    it( `close releases the scratch unless another record still needs it`, () => {
        make()
        const mine = record( `a-1` )
        const dead = () => false
        // A restart's new launch (same thread) is preparing: keep
        expect( release_run_workspace( mine, roots, { list: () => [ mine, record( `a-2`, { status: `preparing` } ) ], live: dead } ) ).toBe( false )
        // A recoverable mudbox (expected open): keep
        expect( release_run_workspace( mine, roots, { list: () => [ record( `a-2`, { expected_open: true } ) ], live: dead } ) ).toBe( false )
        expect( existsSync( path() ) ).toBe( true )
        // A dead launch recovery superseded, left `active`: doesn't hold it (chonki p3e2e)
        expect( release_run_workspace( mine, roots, { list: () => [ mine, record( `a-0`, { status: `active`, superseded_by: `a-1` } ) ], live: dead } ) ).toBe( true )
        expect( existsSync( path() ) ).toBe( false )
        make()
        // Only this record: gone
        expect( release_run_workspace( mine, roots, { list: () => [ mine ], live: dead } ) ).toBe( true )
        expect( existsSync( path() ) ).toBe( false )
    } )

    it( `never removes a path that is not exactly a scratch dir we own`, () => {
        const victim = join( root, `project` )
        mkdirSync( victim )
        writeFileSync( join( victim, `keep` ), `x` )
        const seams = { list: () => [], live: () => false }
        for( const run_workspace of [ victim, `${ roots.scratch }/../project`, roots.scratch, `relative/${ thread }`, null ] ) {
            expect( release_run_workspace( { babysit_id: `a-1`, run_workspace }, roots, seams ) ).toBe( false )
        }
        // A planted link in the scratch root is not followed
        mkdirSync( roots.scratch, { recursive: true } )
        symlinkSync( victim, path() )
        expect( release_run_workspace( record( `a-1` ), roots, seams ) ).toBe( false )
        expect( existsSync( join( victim, `keep` ) ) ).toBe( true )
    } )

    it( `session end: a sandbox's scratch goes, a mudbox's stays until close`, () => {
        make()
        const seams = { list: () => [], live: () => false }
        cleanup_host_launch( record( `a-1` ), roots, seams )
        expect( existsSync( path() ) ).toBe( true )
        remove_host_session( record( `a-1` ), roots, seams )
        expect( existsSync( path() ) ).toBe( false )

        make()
        cleanup_host_launch( record( `a-1`, { modifiers: [ `host`, `sandbox` ] } ), roots, seams )
        expect( existsSync( path() ) ).toBe( false )
    } )

    it( `the sweep removes scratch no record needs and P1 run dirs of dead launches`, async () => {
        make()
        const records = []
        const sweep = ( alive = () => false ) => sweep_stale_host_sessions( { roots, load: id => records.find( r => r.babysit_id === id ) || null, list: () => records, owner_alive: alive, entry_alive: () => false, stop: async () => {}, min_scratch_age_ms: 0 } )

        // A live sandbox keeps it; a dead one doesn't (sandboxes are never resumed)
        records.push( record( `a-1`, { modifiers: [ `host`, `sandbox` ], status: `active`, expected_open: true } ) )
        expect( await sweep( () => true ) ).toEqual( [] )
        expect( existsSync( path() ) ).toBe( true )

        // A dead mudbox that may be recovered keeps it
        records[ 0 ] = record( `a-1`, { status: `active`, expected_open: true } )
        expect( await sweep() ).toEqual( [] )
        expect( existsSync( path() ) ).toBe( true )

        records[ 0 ] = record( `a-1`, { modifiers: [ `host`, `sandbox` ], status: `active`, expected_open: true } )
        expect( await sweep() ).toEqual( [ `scratch:${ thread }` ] )
        expect( existsSync( path() ) ).toBe( false )

        // Record-less scratch and a P1 run dir (~/.babysit/run/<id>) of a dead launch
        make()
        records.length = 0
        records.push( { babysit_id: `p1-1`, runtime: `host`, status: `exited` } )
        mkdirSync( join( roots.legacy_run, `p1-1`, `bin` ), { recursive: true } )
        mkdirSync( join( roots.legacy_run, `p1-2`, `bin` ), { recursive: true } )
        expect( ( await sweep() ).sort() ).toEqual( [ `p1-1`, `p1-2`, `scratch:${ thread }` ] )
        expect( readdirSync( roots.legacy_run ) ).toEqual( [] )
        expect( existsSync( path() ) ).toBe( false )

        // A still-running P1 launch keeps its run dir
        mkdirSync( join( roots.legacy_run, `p1-1`, `bin` ), { recursive: true } )
        expect( await sweep( () => true ) ).toEqual( [] )
        expect( existsSync( join( roots.legacy_run, `p1-1` ) ) ).toBe( true )
    } )

    it( `a symlinked <state>/babysit base is never traversed or deleted below`, async () => {
        // <state>/babysit → victim: victim/run/<id> and victim/sandboxes/<thread> stay
        const victim = join( root, `victim` )
        mkdirSync( join( victim, `run`, `a-1` ), { recursive: true, mode: 0o700 } )
        mkdirSync( join( victim, `sandboxes`, thread ), { recursive: true, mode: 0o700 } )
        mkdirSync( join( root, `xdg` ) )
        symlinkSync( victim, join( root, `xdg`, `babysit` ) )
        const linked = { ...roots, run: join( root, `xdg`, `babysit`, `run` ), scratch: join( root, `xdg`, `babysit`, `sandboxes` ) }

        const cleaned = await sweep_stale_host_sessions( { roots: linked, load: () => null, list: () => [], owner_alive: () => false, entry_alive: () => false, stop: async () => {}, min_scratch_age_ms: 0 } )
        expect( cleaned ).toEqual( [] )
        expect( existsSync( join( victim, `run`, `a-1` ) ) ).toBe( true )
        expect( existsSync( join( victim, `sandboxes`, thread ) ) ).toBe( true )
        // A recorded root through the link is not trusted either
        expect( recorded_root( join( linked.scratch, thread ), `sandboxes` ) ).toBeNull()
    } )

    it( `scratch deletion holds the scratch lock: a launcher is held off, a held lock spares the dir`, async () => {
        make()
        const records = []
        const sweep = list => sweep_stale_host_sessions( { roots, load: () => null, list, owner_alive: () => false, entry_alive: () => false, stop: async () => {}, min_scratch_age_ms: 0 } )

        // A launch preparing this thread holds the lock: the sweep keeps the dir
        const release = acquire_session_lock( thread, { directory: roots.sessions, namespace: `scratch` } )
        try {
            expect( await sweep( () => records ) ).toEqual( [] )
        } finally {
            release()
        }
        expect( existsSync( path() ) ).toBe( true )

        // The records are re-read under the lock: a launcher (fresh_scratch) can't take it meanwhile
        const attempts = []
        const contended = () => {
            try {
                with_scratch_lock( path(), roots, () => attempts.push( `acquired` ) )
            } catch ( error ) {
                attempts.push( error.code )
            }
            return records
        }
        expect( await sweep( contended ) ).toEqual( [ `scratch:${ thread }` ] )
        expect( attempts ).toEqual( [ `BABYSIT_SESSION_LOCKED` ] )
    } )

    it( `superseded and closed records no longer pin a scratch`, () => {
        make()
        const mine = record( `a-2` )
        const dead = () => false
        // Recovery replaced a-1; its crashed `active` status is stale
        expect( release_run_workspace( mine, roots, { list: () => [ mine, record( `a-1`, { status: `active`, expected_open: true, superseded_by: `a-2` } ) ], live: dead } ) ).toBe( true )
        make()
        expect( release_run_workspace( mine, roots, { list: () => [ mine, record( `a-1`, { status: `closed` } ) ], live: dead } ) ).toBe( true )
        // A superseded launch whose processes still run keeps it
        make()
        expect( release_run_workspace( mine, roots, { list: () => [ mine, record( `a-1`, { superseded_by: `a-2` } ) ], live: () => true } ) ).toBe( false )
    } )

    it( `the sweep re-reads records right before removing scratch (a launch started meanwhile)`, async () => {
        // a-1: a dead sandbox whose cleanup reads the records first
        const other = join( roots.scratch, `20261130-090000-ffffffffffff` )
        mkdirSync( other, { recursive: true } )
        mkdirSync( join( roots.sessions, `a-1` ), { recursive: true } )
        writeFileSync( join( roots.sessions, `a-1`, `account.env` ), `x` )
        const records = [ record( `a-1`, { modifiers: [ `host`, `sandbox` ], run_workspace: other } ) ]
        // z-1: a record-less run dir; its awaited stop is when b-1 launches on the thread's scratch
        mkdirSync( join( roots.run, `z-1` ), { recursive: true } )
        make()
        let stops = 0
        const stop = async () => {
            if( ++stops === 2 ) records.push( record( `b-1`, { status: `preparing` } ) )
        }
        const cleaned = await sweep_stale_host_sessions( {
            roots, load: id => records.find( r => r.babysit_id === id ) || null, list: () => [ ...records ],
            owner_alive: () => false, entry_alive: () => false, stop, min_scratch_age_ms: 0,
        } )
        expect( cleaned.sort() ).toEqual( [ `a-1`, `z-1` ] )
        expect( existsSync( other ) ).toBe( false )
        expect( existsSync( join( path(), `work.txt` ) ) ).toBe( true )
    } )

    it( `the sweep spares scratch a launch may be creating (younger than 10 minutes)`, async () => {
        make()
        const sweep = () => sweep_stale_host_sessions( { roots, load: () => null, list: () => [], owner_alive: () => false, entry_alive: () => false, stop: async () => {} } )
        expect( await sweep() ).toEqual( [] )
        expect( existsSync( path() ) ).toBe( true )
        const old = new Date( Date.now() - 11 * 60_000 )
        utimesSync( path(), old, old )
        expect( await sweep() ).toEqual( [ `scratch:${ thread }` ] )
    } )

    it( `the sweep never follows a linked or shared root`, async () => {
        const victim = join( root, `victim` )
        mkdirSync( join( victim, `x-1` ), { recursive: true } )
        writeFileSync( join( victim, `x-1`, `launch.json` ), `x` )
        mkdirSync( join( root, `state` ), { recursive: true } )
        symlinkSync( victim, roots.run )
        symlinkSync( victim, roots.scratch )
        const sweep = () => sweep_stale_host_sessions( { roots, load: () => null, list: () => [], owner_alive: () => false, entry_alive: () => false, stop: async () => {}, min_scratch_age_ms: 0 } )
        expect( await sweep() ).toEqual( [] )
        expect( existsSync( join( victim, `x-1`, `launch.json` ) ) ).toBe( true )

        // A world-writable real root is skipped too
        rmSync( roots.scratch )
        make()
        chmodSync( roots.scratch, 0o777 )
        expect( await sweep() ).toEqual( [] )
        expect( existsSync( path() ) ).toBe( true )
    } )

    it( `cleanup uses the launch's recorded roots (closed from another XDG_STATE_HOME)`, () => {
        const state = join( root, `elsewhere`, `babysit` )
        const run_dir = join( state, `run`, `a-1` )
        const scratch = join( state, `sandboxes`, thread )
        mkdirSync( run_dir, { recursive: true, mode: 0o700 } )
        mkdirSync( scratch, { recursive: true, mode: 0o700 } )
        const sandbox = { ...record( `a-1`, { modifiers: [ `host`, `sandbox` ] } ), run_workspace: scratch, host_launch: { roots: { run: run_dir, scratch } } }
        cleanup_host_launch( sandbox, roots, { list: () => [], live: () => false } )
        expect( existsSync( run_dir ) ).toBe( false )
        expect( existsSync( scratch ) ).toBe( false )

        // A recorded path off babysit's shape, or under a linked root, is ignored
        const odd = join( root, `odd`, `run`, `a-1` )
        mkdirSync( odd, { recursive: true } )
        cleanup_host_launch( { babysit_id: `a-1`, host_launch: { roots: { run: odd } } }, roots )
        expect( existsSync( odd ) ).toBe( true )
        const linked = join( root, `linked`, `babysit` )
        mkdirSync( join( root, `target`, `a-1` ), { recursive: true } )
        mkdirSync( linked, { recursive: true } )
        symlinkSync( join( root, `target` ), join( linked, `run` ) )
        cleanup_host_launch( { babysit_id: `a-1`, host_launch: { roots: { run: join( linked, `run`, `a-1` ) } } }, roots )
        expect( existsSync( join( root, `target`, `a-1` ) ) ).toBe( true )
    } )

} )

describe( `next_groups`, () => {

    const seams = ( { members = [], leaders = {} } = {} ) => ( {
        kill: pid => {
            if( !members.includes( -pid ) ) throw new Error( `ESRCH` )
        },
        identity: pid => leaders[ pid ] ?? null,
        boot_id: () => `b`,
    } )

    it( `appends the spawned group, dropping ended and reused ones`, () => {
        const groups = [
            { role: `codex-app-server`, pgid: 10, start_time: `1` },
            { role: `codex-completion-helper`, pgid: 11, start_time: `2` },
            { role: `codex-completion-helper`, pgid: 12, start_time: `3` },
        ]
        // 11 has no members left; 12's leader pid now belongs to someone else
        const next = next_groups( groups, { role: `codex-completion-helper`, pid: 13, pgid: 13, start_time: `4` }, seams( { members: [ 10, 12 ], leaders: { 10: `1`, 12: `other` } } ) )
        expect( next.map( group => group.pgid ) ).toEqual( [ 10, 13 ] )
        expect( next[ 1 ] ).toEqual( { role: `codex-completion-helper`, pgid: 13, start_time: `4` } )
    } )

    it( `keeps every app-server and only the newest helpers`, () => {
        const helpers = Array.from( { length: MAX_HELPER_GROUPS + 5 }, ( _, index ) => ( { role: `codex-completion-helper`, pgid: 100 + index, start_time: `t` } ) )
        const groups = [ { role: `codex-app-server`, pgid: 10, start_time: `1` }, ...helpers ]
        const members = groups.map( group => group.pgid )
        const next = next_groups( groups, { role: `codex-completion-helper`, pgid: 999, start_time: `t` }, seams( { members } ) )
        expect( next.length ).toBe( MAX_HELPER_GROUPS + 1 )
        expect( next[ 0 ].role ).toBe( `codex-app-server` )
        expect( next.at( -1 ).pgid ).toBe( 999 )
    } )

} )
