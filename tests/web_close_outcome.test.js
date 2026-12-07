import { afterEach, describe, expect, it } from 'bun:test'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { close_session } from '../src/cli/recover.js'
import { closed_anyway, run_web_op } from '../src/web_host/op.js'

/**
 * Close path: the final transcript read happens before the container stops,
 * and a slow `docker stop` does not turn a real close into a failed receipt.
 */

const dirs = []
afterEach( () => dirs.splice( 0 ).forEach( dir => rmSync( dir, { recursive: true, force: true } ) ) )

describe( `close reads the transcript before stopping`, () => {

    it( `runs the final read while the container is still up`, async () => {
        const events = []
        const session = { babysit_id: `a`, tmux_session: `babysit_a`, agent: `claude`, pwd: `/w`, container_id: `ca`, pane_id: `%1` }
        await close_session( session, {}, {
            load: () => session,
            update: () => {},
            lock: () => () => {},
            identity: async () => ( {} ),
            sessions: async () => [ { name: `babysit_a` } ],
            pane: async () => ( { pane_id: `%1` } ),
            final_read: async latest => events.push( `read ${ latest.container_id }` ),
            stop: async container => events.push( `stop ${ container }` ),
            kill: async () => events.push( `kill` ),
            monitor_alive: () => true,
        } )
        expect( events ).toEqual( [ `read ca`, `stop ca`, `kill` ] )
    } )

    it( `skips it for a shutdown close`, async () => {
        const events = []
        const session = { babysit_id: `a`, tmux_session: `babysit_a`, agent: `claude`, pwd: `/w`, container_id: `ca` }
        await close_session( session, { shutdown: true }, {
            load: () => session, update: () => {}, lock: () => () => {}, identity: async () => ( {} ),
            sessions: async () => [ { name: `babysit_a` } ], pane: async () => ( {} ),
            final_read: async () => events.push( `read` ),
            stop: async () => events.push( `stop` ), kill: async () => {}, monitor_alive: () => true,
        } )
        expect( events ).toEqual( [ `stop` ] )
    } )

} )

describe( `close receipt follows the outcome`, () => {

    const make_child = () => {
        const bridge = mkdtempSync( join( tmpdir(), `babysit-close-outcome-` ) )
        dirs.push( bridge )
        mkdirSync( join( bridge, `state` ) )
        writeFileSync( join( bridge, `state`, `b1.json` ), JSON.stringify( { babysit_id: `b1`, epoch: `e1` } ) )
        const sessions = [ { babysit_id: `b1`, agent: `claude`, original_pwd: `/x`, tmux_session: `babysit-b1` } ]
        return { bridge, fence: { load: id => sessions.find( session => session.babysit_id === id ) || null, lock: () => () => {} } }
    }

    // The underlying `docker stop` is always a stub: unit tests never reach Docker
    const stop_timeout = async () => {
        throw new Error( `Command timed out after 30000ms: docker stop` )
    }
    // A close that reaches `docker stop`, then runs its later steps
    const closing = ( after = async () => {} ) => async ( session, flags, seams ) => {
        await seams.stop( `c1` )
        await after()
    }

    it( `a stop timeout on a session that did close is done, and the close carries on`, async () => {
        const { bridge, fence } = make_child()
        let killed = false
        const result = await run_web_op( { kind: `close`, babysit_id: `b1`, epoch: `e1` }, {
            bridge_dir: bridge, fence, close: closing( async () => {
                killed = true
            } ), settled: async () => true, stop_container: stop_timeout,
        } )
        expect( result.message ).toMatch( /Closed/ )
        expect( killed ).toBe( true )
    } )

    it( `still fails when the session is still running, or the close never reached stop`, async () => {
        const { bridge, fence } = make_child()
        await expect( run_web_op( { kind: `close`, babysit_id: `b1`, epoch: `e1` }, {
            bridge_dir: bridge, fence, close: closing(), settled: async () => false, stop_container: stop_timeout,
        } ) ).rejects.toThrow( `timed out` )
        await expect( run_web_op( { kind: `close`, babysit_id: `b1`, epoch: `e1` }, {
            bridge_dir: bridge, fence, close: async () => {
                throw new Error( `Tmux pane belongs to another launch` )
            }, settled: async () => true, stop_container: stop_timeout,
        } ) ).rejects.toThrow( `another launch` )
    } )

    it( `a later cleanup failure after a forgiven stop timeout fails the receipt`, async () => {
        const { bridge, fence } = make_child()
        await expect( run_web_op( { kind: `close`, babysit_id: `b1`, epoch: `e1` }, {
            bridge_dir: bridge, fence, settled: async () => true, stop_container: stop_timeout,
            close: closing( async () => {
                throw new Error( `credential reconcile failed` )
            } ),
        } ) ).rejects.toThrow( `credential reconcile failed` )
    } )

    it( `closed_anyway needs the person's close on record and a stopped container`, async () => {
        const closed = { expected_open: false, close_reason: `user`, container_id: `c1` }
        expect( await closed_anyway( `b1`, { load: () => closed, inspect: async () => `exited\n` } ) ).toBe( true )
        expect( await closed_anyway( `b1`, { load: () => closed, inspect: async () => null } ) ).toBe( true )
        expect( await closed_anyway( `b1`, { load: () => closed, inspect: async () => `running`, wait_ms: 0 } ) ).toBe( false )
        expect( await closed_anyway( `b1`, { load: () => ( { ...closed, expected_open: true } ), inspect: async () => `exited` } ) ).toBe( false )
    } )

} )

describe( `dismiss`, () => {

    it( `closes the launch like a person's close, taking its own lock`, async () => {
        const session = { babysit_id: `d1`, agent: `claude` }
        const calls = []
        const result = await run_web_op( { kind: `dismiss`, babysit_id: `d1` }, {
            load: id => id === `d1` ? session : null,
            close: async ( target, flags, seams ) => calls.push( { target, flags, lock: seams.lock } ),
        } )
        expect( result.message ).toMatch( /Dismissed/ )
        expect( calls ).toEqual( [ { target: session, flags: {}, lock: undefined } ] )
        await expect( run_web_op( { kind: `dismiss`, babysit_id: `nope` }, { load: () => null, close: async () => {} } ) ).rejects.toThrow( `Session not found` )
    } )

} )
