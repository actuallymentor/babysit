import { expect, test } from 'bun:test'
import { CHAIN_SAFE, create_control_bridge, MAX_DRAIN, THREADS_UNAVAILABLE } from '../src/control/bridge.js'

// The real store never hands a settled request out again (the bridge drains,
// taking the next one at once); fakes that answer every `take` alike get that rule here
const store_rule = runner => {
    const settled = new Set()
    return async ( command, args ) => {
        const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
        if( input.action === `result` && [ `applied`, `failed` ].includes( input.status ) ) settled.add( input.id )
        const output = await runner( command, args )
        if( input.action !== `take` ) return output
        const request = JSON.parse( Buffer.from( output, `base64` ) )
        return request && settled.has( request.id ) ? Buffer.from( `null` ).toString( `base64` ) : output
    }
}
const bridge_for = ( target, options = {} ) => create_control_bridge( target, options.runner ? { ...options, runner: store_rule( options.runner ) } : options )

const session = { control_id: `11111111-1111-1111-1111-111111111111`, pane_id: `%7`, container_id: `a`.repeat( 64 ), agent: `claude` }
const settle = async bridge => {
    while( bridge.busy ) await new Promise( resolve => setTimeout( resolve, 1 ) )
}

test( `each queued request gets its own deadline and exact launch pane`, async () => {
    let time = 1_000
    let next
    const results = []
    const panes = []
    const bridge = bridge_for( session, {
        now: () => time,
        runner: async ( command, args ) => {
            expect( args ).toContain( session.container_id )
            expect( args ).toContain( `--user` )
            const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
            expect( input.launch_id ).toBe( session.control_id )
            if( input.action === `result` ) results.push( input )
            const output = input.action === `take` ? next : input
            return Buffer.from( JSON.stringify( output ) ).toString( `base64` )
        },
        capture: async pane => { panes.push( pane ); return `ready` },
        execute: async ( { capture } ) => { await capture(); return { message: `selected` } },
    } )
    next = { id: `first`, operation: `effort`, value: `low`, remaining_ms: 60_000 }
    bridge.tick()
    await settle( bridge )
    time += 120_000
    next = { id: `second`, operation: `effort`, value: `high`, remaining_ms: 60_000 }
    bridge.tick()
    await settle( bridge )
    expect( results.map( result => result.status ) ).toEqual( [ `applied`, `applied` ] )
    expect( panes ).toEqual( [ `%7`, `%7` ] )
    // The latest applied effort is what the web header shows
    expect( bridge.settings ).toEqual( { effort: `high` } )
    await bridge.close()
} )

// One bridge fed a request list; `answers` maps request ids to execute results
const settings_after = async ( requests, answers ) => {
    let time = 1_000
    let next
    const bridge = bridge_for( session, {
        now: () => time,
        runner: async ( command, args ) => {
            const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
            return Buffer.from( JSON.stringify( input.action === `take` ? next : input ) ).toString( `base64` )
        },
        capture: async () => `ready`,
        execute: async ( { value } ) => answers[ value ?? `list` ] || { message: `ok` },
    } )
    for( const request of requests ) {
        next = { remaining_ms: 60_000, ...request }
        bridge.tick()
        await settle( bridge )
        time += 120_000
    }
    await bridge.close()
    return bridge.settings
}

test( `settings: a listing request never wipes the recorded value`, async () => {
    const settings = await settings_after( [
        { id: `set`, operation: `effort`, value: `low` },
        { id: `list`, operation: `effort` },
    ], { list: { message: `low, medium, high`, supported: [ `low`, `medium`, `high` ] } } )
    expect( settings ).toEqual( { effort: `low` } )
} )

test( `settings: the agent's applied value beats the request`, async () => {
    // Claude reads its picker (`Opus 4.6`); OpenCode its resolved catalog id
    const settings = await settings_after( [ { id: `set`, operation: `model`, value: `opus` } ], { opus: { message: `set`, applied: `Opus 4.6` } } )
    expect( settings ).toEqual( { model: `Opus 4.6` } )
    // No applied value: the request stands
    expect( await settings_after( [ { id: `set`, operation: `model`, value: `sonnet` } ], {} ) ).toEqual( { model: `sonnet` } )
} )

test( `settings: a model switch that moved effort records the new effort too`, async () => {
    const settings = await settings_after( [
        { id: `effort`, operation: `effort`, value: `max` },
        { id: `model`, operation: `model`, value: `haiku` },
    ], { haiku: { message: `set`, applied: `Haiku`, changed: { effort: `high`, account: `nope` } } } )
    expect( settings ).toEqual( { model: `Haiku`, effort: `high` } )
} )

test( `settings: switches the agent made itself (Codex RPC, OpenCode metadata) land in the same map`, async () => {
    const reported = { id: `rpc`, operation: `settings`, settings: { effort: `xhigh` } }
    // Codex: the only control is the report; a terminal switch after it still wins in queue order
    expect( await settings_after( [ { id: `set`, operation: `model`, value: `opus` }, reported ], {} ) ).toEqual( { model: `opus`, effort: `xhigh` } )
    expect( await settings_after( [ reported, { id: `set`, operation: `effort`, value: `low` } ], {} ) ).toEqual( { effort: `low` } )
    // Malformed reports record nothing
    for( const settings of [ { account: `x` }, { effort: `` }, { effort: 3 }, [] ] ) {
        expect( await settings_after( [ { id: `bad`, operation: `settings`, settings } ], {} ) ).toEqual( {} )
    }
} )

test( `settings reports never type, never bump the revision, and are answered applied`, async () => {
    const results = []
    let executed = 0
    const bridge = bridge_for( { ...session, agent: `codex` }, {
        handlers: { exit: async () => `bye` },
        runner: async ( command, args ) => {
            const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
            if( input.action === `result` ) results.push( input )
            const output = input.action === `take` ? { id: `rpc`, operation: `settings`, settings: { model: `gpt-6`, effort: `high` }, remaining_ms: 60_000 } : input
            return Buffer.from( JSON.stringify( output ) ).toString( `base64` )
        },
        execute: async () => { executed++; return { message: `typed` } },
    } )
    bridge.tick()
    await settle( bridge )
    expect( bridge.settings ).toEqual( { model: `gpt-6`, effort: `high` } )
    expect( bridge.revision ).toBe( 0 )
    expect( executed ).toBe( 0 )
    expect( results.map( result => result.status ) ).toEqual( [ `applied` ] )
    await bridge.close()
} )

test( `drafts stay pending while a closed worker cannot type`, async () => {
    const results = []
    let calls = 0
    const bridge = bridge_for( session, {
        runner: async ( command, args ) => {
            const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
            if( input.action === `result` ) results.push( input )
            return Buffer.from( JSON.stringify( input.action === `take` ? {
                id: `draft`, operation: `model`, value: `sonnet`, remaining_ms: 60_000,
            } : input ) ).toString( `base64` )
        },
        execute: async () => { calls++; throw Object.assign( new Error( `Draft open` ), { code: `CONTROL_PENDING` } ) },
    } )
    bridge.tick( { blocked: true } )
    expect( bridge.busy ).toBeFalse()
    bridge.tick()
    await settle( bridge )
    expect( results[0].status ).toBe( `pending` )
    await bridge.close()
    bridge.tick()
    expect( calls ).toBe( 1 )
} )

test( `slow empty polls leave time for monitor rules and web input`, async () => {
    let time = 1_000
    let calls = 0
    const bridge = bridge_for( session, {
        now: () => time,
        runner: async () => {
            calls++
            time += 3_000
            return Buffer.from( `null` ).toString( `base64` )
        },
    } )
    bridge.tick()
    await settle( bridge )
    bridge.tick()
    expect( bridge.busy ).toBeFalse()
    expect( calls ).toBe( 1 )
    time += 2_000
    bridge.tick()
    await settle( bridge )
    expect( calls ).toBe( 2 )
    await bridge.close()
} )

test( `expired controls can dismiss their owned dialog but cannot keep typing`, async () => {
    let time = 0
    const sent = []
    const bridge = bridge_for( session, {
        now: () => time,
        runner: async ( command, args ) => {
            const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
            return Buffer.from( JSON.stringify( input.action === `take` ? {
                id: `expiry`, operation: `model`, value: `sonnet`, remaining_ms: 2_000,
            } : input ) ).toString( `base64` )
        },
        capture: async () => `Select model`,
        keys: async ( pane, key ) => sent.push( key ),
        execute: async ( { send_keys, dismiss } ) => {
            time = 3_000
            await expect( send_keys( `Enter` ) ).rejects.toThrow( `timed out` )
            await dismiss( screen => screen === `Select model` )
            throw new Error( `timed out` )
        },
    } )
    bridge.tick()
    await settle( bridge )
    expect( sent ).toEqual( [ `Escape` ] )
    await bridge.close()
} )

test( `exit requests go to the exit handler for every agent, including codex`, async () => {
    const results = []
    let exits = 0
    const bridge = bridge_for( { ...session, agent: `codex` }, {
        handlers: { exit: async () => {
            exits++
            return `Exiting after the current turn finishes.`
        } },
        runner: async ( command, args ) => {
            const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
            if( input.action === `result` ) results.push( input )
            return Buffer.from( JSON.stringify( input.action === `take` ? {
                id: `bye`, operation: `exit`, remaining_ms: 60_000,
            } : input ) ).toString( `base64` )
        },
        execute: async () => {
            throw new Error( `terminal control must not run for exit` )
        },
    } )
    bridge.tick()
    await settle( bridge )
    expect( exits ).toBe( 1 )
    expect( results ).toEqual( [ { action: `result`, id: `bye`, status: `applied`, message: `Exiting after the current turn finishes.`, launch_id: session.control_id } ] )
    await bridge.close()
} )

test( `codex sessions without an exit handler get no bridge, and terminal controls are refused`, async () => {
    expect( bridge_for( { ...session, agent: `codex` } ) ).toBeNull()
    const results = []
    const bridge = bridge_for( { ...session, agent: `codex` }, {
        handlers: { exit: async () => `bye` },
        runner: async ( command, args ) => {
            const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
            if( input.action === `result` ) results.push( input )
            return Buffer.from( JSON.stringify( input.action === `take` ? {
                id: `m`, operation: `model`, value: `gpt`, remaining_ms: 60_000,
            } : input ) ).toString( `base64` )
        },
    } )
    bridge.tick()
    await settle( bridge )
    expect( results[0].status ).toBe( `failed` )
    expect( results[0].message ).toContain( `not a terminal control` )
    await bridge.close()
} )

test( `a host launch uses the in-process store, never docker exec`, async () => {
    const calls = []
    const bridge = bridge_for( { ...session, container_id: null, runtime: `host` }, {
        runner: async () => {
            throw new Error( `no docker for host launches` )
        },
        local_store: async ( input, env ) => {
            calls.push( { input, env } )
            return null
        },
    } )
    expect( bridge ).not.toBeNull()
    bridge.tick()
    await settle( bridge )
    expect( calls ).toEqual( [ { input: { action: `take`, launch_id: session.control_id }, env: { BABYSIT_CONTROL_ID: session.control_id } } ] )
    await bridge.close()
    // Without the runtime marker a containerless session stays disabled
    expect( bridge_for( { ...session, container_id: null } ) ).toBeNull()
} )

/* ---------------------------------------------------------------------------
 * babysit threads: validation, the no-handler answer, drain
 * ------------------------------------------------------------------------- */

// A fake store holding real pending requests: take hands out the oldest once
const queued_store = requests => {
    const pending = [ ...requests ]
    const results = []
    let takes = 0
    const runner = async ( command, args ) => {
        const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
        if( input.action === `result` ) results.push( input )
        if( input.action === `take` ) takes++
        const output = input.action === `take` ? pending.shift() || null : input
        return Buffer.from( JSON.stringify( output ) ).toString( `base64` )
    }
    return { runner, results, takes: () => takes, left: () => pending.length }
}

test( `threads without a handler answers how to get one`, async () => {
    const store = queued_store( [ { id: `t`, operation: `threads`, value: `list`, remaining_ms: 60_000 } ] )
    const bridge = create_control_bridge( session, { runner: store.runner, handlers: { exit: async () => `bye` } } )
    bridge.tick()
    await settle( bridge )
    expect( store.results ).toEqual( [ { action: `result`, id: `t`, status: `failed`, message: THREADS_UNAVAILABLE, launch_id: session.control_id } ] )
    await bridge.close()
} )

test( `threads values are strict and only send carries (and needs) text`, async () => {
    const seen = []
    const requests = [
        { id: `ok-list`, operation: `threads`, value: `list` },
        { id: `ok-read`, operation: `threads`, value: `read:ab12@4096` },
        { id: `ok-send`, operation: `threads`, value: `send:ab12cd34`, text: `hello\nthere` },
        { id: `bad-shape`, operation: `threads`, value: `read:AB12` },
        { id: `bad-op`, operation: `threads`, value: `delete:ab12` },
        { id: `bad-short`, operation: `threads`, value: `read:ab1` },
        { id: `bad-list-id`, operation: `threads`, value: `list:ab12` },
        { id: `bad-read-text`, operation: `threads`, value: `read:ab12`, text: `smuggled` },
        { id: `bad-send-empty`, operation: `threads`, value: `send:ab12` },
        { id: `bad-send-cursor`, operation: `threads`, value: `send:ab12@5`, text: `x` },
        { id: `bad-model-text`, operation: `model`, value: `sonnet`, text: `x` },
    ].map( request => ( { remaining_ms: 60_000, ...request } ) )
    let time = 1_000
    const store = queued_store( requests )
    const bridge = create_control_bridge( session, {
        now: () => time,
        runner: store.runner,
        handlers: { threads: async request => { seen.push( request.id ); return `ok` } },
        execute: async () => { throw new Error( `no terminal for these` ) },
    } )
    while( store.left() ) {
        bridge.tick()
        await settle( bridge )
        time += 2_000
    }
    expect( seen ).toEqual( [ `ok-list`, `ok-read`, `ok-send` ] )
    expect( store.results.filter( result => result.id.startsWith( `bad` ) ).map( result => result.status ) ).toEqual( Array( 8 ).fill( `failed` ) )
    await bridge.close()
} )

test( `host-answered requests are followed at once, at most ${ MAX_DRAIN } in a row`, async () => {
    let time = 1_000
    const order = []
    const requests = [
        { id: `1`, operation: `threads`, value: `list` },
        { id: `2`, operation: `ask`, value: `q`, text: `which?` },
        { id: `3`, operation: `threads`, value: `list` },
        { id: `4`, operation: `threads`, value: `list` },
        { id: `5`, operation: `threads`, value: `list` },
    ].map( request => ( { remaining_ms: 60_000, ...request } ) )
    const store = queued_store( requests )
    const bridge = create_control_bridge( session, {
        now: () => time,
        runner: store.runner,
        handlers: {
            threads: async request => { order.push( `threads:${ request.id }` ); return `ok` },
            ask: async () => { order.push( `ask` ); return `asked` },
        },
    } )
    bridge.tick()
    await settle( bridge )
    expect( MAX_DRAIN ).toBe( 3 )
    // First request plus two more, in queue order
    expect( order ).toEqual( [ `threads:1`, `ask`, `threads:3` ] )
    expect( store.takes() ).toBe( 3 )
    // Then the 2 s cadence again
    bridge.tick()
    expect( bridge.busy ).toBeFalse()
    time += 2_000
    bridge.tick()
    await settle( bridge )
    expect( order.slice( 3 ) ).toEqual( [ `threads:4`, `threads:5` ] )
    // The empty take ended the chain
    expect( store.takes() ).toBe( 6 )
    await bridge.close()
} )

// Like the real store: take hands out the oldest pending request; a `pending`
// result puts it back in place, `applied`/`failed` settle it for good
const requeue_store = requests => {
    const records = requests.map( request => ( { ...request, status: `pending` } ) )
    const results = []
    let takes = 0
    const runner = async ( command, args ) => {
        const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
        let output = input
        if( input.action === `result` ) {
            results.push( input )
            records.find( record => record.id === input.id ).status = input.status
        }
        if( input.action === `take` ) {
            takes++
            const record = records.find( entry => entry.status === `pending` )
            if( record ) record.status = `processing`
            output = record ? { ...record, status: undefined } : null
        }
        return Buffer.from( JSON.stringify( output ) ).toString( `base64` )
    }
    return { runner, results, takes: () => takes, status: id => records.find( record => record.id === id ).status }
}

test( `a terminal control behind another request waits for the next tick, then applies`, async () => {
    let time = 1_000
    const order = []
    const store = requeue_store( [
        { id: `1`, operation: `threads`, value: `list` },
        { id: `2`, operation: `model`, value: `sonnet` },
    ].map( request => ( { remaining_ms: 60_000, ...request } ) ) )
    const bridge = create_control_bridge( session, {
        now: () => time,
        runner: store.runner,
        capture: async () => `ready`,
        execute: async ( { value } ) => { order.push( `typed:${ value }` ); return { message: `set` } },
        handlers: { threads: async () => { order.push( `threads` ); return `ok` } },
    } )
    // Claude types controls while busy; a deferred request still waits
    bridge.tick( { busy: true } )
    await settle( bridge )
    expect( order ).toEqual( [ `threads` ] )
    expect( store.results.map( result => [ result.id, result.status ] ) ).toEqual( [ [ `1`, `applied` ], [ `2`, `pending` ] ] )
    expect( store.status( `2` ) ).toBe( `pending` )
    time += 2_000
    bridge.tick()
    await settle( bridge )
    expect( order ).toEqual( [ `threads`, `typed:sonnet` ] )
    expect( store.status( `2` ) ).toBe( `applied` )
    expect( bridge.settings ).toEqual( { model: `sonnet` } )
    await bridge.close()
} )

test( `a terminal control, its failure or a pending result ends the drain`, async () => {
    let time = 1_000
    const order = []
    const store = requeue_store( [
        { id: `1`, operation: `effort`, value: `low` },
        { id: `2`, operation: `threads`, value: `list` },
        { id: `3`, operation: `model`, value: `broken` },
        { id: `4`, operation: `threads`, value: `list` },
        { id: `5`, operation: `model`, value: `later` },
        { id: `6`, operation: `threads`, value: `list` },
    ].map( request => ( { remaining_ms: 60_000, ...request } ) ) )
    const bridge = create_control_bridge( session, {
        now: () => time,
        runner: store.runner,
        capture: async () => `ready`,
        execute: async ( { value } ) => {
            order.push( `typed:${ value }` )
            if( value === `broken` ) throw new Error( `no such model` )
            if( value === `later` ) throw Object.assign( new Error( `busy` ), { code: `CONTROL_PENDING` } )
            return { message: `set` }
        },
        handlers: { threads: async request => { order.push( `threads:${ request.id }` ); return `ok` } },
    } )
    const tick = async () => {
        bridge.tick()
        await settle( bridge )
        time += 2_000
    }
    // Applied terminal control first: chain stops right after it
    await tick()
    expect( order ).toEqual( [ `typed:low` ] )
    expect( store.takes() ).toBe( 1 )
    // threads, then the model is deferred; next tick it fails and stops
    await tick()
    expect( order.slice( 1 ) ).toEqual( [ `threads:2` ] )
    await tick()
    expect( order.slice( 2 ) ).toEqual( [ `typed:broken` ] )
    expect( store.status( `3` ) ).toBe( `failed` )
    expect( store.takes() ).toBe( 4 )
    // threads, model deferred; then the agent itself answers pending: stops, nothing retaken in the same tick
    await tick()
    await tick()
    expect( order.slice( 3 ) ).toEqual( [ `threads:4`, `typed:later` ] )
    expect( store.status( `5` ) ).toBe( `pending` )
    expect( store.takes() ).toBe( 7 )
    await bridge.close()
} )

test( `only threads, ask and settings continue a drain; other handlers end it`, async () => {
    expect( CHAIN_SAFE ).toEqual( [ `threads`, `ask` ] )
    const order = []
    const store = requeue_store( [
        { id: `1`, operation: `threads`, value: `list` },
        { id: `2`, operation: `settings`, settings: { model: `gpt` } },
        { id: `3`, operation: `reset` },
        { id: `4`, operation: `threads`, value: `list` },
    ].map( request => ( { remaining_ms: 60_000, ...request } ) ) )
    const bridge = create_control_bridge( session, {
        runner: store.runner,
        handlers: {
            threads: async request => { order.push( `threads:${ request.id }` ); return `ok` },
            reset: async () => { order.push( `reset` ); return `reset` },
        },
    } )
    bridge.tick()
    await settle( bridge )
    expect( order ).toEqual( [ `threads:1`, `reset` ] )
    expect( store.status( `2` ) ).toBe( `applied` )
    expect( store.status( `4` ) ).toBe( `pending` )
    // A failing non-chain-safe handler ends it too
    const failing = requeue_store( [ { id: `a`, operation: `exit` }, { id: `b`, operation: `threads`, value: `list` } ].map( request => ( { remaining_ms: 60_000, ...request } ) ) )
    const second = create_control_bridge( session, {
        runner: failing.runner,
        handlers: { exit: async () => { throw new Error( `no` ) }, threads: async () => `ok` },
    } )
    second.tick()
    await settle( second )
    expect( failing.status( `a` ) ).toBe( `failed` )
    expect( failing.status( `b` ) ).toBe( `pending` )
    await bridge.close()
    await second.close()
} )

test( `a failed handler answer and the no-handler answer keep draining`, async () => {
    const requests = [
        { id: `1`, operation: `threads`, value: `read:ab12` },
        { id: `2`, operation: `ask`, value: `q` },
        { id: `3`, operation: `threads`, value: `list` },
    ].map( request => ( { remaining_ms: 60_000, ...request } ) )
    const store = queued_store( requests )
    const bridge = create_control_bridge( session, {
        runner: store.runner,
        handlers: { ask: async () => { throw new Error( `nope` ) } },
    } )
    bridge.tick()
    await settle( bridge )
    expect( store.results.map( result => [ result.id, result.status ] ) ).toEqual( [ [ `1`, `failed` ], [ `2`, `failed` ], [ `3`, `failed` ] ] )
    expect( store.results[0].message ).toBe( THREADS_UNAVAILABLE )
    await bridge.close()
} )

/* ---------------------------------------------------------------------------
 * Revision (the monitor's idle reset) and lost answers after a handled request
 * ------------------------------------------------------------------------- */

test( `only terminal controls that ran or failed while applying bump the revision`, async () => {
    let time = 1_000
    const store = queued_store( [
        { id: `refused`, operation: `threads`, value: `send:ab12`, text: `x` },
        { id: `invalid`, operation: `threads`, value: `delete:ab12` },
        { id: `handled`, operation: `threads`, value: `list` },
        { id: `settings`, operation: `settings`, settings: { model: `gpt` } },
        { id: `exit-failed`, operation: `exit` },
        { id: `typed`, operation: `effort`, value: `low` },
        { id: `broken`, operation: `model`, value: `broken` },
        { id: `later`, operation: `model`, value: `later` },
    ].map( request => ( { remaining_ms: 60_000, ...request } ) ) )
    const bridge = create_control_bridge( session, {
        now: () => time,
        runner: store.runner,
        capture: async () => `ready`,
        execute: async ( { value } ) => {
            if( value === `broken` ) throw new Error( `no such model` )
            if( value === `later` ) throw Object.assign( new Error( `busy` ), { code: `CONTROL_PENDING` } )
            return { message: `set` }
        },
        handlers: {
            threads: async request => {
                if( request.value.startsWith( `send:` ) ) throw new Error( `Already messaged API in the last 30s` )
                return `ok`
            },
            exit: async () => { throw new Error( `no` ) },
        },
    } )
    const revisions = []
    while( store.left() ) {
        bridge.tick()
        await settle( bridge )
        revisions.push( bridge.revision )
        time += 2_000
    }
    // Refusals, handler answers and settings: never. Applied and failed-while-applying: once each. Pending: no.
    expect( bridge.revision ).toBe( 2 )
    expect( store.results.find( result => result.id === `refused` ).status ).toBe( `failed` )
    await bridge.close()
} )

test( `a handled request is never answered failed; the applied answer is retried once, then left`, async () => {
    const results = []
    let writes = 0
    let handled = 0
    let pending = [ { id: `send-1`, operation: `threads`, value: `send:ab12`, text: `hi`, remaining_ms: 60_000 } ]
    const runner = async ( command, args ) => {
        const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
        if( input.action === `result` ) {
            writes++
            results.push( input.status )
            throw new Error( `docker exec lost` )
        }
        const output = input.action === `take` ? pending.shift() || null : input
        return Buffer.from( JSON.stringify( output ) ).toString( `base64` )
    }
    const bridge = create_control_bridge( session, { runner, handlers: { threads: async () => { handled++; return `queued for API (idle)` } } } )
    bridge.tick()
    await settle( bridge )
    expect( handled ).toBe( 1 )
    expect( writes ).toBe( 2 )
    expect( results ).toEqual( [ `applied`, `applied` ] )
    expect( bridge.revision ).toBe( 0 )

    // Second write succeeds: one retry is enough
    let attempts = 0
    const flaky = create_control_bridge( session, {
        runner: async ( command, args ) => {
            const input = JSON.parse( Buffer.from( args.at( -1 ), `base64` ) )
            if( input.action === `result` && ++attempts === 1 ) throw new Error( `blip` )
            const output = input.action === `take` ? pending.shift() || null : input
            return Buffer.from( JSON.stringify( output ) ).toString( `base64` )
        },
        handlers: { threads: async () => `ok` },
    } )
    pending = [ { id: `send-2`, operation: `threads`, value: `send:ab12`, text: `hi`, remaining_ms: 60_000 } ]
    flaky.tick()
    await settle( flaky )
    expect( attempts ).toBe( 2 )
    await bridge.close()
    await flaky.close()
} )
