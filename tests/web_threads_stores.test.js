import { afterEach, describe, expect, it, setDefaultTimeout } from 'bun:test'

// Store writes fsync under a lock; a loaded host can push a test past Bun's 5 s default
setDefaultTimeout( 30_000 )
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { append_journal, read_journal, read_thread_meta, update_thread_meta, write_cursor, read_cursor } from '../src/threads/journal.js'
import { apply_queue_op, mark_delivered, mark_sending, mutate_queue, read_queue, seed_queue, settle_after_restart } from '../src/threads/queue.js'
import { add_ask, claim_deliveries, delivery_text, dismiss_ask, mark_ask_delivered, orphaned_claims, read_asks, repo_key_for, respond_ask } from '../src/asks/store.js'
import { begin_receipt, finish_receipt, read_receipt } from '../src/web_host/receipts.js'
import { drop_snooze, merge_notes, merge_snooze, patch_prefs, read_prefs, set_notify_level } from '../src/web_host/prefs.js'

const directories = []
const make_directory = () => {
    const directory = mkdtempSync( join( tmpdir(), `babysit-web-stores-` ) )
    directories.push( directory )
    return directory
}

afterEach( () => {
    while( directories.length ) rmSync( directories.pop(), { recursive: true, force: true } )
} )

describe( `journal`, () => {

    it( `appends, dedupes by source and keeps cursors and meta`, () => {
        const root = make_directory()
        append_journal( `t1`, [ { kind: `user`, text: `hi`, source_id: `s1` }, { kind: `reply`, text: `hello`, source_id: `s2` } ], { root } )
        const second = append_journal( `t1`, [ { kind: `reply`, text: `hello`, source_id: `s2` }, { kind: `event`, text: `restarted`, meta: { type: `restart` } } ], { root } )

        expect( second.map( entry => entry.kind ) ).toEqual( [ `event` ] )
        expect( read_journal( `t1`, { root } ).map( entry => entry.text ) ).toEqual( [ `hi`, `hello`, `restarted` ] )
        expect( read_journal( `t1`, { root, limit: 1 } ) ).toHaveLength( 1 )

        write_cursor( `t1`, `claude:abc.jsonl`, 1024, { root } )
        expect( read_cursor( `t1`, { root } ).sources ).toEqual( { 'claude:abc.jsonl': 1024 } )

        update_thread_meta( `t1`, { summary: `Tests pass` }, { root } )
        expect( read_thread_meta( `t1`, { root } ).summary ).toBe( `Tests pass` )
    } )

    it( `rejects unknown kinds and events`, () => {
        const root = make_directory()
        expect( () => append_journal( `t1`, [ { kind: `nope`, text: `x` } ], { root } ) ).toThrow()
        expect( () => append_journal( `t1`, [ { kind: `event`, text: `x`, meta: { type: `explode` } } ], { root } ) ).toThrow()
    } )

} )

describe( `queue`, () => {

    const add = ( id, extra = {} ) => ( { op: `add`, item: { id, text: `do ${ id }`, trigger: `idle`, ...extra } } )

    it( `applies operations and enforces one repeat item`, () => {
        const queue = { items: [] }
        apply_queue_op( queue, add( `a` ) )
        apply_queue_op( queue, add( `b`, { trigger: `repeat` } ) )
        expect( () => apply_queue_op( queue, add( `c`, { trigger: `repeat` } ) ) ).toThrow()
        apply_queue_op( queue, { op: `move`, item_id: `b`, to: 0 } )
        expect( queue.items.map( item => item.id ) ).toEqual( [ `b`, `a` ] )
        apply_queue_op( queue, { op: `update`, item: { id: `a`, trigger: `at`, at: `2026-12-01T07:00:00.000Z` } } )
        expect( queue.items[ 1 ] ).toMatchObject( { trigger: `at`, at: `2026-12-01T07:00:00.000Z`, state: `pending` } )
        apply_queue_op( queue, { op: `update`, item: { id: `a`, trigger: `idle` } } )
        expect( queue.items[ 1 ].at ).toBeUndefined()
        apply_queue_op( queue, { op: `pause` } )
        expect( queue.paused ).toBe( true )
        apply_queue_op( queue, { op: `remove`, item_id: `a` } )
        expect( queue.items.map( item => item.id ) ).toEqual( [ `b` ] )
    } )

    it( `moves items through sending, uncertain and delivered`, () => {
        const root = make_directory()
        mutate_queue( `t1`, queue => apply_queue_op( queue, add( `a` ) ), { root } )
        mutate_queue( `t1`, queue => apply_queue_op( queue, add( `r`, { trigger: `repeat` } ) ), { root } )

        mark_sending( `t1`, `a`, { root } )
        expect( () => mutate_queue( `t1`, queue => apply_queue_op( queue, { op: `remove`, item_id: `a` } ), { root } ) ).toThrow()

        settle_after_restart( `t1`, { root } )
        expect( read_queue( `t1`, { root } ).items[ 0 ].state ).toBe( `uncertain` )
        mutate_queue( `t1`, queue => apply_queue_op( queue, { op: `ack_uncertain`, item_id: `a`, resolution: `resend` } ), { root } )
        expect( read_queue( `t1`, { root } ).items[ 0 ].state ).toBe( `pending` )

        mark_sending( `t1`, `a`, { root } )
        mark_delivered( `t1`, `a`, { root } )
        mark_sending( `t1`, `r`, { root } )
        mark_delivered( `t1`, `r`, { root } )
        expect( read_queue( `t1`, { root } ).items.map( item => [ item.id, item.state ] ) ).toEqual( [ [ `r`, `pending` ] ] )
    } )

    it( `seeds once, so a deleted loop item stays deleted across launches`, () => {
        const root = make_directory()
        seed_queue( `t1`, [ { text: `Keep going`, trigger: `repeat` } ], { root } )
        const [ loop ] = read_queue( `t1`, { root } ).items
        expect( loop.source ).toBe( `loop` )

        mutate_queue( `t1`, queue => apply_queue_op( queue, { op: `remove`, item_id: loop.id } ), { root } )
        seed_queue( `t1`, [ { text: `Keep going`, trigger: `repeat` } ], { root } )
        expect( read_queue( `t1`, { root } ).items ).toEqual( [] )
    } )

    it( `does not lose concurrent edits`, async () => {
        const root = make_directory()
        await Promise.all( Array.from( { length: 20 }, ( _, i ) => Promise.resolve().then( () =>
            mutate_queue( `t1`, queue => apply_queue_op( queue, add( `i${ i }` ) ), { root } ) ) ) )
        const queue = read_queue( `t1`, { root } )
        expect( queue.items ).toHaveLength( 20 )
        expect( queue.rev ).toBe( 20 )
    } )

} )

describe( `asks`, () => {

    it( `answers survive without a live thread and are claimed exactly once`, () => {
        const root = make_directory()
        const repo = `/home/me/dev/api`
        const key = repo_key_for( repo )
        // Distinct clocks: asks sort by created_at, and a shared millisecond made the final order a coin flip
        const first = add_ask( { repo, thread_id: `t1`, babysit_id: `b1`, agent: `claude`, text: `Use Postgres or SQLite?` }, { root, now: () => 1_000 } )
        const second = add_ask( { repo, thread_id: `t1`, babysit_id: `b1`, agent: `claude`, text: `Drop the v1 API?` }, { root, now: () => 2_000 } )

        respond_ask( key, first.id, `Postgres`, { root } )
        dismiss_ask( key, second.id, { root } )
        expect( () => respond_ask( key, second.id, `late`, { root } ) ).toThrow()

        // t1 is gone; t2 is the only live thread in the repo, so it takes the answer
        const claimed = claim_deliveries( key, `t2`, { live_threads: new Set( [ `t2` ] ), root } )
        expect( claimed.map( ask => ask.id ) ).toEqual( [ first.id ] )
        expect( delivery_text( claimed[ 0 ] ) ).toBe( `This is a response to your note: Use Postgres or SQLite?\n\nPostgres` )
        expect( claim_deliveries( key, `t3`, { live_threads: new Set( [ `t2`, `t3` ] ), root } ) ).toEqual( [] )

        // Claimed but never enqueued (crash): repaired on the next start
        expect( orphaned_claims( key, `t2`, new Set(), { root } ).map( ask => ask.id ) ).toEqual( [ first.id ] )
        mark_ask_delivered( key, first.id, { root } )
        expect( orphaned_claims( key, `t2`, new Set(), { root } ) ).toEqual( [] )
        expect( read_asks( key, { root } ).asks.map( ask => ask.status ) ).toEqual( [ `resolved`, `dismissed` ] )
    } )

    it( `asks added in the same millisecond keep their order when one closes`, () => {
        const root = make_directory()
        const repo = `/home/me/dev/api`
        const key = repo_key_for( repo )
        const now = () => 1_800_000_000_000
        const first = add_ask( { repo, thread_id: `t1`, babysit_id: `b1`, agent: `claude`, text: `One?` }, { root, now } )
        const second = add_ask( { repo, thread_id: `t1`, babysit_id: `b1`, agent: `claude`, text: `Two?` }, { root, now } )
        respond_ask( key, first.id, `yes`, { root } )
        dismiss_ask( key, second.id, { root } )
        expect( read_asks( key, { root } ).asks.map( ask => ask.id ) ).toEqual( [ first.id, second.id ] )
    } )

    it( `a live asking thread keeps its own answer`, () => {
        const root = make_directory()
        const repo = `/r`
        const key = repo_key_for( repo )
        const ask = add_ask( { repo, thread_id: `t1`, babysit_id: `b1`, agent: `codex`, text: `ok?` }, { root } )
        respond_ask( key, ask.id, `yes`, { root } )
        expect( claim_deliveries( key, `t2`, { live_threads: new Set( [ `t1`, `t2` ] ), root } ) ).toEqual( [] )
        expect( claim_deliveries( key, `t1`, { live_threads: new Set( [ `t1`, `t2` ] ), root } ) ).toHaveLength( 1 )
    } )

} )

describe( `receipts and prefs`, () => {

    it( `claims a request id once and reports the stored outcome on retry`, () => {
        const root = make_directory()
        const id = `9b2f6a1e-3c4d-4e5f-8a6b-7c8d9e0f1a2b`
        expect( begin_receipt( id, { kind: `launch` }, { root } ).fresh ).toBe( true )
        const retry = begin_receipt( id, { kind: `launch` }, { root } )
        expect( retry.fresh ).toBe( false )
        expect( retry.receipt.state ).toBe( `claimed` )
        finish_receipt( id, { status: `done`, message: `Launched`, ref: { babysit_id: `b9` } }, { root } )
        expect( read_receipt( id, { root } ) ).toMatchObject( { state: `done`, ref: { babysit_id: `b9` } } )
    } )

    it( `sheds a stale density and the round 6 marker, and ignores density from older clients`, () => {
        const path = join( make_directory(), `prefs.json` )
        writeFileSync( path, JSON.stringify( { compact_default_applied: true, view: { sort: `state`, density: `comfortable` } } ) )

        // Old store: other view keys survive, the dead ones never surface
        expect( read_prefs( { path } ).view ).toMatchObject( { sort: `state` } )
        expect( read_prefs( { path } ).view ).not.toHaveProperty( `density` )
        expect( read_prefs( { path } ) ).not.toHaveProperty( `compact_default_applied` )

        // An older client spreading density into its view patch is accepted, not stored
        const written = patch_prefs( { view: { sort: `recent`, density: `compact` } }, { path } )
        expect( written.view ).toMatchObject( { sort: `recent` } )
        expect( written.view ).not.toHaveProperty( `density` )
        expect( written ).not.toHaveProperty( `compact_default_applied` )
        expect( () => patch_prefs( { view: { density: `bogus` } }, { path } ) ).not.toThrow()
    } )

    it( `sheds the brief's brief_seen_at and last_active_at, and rejects them from older clients`, () => {
        const path = join( make_directory(), `prefs.json` )
        writeFileSync( path, JSON.stringify( { brief_seen_at: `2026-11-30T00:00:00.000Z`, last_active_at: `2026-11-30T00:00:00.000Z`, pins: [ `t1` ] } ) )

        // The brief is gone: its markers never surface, other keys survive
        expect( read_prefs( { path } ) ).not.toHaveProperty( `brief_seen_at` )
        expect( read_prefs( { path } ) ).not.toHaveProperty( `last_active_at` )
        expect( read_prefs( { path } ).pins ).toEqual( [ `t1` ] )

        // The next write drops them from the store; a stale tab's patches are refused
        const written = patch_prefs( { pins: [] }, { path } )
        expect( written ).not.toHaveProperty( `brief_seen_at` )
        expect( written ).not.toHaveProperty( `last_active_at` )
        expect( () => patch_prefs( { brief_seen_at: `2026-12-01T00:00:00.000Z` }, { path } ) ).toThrow()
        expect( () => patch_prefs( { last_active_at: `2026-12-01T00:00:00.000Z` }, { path } ) ).toThrow()

        // Notification writes shed them too
        writeFileSync( path, JSON.stringify( { brief_seen_at: `2026-11-30T00:00:00.000Z`, last_active_at: `2026-11-30T00:00:00.000Z` } ) )
        set_notify_level( `t1`, `mute`, { path } )
        const on_disk = JSON.parse( readFileSync( path, `utf8` ) )
        expect( on_disk ).not.toHaveProperty( `brief_seen_at` )
        expect( on_disk ).not.toHaveProperty( `last_active_at` )
        expect( on_disk.notify ).toEqual( { t1: `mute` } )
    } )

    it( `merges view prefs and stores notify levels`, () => {
        const path = join( make_directory(), `prefs.json` )
        patch_prefs( { view: { sort: `state` } }, { path } )
        patch_prefs( { view: { group_repo: true }, pins: [ `t1` ] }, { path } )
        set_notify_level( `t1`, `mute`, { path } )
        const prefs = read_prefs( { path } )
        expect( prefs.view ).toMatchObject( { sort: `state`, group_repo: true } )
        expect( prefs.pins ).toEqual( [ `t1` ] )
        expect( prefs.notify ).toEqual( { t1: `mute` } )
        expect( () => patch_prefs( { view: { sort: `random` } }, { path } ) ).toThrow()
        // Round 5 toggles: defaults, then the whole normalized view the client sends
        expect( prefs.view ).toMatchObject( { where_rail: true, include_loops: false, include_quiet: false } )
        patch_prefs( { view: { ...prefs.view, where_rail: false, include_loops: true, include_quiet: true } }, { path } )
        expect( read_prefs( { path } ).view ).toMatchObject( { sort: `state`, where_rail: false, include_loops: true, include_quiet: true } )
        expect( () => patch_prefs( { view: { include_loops: `yes` } }, { path } ) ).toThrow( /include_loops/ )
    } )

    it( `mutes "idle" by default; the muted list replaces whole and rejects bad regexes`, () => {
        const path = join( make_directory(), `prefs.json` )
        expect( read_prefs( { path } ).muted ).toEqual( [ `idle` ] )
        patch_prefs( { muted: [ `idle`, `/^no changes/i` ] }, { path } )
        expect( read_prefs( { path } ).muted ).toEqual( [ `idle`, `/^no changes/i` ] )
        patch_prefs( { muted: [] }, { path } )
        expect( read_prefs( { path } ).muted ).toEqual( [] )
        expect( () => patch_prefs( { muted: [ `/(/` ] }, { path } ) ).toThrow( /regex/ )
        expect( () => patch_prefs( { muted: [ `  ` ] }, { path } ) ).toThrow( /muted/ )
        expect( () => patch_prefs( { muted: `idle` }, { path } ) ).toThrow( /muted/ )
        expect( () => patch_prefs( { muted: [ `/(a+)+$/` ] }, { path } ) ).toThrow( /repeated group/ )
        expect( () => patch_prefs( { muted: [ `idle`, `idle` ] }, { path } ) ).toThrow( /Duplicate/ )
    } )

    it( `sheds junk muted patterns on read, so a bad store never blocks a save`, () => {
        const path = join( make_directory(), `prefs.json` )
        writeFileSync( path, JSON.stringify( { muted: [ `idle`, `idle`, `...`, `/(/`, 4, `done` ] } ) )
        expect( read_prefs( { path } ).muted ).toEqual( [ `idle`, `done` ] )
        writeFileSync( path, JSON.stringify( { muted: `idle` } ) )
        expect( read_prefs( { path } ).muted ).toEqual( [ `idle` ] )
    } )

    it( `merges snoozes per thread, null clears, the host stamps at`, () => {
        const path = join( make_directory(), `prefs.json` )
        expect( read_prefs( { path } ).snooze ).toEqual( {} )
        patch_prefs( { snooze: { t1: { until: `2026-12-11T09:00:00.000Z` } } }, { path } )
        patch_prefs( { snooze: { t2: { until: `2026-12-14T09:00:00.000Z` } } }, { path } )
        const both = read_prefs( { path } ).snooze
        expect( Object.keys( both ).sort() ).toEqual( [ `t1`, `t2` ] )
        expect( both.t1.until ).toBe( `2026-12-11T09:00:00.000Z` )
        expect( typeof both.t1.at ).toBe( `string` )
        patch_prefs( { snooze: { t1: null } }, { path } )
        expect( Object.keys( read_prefs( { path } ).snooze ) ).toEqual( [ `t2` ] )
        expect( () => patch_prefs( { snooze: { t3: { until: `soon` } } }, { path } ) ).toThrow()
    } )

    it( `caps snoozes: woken go first, running ones stay, the new one always lands`, () => {
        const now = Date.UTC( 2026, 11, 10 )
        const iso = ms => new Date( ms ).toISOString()
        // 150 running (set at increasing times) + 50 woken
        const running = Array.from( { length: 150 }, ( _, index ) => [ `r${ index }`, { until: iso( now + 3_600_000 ), at: iso( now - ( 150 - index ) * 60_000 ) } ] )
        const woken = Array.from( { length: 50 }, ( _, index ) => [ `w${ index }`, { until: iso( now - ( index + 1 ) * 60_000 ), at: iso( now - 86_400_000 ) } ] )
        const merged = merge_snooze( Object.fromEntries( [ ...running, ...woken ] ), { fresh: { until: iso( now + 60_000 ) } }, now )
        expect( Object.keys( merged ) ).toHaveLength( 200 )
        expect( merged ).toHaveProperty( `fresh` )
        expect( running.every( ( [ id ] ) => id in merged ) ).toBe( true )
        // The woken one awake longest is the one dropped
        expect( merged ).not.toHaveProperty( `w49` )
        expect( merged ).toHaveProperty( `w0` )
    } )

    it( `a corrupt snooze store never wedges writes, and until is clamped to a year`, () => {
        const path = join( make_directory(), `prefs.json` )
        writeFileSync( path, JSON.stringify( { snooze: { a: null, b: { until: `x` }, c: 5, ok: { until: `2026-12-11T09:00:00.000Z`, at: `2026-12-10T09:00:00.000Z` } } } ) )
        expect( Object.keys( read_prefs( { path } ).snooze ) ).toEqual( [ `ok` ] )
        expect( () => patch_prefs( { snooze: { t1: { until: `2026-12-12T09:00:00.000Z` } } }, { path } ) ).not.toThrow()
        expect( Object.keys( read_prefs( { path } ).snooze ).sort() ).toEqual( [ `ok`, `t1` ] )

        const far = merge_snooze( {}, { t2: { until: `2099-01-01T00:00:00.000Z` } }, Date.UTC( 2026, 11, 10 ) )
        expect( Date.parse( far.t2.until ) ).toBe( Date.UTC( 2026, 11, 10 ) + 366 * 86_400_000 )
    } )

    it( `a snooze with no end is stored as null, never wakes and survives the cap`, () => {
        const path = join( make_directory(), `prefs.json` )
        patch_prefs( { snooze: { t1: { until: null } } }, { path } )
        expect( read_prefs( { path } ).snooze.t1.until ).toBe( null )
        const woken = Object.fromEntries( Array.from( { length: 250 }, ( _, index ) => [ `w${ index }`, { until: `2026-12-01T09:00:00.000Z`, at: `2026-11-30T09:00:00.000Z` } ] ) )
        const merged = merge_snooze( { ...woken, kept: { until: null, at: `2026-01-01T09:00:00.000Z` } }, { fresh: { until: null } }, Date.UTC( 2026, 11, 10 ) )
        expect( [ merged.kept?.until, merged.fresh?.until ] ).toEqual( [ null, null ] )
        expect( drop_snooze( `t1`, { path } ) ).toBe( true )
    } )

    it( `drop_snooze clears one thread's snooze, and never writes a store without one`, () => {
        const path = join( make_directory(), `prefs.json` )
        expect( drop_snooze( `t1`, { path } ) ).toBe( false )
        expect( existsSync( path ) ).toBe( false )
        patch_prefs( { snooze: { t1: { until: `2099-01-01T00:00:00.000Z` }, t2: { until: `2099-01-01T00:00:00.000Z` } } }, { path } )
        expect( drop_snooze( `t1`, { path } ) ).toBe( true )
        expect( Object.keys( read_prefs( { path } ).snooze ) ).toEqual( [ `t2` ] )
    } )

    it( `stores per-section views whole, apart from the Threads view`, () => {
        const path = join( make_directory(), `prefs.json` )
        expect( read_prefs( { path } ).sections ).toEqual( {} )
        patch_prefs( { view: { sort: `state` } }, { path } )
        patch_prefs( { sections: { loops: { sort: `next`, group_repo: false }, archive: { sort: `size`, group_repo: true } } }, { path } )
        const prefs = read_prefs( { path } )
        expect( prefs.sections ).toEqual( { loops: { sort: `next`, group_repo: false }, archive: { sort: `size`, group_repo: true } } )
        expect( prefs.view.sort ).toBe( `state` )
        // A section takes only its own sorts
        expect( () => patch_prefs( { sections: { needs: { sort: `size` } } }, { path } ) ).toThrow( /Invalid sort/ )
        // Per id and per field: a partial patch from another device keeps the rest
        patch_prefs( { sections: { needs: { sort: `recent` } } }, { path } )
        patch_prefs( { sections: { loops: { sort: `state` } } }, { path } )
        expect( read_prefs( { path } ).sections ).toEqual( { loops: { sort: `state`, group_repo: false }, archive: { sort: `size`, group_repo: true }, needs: { sort: `recent` } } )
    } )

    it( `drops malformed stored sections`, () => {
        const path = join( make_directory(), `prefs.json` )
        writeFileSync( path, JSON.stringify( { sections: { loops: [ 1 ], bogus: { sort: `x` }, archive: { sort: `size` } } } ) )
        expect( read_prefs( { path } ).sections ).toEqual( { archive: { sort: `size` } } )
        writeFileSync( path, JSON.stringify( { sections: 5 } ) )
        expect( read_prefs( { path } ).sections ).toEqual( {} )
    } )

    it( `merges notes to self per thread, deletes on null and validates them`, () => {
        const path = join( make_directory(), `prefs.json` )
        expect( read_prefs( { path } ).notes ).toEqual( {} )
        patch_prefs( { notes: { t1: { text: `  flip DNS  `, at: `2026-12-02T10:00:00.000Z` } } }, { path } )
        patch_prefs( { notes: { t2: { text: `delete old worker`, at: `2026-12-02T11:00:00.000Z` } } }, { path } )
        // Text is trimmed; the host stamps `at`, whatever the client sent
        const notes = read_prefs( { path } ).notes
        expect( notes.t1.text ).toBe( `flip DNS` )
        expect( notes.t2.text ).toBe( `delete old worker` )
        expect( Math.abs( Date.parse( notes.t1.at ) - Date.now() ) ).toBeLessThan( 60_000 )
        expect( read_prefs( { path } ) ).not.toHaveProperty( `compact_default_applied` )
        expect( patch_prefs( { pins: [] }, { path } ) ).not.toHaveProperty( `compact_default_applied` )
        patch_prefs( { notes: { t1: null } }, { path } )
        expect( Object.keys( read_prefs( { path } ).notes ) ).toEqual( [ `t2` ] )
        expect( () => patch_prefs( { notes: { t3: { text: `x`.repeat( 2_001 ), at: `2026-12-02T11:00:00.000Z` } } }, { path } ) ).toThrow( /too long/ )
        expect( () => patch_prefs( { notes: { t3: { text: `   `, at: `2026-12-02T11:00:00.000Z` } } }, { path } ) ).toThrow( /empty/ )
        // `at` is optional (host stamps it)
        patch_prefs( { notes: { t3: { text: `ok` } } }, { path } )
        expect( read_prefs( { path } ).notes.t3.text ).toBe( `ok` )
        expect( () => patch_prefs( { notes: { t3: { text: `ok`, at: `2026-12-02T11:00:00.000Z`, agent: true } } }, { path } ) ).toThrow()
    } )

    it( `keeps the newest notes past the cap, never the one just written, and ignores client clocks`, () => {
        const stored = Object.fromEntries( Array.from( { length: 200 }, ( _, index ) => [ `t${ index }`, { text: `n`, at: new Date( 1_700_000_000_000 + index * 1_000 ).toISOString() } ] ) )

        // A skewed client clock (ancient `at`) can't get its own note evicted
        const merged = merge_notes( stored, { fresh: { text: `newest`, at: `2000-01-01T00:00:00.000Z` } }, 1_600_000_000_000 )
        expect( Object.keys( merged ) ).toHaveLength( 200 )
        expect( merged.fresh ).toEqual( { text: `newest`, at: new Date( 1_600_000_000_000 ).toISOString() } )
        expect( merged.t0 ).toBeUndefined()

        // Blank text deletes, like null
        expect( merge_notes( { a: { text: `x`, at: `2026-01-01T00:00:00.000Z` } }, { a: { text: `  ` } } ) ).toEqual( {} )
    } )

    it( `stores saved prompts and separate last-used defaults for threads and new-thread launches`, () => {
        const path = join( make_directory(), `prefs.json` )
        // A new install starts with the bundled ones; deleting them sticks
        expect( read_prefs( { path } ) ).toMatchObject( { prompts: [ { name: `remindme` }, { name: `safeclose` } ], last_prompt: null, last_launch_prompt: null } )
        patch_prefs( { prompts: [] }, { path } )
        expect( read_prefs( { path } ).prompts ).toEqual( [] )
        const prompts = [ { id: `p1`, name: `Keep going`, body: `Keep going` }, { id: `p2`, name: `Review`, body: `Review\nthe diff` } ]
        patch_prefs( { prompts, last_prompt: `p2`, last_launch_prompt: `p1` }, { path } )
        expect( read_prefs( { path } ) ).toMatchObject( { prompts, last_prompt: `p2`, last_launch_prompt: `p1` } )
        patch_prefs( { last_prompt: null }, { path } )
        expect( read_prefs( { path } ) ).toMatchObject( { last_prompt: null, last_launch_prompt: `p1` } )
        patch_prefs( { last_launch_prompt: null }, { path } )
        expect( read_prefs( { path } ).last_launch_prompt ).toBe( null )
        // Missing fields, bad ids, duplicates, extra keys and empty bodies are refused
        for( const bad of [
            [ { id: `p1`, name: `x` } ],
            [ { id: `a/b`, name: `x`, body: `y` } ],
            [ { id: `p1`, name: `x`, body: `y` }, { id: `p1`, name: `z`, body: `w` } ],
            [ { id: `p1`, name: `x`, body: `y`, extra: 1 } ],
            [ { id: `p1`, name: `x`, body: `  ` } ],
        ] ) expect( () => patch_prefs( { prompts: bad }, { path } ) ).toThrow()
        expect( () => patch_prefs( { last_prompt: `a/b` }, { path } ) ).toThrow()
        expect( () => patch_prefs( { last_launch_prompt: `a/b` }, { path } ) ).toThrow()
    } )

} )
