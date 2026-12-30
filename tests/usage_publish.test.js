import { afterEach, beforeEach, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { update_thread_meta } from '../src/threads/journal.js'
import { initialize_web_bridge } from '../src/web_bridge/init.js'
import { publish_host_file } from '../src/web_bridge/publish.js'
import { create_publisher } from '../src/web_host/publisher.js'

let dir
beforeEach( () => dir = mkdtempSync( join( tmpdir(), `babysit-usage-publish-` ) ) )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

const publisher_with = ( files, extra ) => {
    const bridge_dir = join( dir, `bridge` )
    initialize_web_bridge( { directory: bridge_dir } )
    return create_publisher( {
        bridge_dir, threads_root: join( dir, `threads` ), asks_root: join( dir, `asks` ), artifacts_root: join( dir, `artifacts` ), files_root: join( dir, `files` ), prefs_path: join( dir, `prefs.json` ),
        archive_root: () => null, publish: ( name, body ) => files[ name ] = body, publish_thread_fn: () => {}, ...extra,
    } )
}

it( `lists the newest threads with who started them; a resume does not move one up`, async () => {

    update_thread_meta( `mine`, { name: `Fix login` }, { root: join( dir, `threads` ) } )

    const files = {}
    await publisher_with( files, { sessions: () => [
        { babysit_id: `mine-2`, thread_id: `mine`, agent: `claude`, pwd: `/dev/app`, started_at: `2026-12-23T12:00:00.000Z` },
        { babysit_id: `hers`, thread_id: `hers`, owner: `u_aaaaaaaaaaaa`, agent: `codex`, pwd: `/dev/other`, started_at: `2026-12-23T10:00:00.000Z` },
        { babysit_id: `mine`, thread_id: `mine`, agent: `claude`, pwd: `/dev/app`, started_at: `2026-12-23T09:00:00.000Z` },
    ] } ).publish_all()

    // Never in fleet: older web servers would show it to colleagues
    expect( files.fleet ).not.toHaveProperty( `recent` )
    expect( files.recent_threads.threads ).toEqual( [
        { thread_id: `hers`, name: null, repo: `other`, agent: `codex`, started_at: `2026-12-23T10:00:00.000Z`, owner: `u_aaaaaaaaaaaa` },
        { thread_id: `mine`, name: `Fix login`, repo: `app`, agent: `claude`, started_at: `2026-12-23T09:00:00.000Z`, owner: `admin` },
    ] )

} )

it( `keeps a quiet colleague's threads listed and openable behind a busy admin`, async () => {

    const files = {}
    const at = minute => new Date( Date.parse( `2026-12-20T00:00:00Z` ) + minute * 60_000 ).toISOString()
    const busy = Array.from( { length: 260 }, ( _, index ) => ( { babysit_id: `a-${ index }`, thread_id: `a-${ index }`, agent: `claude`, pwd: `/dev/app`, started_at: at( 100 + index ), closed_at: at( 100 + index ) } ) )
    const hers = { babysit_id: `hers`, thread_id: `hers`, owner: `u_aaaaaaaaaaaa`, agent: `codex`, pwd: `/dev/other`, started_at: at( 0 ), closed_at: at( 1 ) }
    await publisher_with( files, { sessions: () => [ ...busy, hers ].reverse() } ).publish_all()
    expect( files.recent_threads.threads.map( ( { thread_id } ) => thread_id ) ).toContain( `hers` )
    expect( files.recent_threads.threads ).toHaveLength( 31 )
    expect( files.fleet.history.map( ( { thread_id } ) => thread_id ) ).toContain( `hers` )
    expect( files.fleet.history ).toHaveLength( 201 )

} )

it( `keeps an earlier dispatcher's numbers when the first count after a restart fails`, async () => {

    const files = {}
    const publisher = publisher_with( files, { sessions: () => [], collect_usage: async () => {
        throw new Error( `busy` )
    } } )
    publish_host_file( `usage_stats`, { status: `ok`, rows: [ 1 ] }, { directory: join( dir, `bridge` ) } )
    await publisher.publish_all()
    await new Promise( resolve => setTimeout( resolve, 5 ) )
    expect( files.usage_stats ).toMatchObject( { status: `error`, rows: [ 1 ] } )

} )

it( `counts in the background, one pass at a time, and stops with the dispatcher`, async () => {

    const files = {}
    const passes = []
    let clock = Date.parse( `2026-12-23T12:00:00Z` )
    const publisher = publisher_with( files, { now: () => clock, sessions: () => [], collect_usage: options => new Promise( ( resolve, reject ) => passes.push( { options, resolve, reject } ) ) } )

    // A pass that never ends must not hold up publishing
    await publisher.publish_all()
    await publisher.publish_all()
    expect( passes ).toHaveLength( 1 )
    expect( files.usage_stats ).toBeUndefined()

    // Cut short: the next publish goes on at once; complete: it waits ten minutes
    passes[0].resolve( { document: { status: `building` }, errors: [] } )
    await new Promise( resolve => setTimeout( resolve, 1 ) )
    expect( files.usage_stats ).toEqual( { status: `building` } )
    await publisher.publish_all()
    expect( passes ).toHaveLength( 2 )
    passes[1].resolve( { document: { status: `ok`, rows: [ 1 ] }, errors: [] } )
    await new Promise( resolve => setTimeout( resolve, 1 ) )
    await publisher.publish_all()
    expect( passes ).toHaveLength( 2 )

    // A failing pass keeps the numbers and says so
    clock += 11 * 60_000
    await publisher.publish_all()
    passes[2].reject( new Error( `no python3` ) )
    await new Promise( resolve => setTimeout( resolve, 1 ) )
    expect( files.usage_stats ).toEqual( { status: `error`, rows: [ 1 ] } )

    publisher.close()
    expect( passes[0].options.signal.aborted ).toBe( true )

} )

it( `counts at once at fresh prices when asked, after the pass under way; people asking together share one`, async () => {

    const files = {}
    const passes = []
    let clock = Date.now()
    const publisher = publisher_with( files, { sessions: () => [], now: () => clock, collect_usage: options => new Promise( ( resolve, reject ) => passes.push( { options, resolve, reject } ) ) } )
    const later = () => new Promise( resolve => setTimeout( resolve, 1 ) )

    await publisher.publish_all()
    const asked = Promise.all( [ publisher.recount_usage(), publisher.recount_usage() ] )
    await later()
    expect( passes.map( ( { options } ) => options.fresh ) ).toEqual( [ false ] )

    // Well within the ten minutes
    passes[0].resolve( { document: { status: `ok`, rows: [ 1 ] }, errors: [] } )
    await later()
    expect( passes.map( ( { options } ) => options.fresh ) ).toEqual( [ false, true ] )
    // Somebody else, while that fresh pass runs: no third one
    const joined = publisher.recount_usage()
    passes[1].resolve( { document: { status: `ok`, rows: [ 2 ] }, errors: [] } )
    await asked
    await joined
    expect( files.usage_stats ).toEqual( { status: `ok`, rows: [ 2 ] } )
    expect( passes ).toHaveLength( 2 )

    // Again within the minute: that count is the answer. After it, a new one
    await publisher.recount_usage()
    expect( passes ).toHaveLength( 2 )
    clock += 61_000
    const later_on = publisher.recount_usage()
    await later()
    expect( passes ).toHaveLength( 3 )
    passes[2].resolve( { document: { status: `ok`, rows: [ 3 ] }, errors: [] } )
    await later_on

    // A count that fails tells whoever asked, and the next try counts again
    clock += 61_000
    const failing = publisher.recount_usage()
    await later()
    passes[3].reject( new Error( `no python3` ) )
    await expect( failing ).rejects.toThrow( `no python3` )
    expect( files.usage_stats ).toEqual( { status: `error`, rows: [ 3 ] } )
    const again = publisher.recount_usage()
    await later()
    passes[4].resolve( { document: { status: `ok`, rows: [ 4 ] }, errors: [] } )
    await again

} )

it( `publishes the subscriptions as a list, and an empty one when they can't be read`, async () => {

    const files = {}
    const row = { agent: `codex`, name: `work`, default: false, paused: false, added_at: null, expires_at: null, removable: true }
    await publisher_with( files, { sessions: () => [], subscriptions: () => [ row ] } ).publish_all()
    expect( files.fleet.subscriptions ).toEqual( [ row ] )

    await publisher_with( files, { sessions: () => [], subscriptions: () => {
        throw new Error( `broken file` )
    } } ).publish_all()
    expect( files.fleet.subscriptions ).toEqual( [] )

} )
