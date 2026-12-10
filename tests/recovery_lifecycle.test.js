import { describe, it, expect } from 'bun:test'
import { mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir, hostname } from 'os'
import { join } from 'path'
import { parse_args } from '../src/cli/parse.js'
import { close_session, recover_session, recovery_blocker } from '../src/cli/recover.js'
import { continuation_awaits_person, continue_recovered_session } from '../src/sessions/continuation.js'
import { get_boot_id } from '../src/sessions/lock.js'
import { workspace_config_hash } from '../src/sessions/recovery.js'
import { carry_initial_prompt, defer_initial_prompt, initial_prompt_path } from '../src/sessions/initial_prompt.js'
import { load_session, save_session } from '../src/sessions/store.js'

const fixture = () => {
    const workspace = mkdtempSync( join( tmpdir(), `babysit-recover-policy-` ) )
    writeFileSync( join( workspace, `babysit.yaml` ), `config: {}\nbabysit: []\n` )
    const session = {
        babysit_id: `launch`, agent: `codex`, pwd: workspace, host: hostname(),
        recovery_version: 1, expected_open: true, agent_session_id: `native-id`, agent_session_id_source: `structured`,
        boot_id: get_boot_id(), docker_id: `daemon`, tmux_session: `pane`, pane_id: `%1`,
        monitor_token: `token`, container_id: `container`, image_id: `sha256:${ `a`.repeat( 64 ) }`,
        launch_spec: { args: [ `--model`, `model` ], config_hash: workspace_config_hash( workspace ) },
    }
    const calls = []
    const dependencies = {
        load: () => session,
        update: ( id, fields ) => {
            const changes = typeof fields === `function` ? fields( session ) : fields
            if( !changes ) return null
            calls.push( [ `update`, changes ] )
            return Object.assign( session, changes )
        },
        lock: () => { calls.push( [ `lock` ] ); return () => calls.push( [ `unlock` ] ) },
        sessions: async () => [],
        pane: async () => ( { pane_id: `%1` } ),
        inspect: async () => null,
        monitor_alive: () => false,
        identity: async () => ( { docker_id: `daemon` } ),
        verify: async () => calls.push( [ `verify` ] ),
        durable_identity: async () => null,
        durable_exit: async () => null,
        reconcile: async () => calls.push( [ `reconcile` ] ),
        start: async cmd => { calls.push( [ `start`, cmd ] ); return { babysit_id: `new` } },
        spawn_monitor: async () => { calls.push( [ `monitor` ] ); return 123 },
        wait_continuation: async () => ( { continuation: `sent` } ),
    }
    return { session, dependencies, calls, dispose: () => rmSync( workspace, { recursive: true, force: true } ) }
}

describe( `recovery command contract`, () => {
    it( `separates manual recovery from boot setup and rejects ambiguous options`, () => {
        expect( parse_args( [ `recover` ] ).verb ).toBe( `recover` )
        expect( parse_args( [ `recover`, `init` ] ).recover_verb ).toBe( `init` )
        expect( parse_args( [ `recover`, `id`, `--no-continue`, `--json` ] ).flags.no_continue ).toBe( true )
        expect( parse_args( [ `recover`, `--dry-run`, `id` ] ).session_id ).toBe( `id` )
        expect( () => parse_args( [ `recover`, `init`, `--no-continue` ] ) ).toThrow()
        expect( () => parse_args( [ `recover`, `--shutdown`, `id` ] ) ).toThrow()
        expect( () => parse_args( [ `close` ] ) ).toThrow()
    } )

    it( `dry-run verifies exact history but never launches, updates or reconciles`, async () => {
        const f = fixture()
        try {
            expect( ( await recover_session( f.session, { dry_run: true }, f.dependencies ) ).status ).toBe( `recoverable` )
            expect( f.calls.map( call => call[0] ) ).toEqual( [ `lock`, `verify`, `unlock` ] )
        } finally { f.dispose() }
    } )

    it( `a Docker replay carries an undelivered initial prompt (a slow start parked it) to the replacement`, async () => {
        const f = fixture()
        try {
            f.session.initial_prompt_state = `pending`
            f.dependencies.carry_prompt = ( from, to, state ) => f.calls.push( [ `carry_prompt`, from, to, state ] )
            expect( ( await recover_session( f.session, {}, f.dependencies ) ).status ).toBe( `recovered` )
            expect( f.calls.filter( call => call[0] === `carry_prompt` ) ).toEqual( [ [ `carry_prompt`, f.session.babysit_id, `new`, `pending` ] ] )
        } finally { f.dispose() }
    } )

    it( `repairs a surviving agent without replaying or sending continuation`, async () => {
        const f = fixture()
        try {
            f.dependencies.sessions = async () => [ { name: `pane` } ]
            f.dependencies.inspect = async () => `running`
            expect( ( await recover_session( f.session, {}, f.dependencies ) ).status ).toBe( `repaired` )
            expect( f.calls.some( call => [ `start`, `reconcile`, `verify` ].includes( call[0] ) ) ).toBe( false )
            expect( f.calls.filter( call => call[0] === `monitor` ) ).toHaveLength( 1 )
        } finally { f.dispose() }
    } )

    it( `fails closed on Docker or pane identity uncertainty`, async () => {
        const f = fixture()
        try {
            f.dependencies.identity = async () => ( { docker_id: `different` } )
            await expect( recover_session( f.session, {}, f.dependencies ) ).rejects.toThrow( `Docker daemon differs` )
            f.dependencies.identity = async () => ( { docker_id: `daemon` } )
            f.dependencies.sessions = async () => [ { name: `pane` } ]
            f.dependencies.pane = async () => ( { pane_id: `%2` } )
            await expect( recover_session( f.session, {}, f.dependencies ) ).rejects.toThrow( `Tmux launch identity differs` )
            expect( f.calls.filter( call => call[0] === `unlock` ) ).toHaveLength( 2 )
        } finally { f.dispose() }
    } )

    it( `trusts a mismatched daemon ID when the launch's container is on this daemon`, async () => {
        const f = fixture()
        try {
            f.dependencies.identity = async () => ( { docker_id: `fresh` } )
            // The container survives until reconcile clears it for the relaunch
            let removed = false
            f.dependencies.inspect = async container => container === `container` && !removed ? `exited` : null
            f.dependencies.reconcile = async () => { removed = true }

            // Dry-run sees it as recoverable but leaves the record alone
            expect( ( await recover_session( f.session, { dry_run: true }, f.dependencies ) ).status ).toBe( `recoverable` )
            expect( f.calls.some( call => call[0] === `update` && call[1].docker_id ) ).toBe( false )

            // A real run repairs the saved ID
            expect( ( await recover_session( f.session, {}, f.dependencies ) ).status ).toBe( `recovered` )
            expect( f.calls ).toContainEqual( [ `update`, { docker_id: `fresh` } ] )
        } finally { f.dispose() }
    } )

    it( `preserves uncertainty after a crash while sending`, async () => {
        const f = fixture()
        try {
            f.session.continuation = `sending`
            expect( ( await recover_session( f.session, {}, f.dependencies ) ).status ).toBe( `blocked` )
            expect( f.calls.some( call => call[0] === `start` ) ).toBe( false )
            expect( ( await recover_session( f.session, { no_continue: true }, f.dependencies ) ).status ).toBe( `recovered` )
            const launch = f.calls.find( call => call[0] === `start` )[1]
            expect( launch.no_continue ).toBe( true )
            expect( launch.session_id ).toBe( `native-id` )
            expect( launch.detached ).toBe( true )
        } finally { f.dispose() }
    } )

    it( `excludes closed, sandbox and unknown history; detects config drift`, () => {
        const f = fixture()
        try {
            expect( recovery_blocker( f.session ) ).toBeNull()
            expect( recovery_blocker( { ...f.session, expected_open: false } ) ).toContain( `closed` )
            expect( recovery_blocker( { ...f.session, modifiers: [ `sandbox` ] } ) ).toContain( `ephemeral` )
            expect( recovery_blocker( { ...f.session, recovery_version: undefined } ) ).toContain( `Legacy` )
            writeFileSync( join( f.session.pwd, `babysit.yaml` ), `changed` )
            expect( recovery_blocker( f.session ) ).toContain( `configuration changed` )
        } finally { f.dispose() }
    } )
} )

describe( `continuation crash boundary`, () => {
    it( `journals before input and never repeats an uncertain delivery`, async () => {
        const f = fixture()
        const submitted = []
        try {
            f.session.continuation = `pending`
            const dependencies = {
                ...f.dependencies,
                ready: async () => true,
                read_identity: async () => ( { session_id: `native-id` } ),
                send: async ( target, text ) => {
                    expect( f.session.continuation ).toBe( `sending` )
                    submitted.push( [ target, text ] )
                    throw new Error( `Lost connection after Enter` )
                },
            }
            expect( await continue_recovered_session( f.session, dependencies ) ).toBe( `sending` )
            expect( await continue_recovered_session( f.session, dependencies ) ).toBe( `sending` )
            expect( submitted ).toHaveLength( 1 )
            expect( submitted[0][0] ).toBe( `%1` )
        } finally { f.dispose() }
    } )

    it( `does not type into a different conversation or after explicit closure`, async () => {
        const f = fixture()
        let sends = 0
        try {
            f.session.continuation = `pending`
            const dependencies = { ...f.dependencies, ready: async () => true, read_identity: async () => ( { session_id: `other` } ), send: async () => sends++ }
            expect( await continue_recovered_session( f.session, dependencies ) ).toBe( `blocked` )
            f.session.continuation = `pending`
            f.session.expected_open = false
            dependencies.read_identity = async () => null
            await continue_recovered_session( f.session, dependencies )
            expect( sends ).toBe( 0 )
        } finally { f.dispose() }
    } )
} )

describe( `continuation awaiting a person`, () => {

    it( `covers only the failed readiness probe`, () => {
        expect( continuation_awaits_person( { continuation: `blocked`, recovery_error: `Agent input did not become ready` } ) ).toBe( true )
        expect( continuation_awaits_person( { continuation: `blocked`, recovery_error: `Recovery pane identity changed` } ) ).toBe( false )
        expect( continuation_awaits_person( { continuation: `sending`, recovery_error: `Agent input did not become ready` } ) ).toBe( false )
        expect( continuation_awaits_person( null ) ).toBe( false )
    } )

} )

describe( `host launch recovery`, () => {

    // Docker seams that must never run for a host record
    const docker_free = f => {
        const forbidden = name => async () => {
            throw new Error( `${ name } called for a host launch` )
        }
        return {
            ...f.dependencies,
            identity: forbidden( `docker identity` ),
            inspect: forbidden( `docker inspect` ),
            reconcile: forbidden( `clone reconcile` ),
            host_files: () => true,
            entry_alive: () => false,
            stop_host: async session => f.calls.push( [ `stop_host`, session.babysit_id ] ),
            remove_host: session => f.calls.push( [ `remove_host`, session.babysit_id ] ),
            carry_prompt: ( from, to, state ) => f.calls.push( [ `carry_prompt`, from, to, state ] ),
        }
    }
    const host = f => Object.assign( f.session, { agent: `claude`, runtime: `host`, container_id: null, container_name: null, image_id: null, docker_id: null } )

    it( `is not blocked on an image; missing host files block`, () => {
        const f = fixture()
        try {
            host( f )
            expect( recovery_blocker( f.session, { host_files: () => true } ) ).toBeNull()
            expect( recovery_blocker( f.session, { host_files: () => false } ) ).toBe( `Host session files are missing` )
            // Docker records keep the image requirement
            expect( recovery_blocker( { ...f.session, runtime: undefined }, { host_files: () => true } ) ).toContain( `image` )
        } finally { f.dispose() }
    } )

    it( `dry-run reaches recoverable and a replay relaunches without any Docker call`, async () => {
        const f = fixture()
        const image = process.env.BABYSIT_DOCKER_IMAGE
        try {
            host( f )
            const dependencies = docker_free( f )
            expect( ( await recover_session( f.session, { dry_run: true }, dependencies ) ).status ).toBe( `recoverable` )
            expect( ( await recover_session( f.session, {}, dependencies ) ).status ).toBe( `recovered` )
            expect( process.env.BABYSIT_DOCKER_IMAGE ).toBe( image )
            expect( f.calls.filter( ( [ name ] ) => [ `stop_host`, `start`, `carry_prompt`, `remove_host` ].includes( name ) ).map( ( [ name ] ) => name ) ).toEqual( [ `stop_host`, `start`, `carry_prompt`, `remove_host` ] )
        } finally { f.dispose() }
    } )

    it( `stops a surviving entry before relaunching beside it`, async () => {
        const f = fixture()
        try {
            host( f )
            // The pane is gone but the entry (setsid'd agent) still runs until stopped
            let entry_running = true
            const dependencies = {
                ...docker_free( f ),
                stop_host: async session => {
                    f.calls.push( [ `stop_host`, session.babysit_id ] )
                    entry_running = false
                },
                start: async cmd => {
                    f.calls.push( [ `start`, entry_running ] )
                    return { babysit_id: `new` }
                },
            }
            expect( ( await recover_session( f.session, {}, dependencies ) ).status ).toBe( `recovered` )
            expect( f.calls.filter( ( [ name ] ) => [ `stop_host`, `start` ].includes( name ) ) ).toEqual( [ [ `stop_host`, `launch` ], [ `start`, false ] ] )
            // A dry run stops nothing
            f.calls.length = 0
            await recover_session( f.session, { dry_run: true }, dependencies )
            expect( f.calls.some( ( [ name ] ) => name === `stop_host` ) ).toBe( false )
        } finally { f.dispose() }
    } )

    it( `carries an undelivered initial prompt into the replacement before removing the old dir`, async () => {
        const directory = mkdtempSync( join( tmpdir(), `babysit-carry-prompt-` ) )
        try {
            save_session( { babysit_id: `old-launch` }, { directory } )
            save_session( { babysit_id: `new-launch` }, { directory } )
            for( const state of [ `pending`, `sending` ] ) {
                defer_initial_prompt( `old-launch`, `Fix the bug`, { directory } )
                expect( carry_initial_prompt( `old-launch`, `new-launch`, state, { directory } ) ).toBe( true )
                const path = initial_prompt_path( `new-launch`, { directory } )
                expect( readFileSync( path, `utf8` ) ).toBe( `Fix the bug` )
                expect( statSync( path ).mode & 0o777 ).toBe( 0o600 )
                expect( load_session( `new-launch`, { directory } ).initial_prompt_state ).toBe( `pending` )
                rmSync( path )
            }
            // Delivered, lost or never deferred: nothing to carry
            expect( carry_initial_prompt( `old-launch`, `new-launch`, `sent`, { directory } ) ).toBe( false )
            expect( carry_initial_prompt( `old-launch`, `new-launch`, null, { directory } ) ).toBe( false )
            rmSync( initial_prompt_path( `old-launch`, { directory } ) )
            expect( carry_initial_prompt( `old-launch`, `new-launch`, `pending`, { directory } ) ).toBe( false )
        } finally {
            rmSync( directory, { recursive: true, force: true } )
        }

        // Recovery hands the old record's state to the carry, then removes the old dir
        const f = fixture()
        try {
            host( f )
            f.session.initial_prompt_state = `sending`
            expect( ( await recover_session( f.session, {}, docker_free( f ) ) ).status ).toBe( `recovered` )
            expect( f.calls.filter( ( [ name ] ) => [ `carry_prompt`, `remove_host` ].includes( name ) ) ).toEqual( [ [ `carry_prompt`, `launch`, `new`, `sending` ], [ `remove_host`, `launch` ] ] )
        } finally { f.dispose() }
    } )

    it( `a live pane counts the entry process as the running agent`, async () => {
        const f = fixture()
        try {
            host( f )
            const dependencies = { ...docker_free( f ), sessions: async () => [ { name: `pane` } ] }
            await expect( recover_session( f.session, {}, dependencies ) ).rejects.toThrow( `Agent process is not running` )
            expect( ( await recover_session( f.session, {}, { ...dependencies, entry_alive: () => true } ) ).status ).toBe( `repaired` )
        } finally { f.dispose() }
    } )

    it( `close stops the host launch and removes its files; shutdown keeps them`, async () => {
        const f = fixture()
        try {
            host( f )
            const calls = []
            const dependencies = {
                ...docker_free( f ),
                stop: async () => {
                    throw new Error( `docker stop called for a host launch` )
                },
                kill: async () => {},
                stop_host: async session => calls.push( [ `stop_host`, session.babysit_id ] ),
                remove_host: async session => calls.push( [ `remove_host`, session.babysit_id ] ),
            }
            await close_session( f.session, { shutdown: true }, dependencies )
            expect( calls ).toEqual( [ [ `stop_host`, `launch` ] ] )
            await close_session( f.session, {}, dependencies )
            expect( calls ).toEqual( [ [ `stop_host`, `launch` ], [ `stop_host`, `launch` ], [ `remove_host`, `launch` ] ] )
        } finally { f.dispose() }
    } )

} )
