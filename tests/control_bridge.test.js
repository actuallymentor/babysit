import { expect, test } from 'bun:test'
import { create_control_bridge } from '../src/control/bridge.js'

const session = { control_id: `11111111-1111-1111-1111-111111111111`, pane_id: `%7`, container_id: `a`.repeat( 64 ), agent: `claude` }
const settle = async bridge => {
    while( bridge.busy ) await new Promise( resolve => setTimeout( resolve, 1 ) )
}

test( `each queued request gets its own deadline and exact launch pane`, async () => {
    let time = 1_000
    let next
    const results = []
    const panes = []
    const bridge = create_control_bridge( session, {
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
    const bridge = create_control_bridge( session, {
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
    const bridge = create_control_bridge( { ...session, agent: `codex` }, {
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
    const bridge = create_control_bridge( session, {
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
    const bridge = create_control_bridge( session, {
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
    const bridge = create_control_bridge( session, {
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
    const bridge = create_control_bridge( { ...session, agent: `codex` }, {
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
    expect( create_control_bridge( { ...session, agent: `codex` } ) ).toBeNull()
    const results = []
    const bridge = create_control_bridge( { ...session, agent: `codex` }, {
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
    const bridge = create_control_bridge( { ...session, container_id: null, runtime: `host` }, {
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
    expect( create_control_bridge( { ...session, container_id: null } ) ).toBeNull()
} )
