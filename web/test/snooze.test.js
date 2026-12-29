import assert from 'node:assert/strict'
import test from 'node:test'
import { MAX_SNOOZE_MS, clock, parse_until, read_until, snooze_state, until_in, until_label } from '../src/modules/snooze.js'
import { build_rows, column_of, glyph_state, rank_needs } from '../src/modules/triage.js'
import { normalize_prefs, normalize_session } from '../src/modules/data.js'
import { sort_needs } from '../src/modules/sections.js'
import { need_for, needs_you } from '../server/views.js'
import { validate_prefs_patch } from '../server/protocol.js'

// Thu 10 Dec 2026, 10:40 local
const NOW = new Date( 2026, 11, 10, 10, 40 ).getTime()
const at = ( day, hour, minute = 0 ) => new Date( 2026, 11, day, hour, minute ).getTime()
const HOUR = 3_600_000
const DAY = 24 * HOUR

// ── Parsing ─────────────────────────────────────────────────────────

test( `durations read as now + length`, () => {
    assert.equal( parse_until( `2h`, NOW ), NOW + 2 * HOUR )
    assert.equal( parse_until( `45m`, NOW ), NOW + 45 * 60_000 )
    assert.equal( parse_until( `1h30m`, NOW ), NOW + 1.5 * HOUR )
    assert.equal( parse_until( `in 3 days`, NOW ), NOW + 72 * HOUR )
    assert.equal( parse_until( `for 1 week`, NOW ), NOW + 168 * HOUR )
} )

test( `moments read as local times`, () => {
    assert.equal( parse_until( `tomorrow`, NOW ), at( 11, 9 ) )
    assert.equal( parse_until( `tomorrow 14:30`, NOW ), at( 11, 14, 30 ) )
    assert.equal( parse_until( `fri 2pm`, NOW ), at( 11, 14 ) )
    assert.equal( parse_until( `next monday`, NOW ), at( 14, 9 ) )
    assert.equal( parse_until( `tonight`, NOW ), at( 10, 20 ) )
    assert.equal( parse_until( `mon at 8:30`, NOW ), at( 14, 8, 30 ) )
    assert.equal( parse_until( `tonight 8`, NOW ), at( 10, 20 ) )
    assert.equal( parse_until( `tonight 21:15`, NOW ), at( 10, 21, 15 ) )
    assert.equal( parse_until( `tonight 11pm`, NOW ), at( 10, 23 ) )
    assert.equal( read_until( `tonight 8am`, NOW ).past, true )
} )

test( `a weekday that is today means next week`, () => {
    assert.equal( parse_until( `thursday`, NOW ), at( 17, 9 ) )
} )

test( `a bare time rolls to tomorrow once past`, () => {
    assert.equal( parse_until( `18:30`, NOW ), at( 10, 18, 30 ) )
    assert.equal( parse_until( `9`, NOW ), at( 11, 9 ) )
    assert.equal( parse_until( `9am`, NOW ), at( 11, 9 ) )
} )

test( `a named day already past is past, not moved; huge lengths don't read`, () => {
    const late = at( 10, 21 )
    for( const input of [ `today`, `tonight`, `today 8:00` ] ) assert.deepEqual( read_until( input, late ), { at: null, past: true, far: false }, input )
    assert.equal( parse_until( `today 22:00`, late ), at( 10, 22 ) )
    // A bare time still rolls: that's what people mean
    assert.equal( parse_until( `8:00`, late ), at( 11, 8 ) )
    assert.equal( parse_until( `99999999d`, NOW ), null )
    assert.equal( parse_until( `400d`, NOW ), null )
    assert.equal( parse_until( `52w`, NOW ), NOW + 52 * 7 * 24 * HOUR )
    assert.ok( 52 * 7 * 24 * HOUR <= MAX_SNOOZE_MS )
} )

test( `junk and zero don't read`, () => {
    for( const input of [ ``, `xyz`, `fri junk`, `25:00`, `0m`, `13pm`, `2 parsecs`, `tu` ] ) assert.equal( parse_until( input, NOW ), null, input )
} )

// ── Reach and labels ──────────────────────────────────────────────

test( `a tighter reach: too far is flagged, not read`, () => {
    const week = 7 * 24 * HOUR
    assert.deepEqual( read_until( `3d`, NOW, week ), { at: NOW + 3 * 24 * HOUR, past: false, far: false } )
    assert.deepEqual( read_until( `2 weeks`, NOW, week ), { at: null, past: false, far: true } )
} )

test( `labels shrink with distance`, () => {
    assert.equal( until_label( at( 10, 14 ), NOW ), clock( at( 10, 14 ) ) )
    assert.equal( until_label( at( 11, 9 ), NOW ), `Tomorrow ${ clock( at( 11, 9 ) ) }` )
    assert.equal( until_label( at( 14, 9 ), NOW ), `${ new Date( at( 14, 9 ) ).toLocaleDateString( [], { weekday: `short` } ) } ${ clock( at( 14, 9 ) ) }` )
    assert.match( until_label( at( 24, 9 ), NOW ), /24/ )
    assert.equal( until_in( NOW + 45 * 60_000, NOW ), `in 45m` )
    assert.equal( until_in( NOW + 200 * 60_000, NOW ), `in 3h 20m` )
    assert.equal( until_in( NOW + 26 * HOUR, NOW ), `in 26h` )
    assert.equal( until_in( NOW + 72 * HOUR, NOW ), `in 3 days` )
    // No leading zero on 12-hour clocks: `9:00 AM`, never `09:00 AM`
    assert.doesNotMatch( clock( at( 11, 9 ) ), /^0\d.*[AP]M/ )
} )

// ── State ───────────────────────────────────────────────────────────

const prefs = snooze => normalize_prefs( { snooze } )

test( `state: snoozed before until, woke after, null without`, () => {
    const p = prefs( { a: { until: new Date( NOW + HOUR ).toISOString() }, b: { until: new Date( NOW - HOUR ).toISOString() }, c: { until: `nonsense` } } )
    assert.equal( snooze_state( p, `a`, NOW ), `snoozed` )
    assert.equal( snooze_state( p, `b`, NOW ), `woke` )
    assert.equal( snooze_state( p, `c`, NOW ), null )
    assert.equal( snooze_state( p, `d`, NOW ), null )
} )

// ── Client rows ─────────────────────────────────────────────────────

const session = ( thread_id, fields = {} ) => normalize_session( { session_id: `s-${ thread_id }`, thread_id, name: thread_id, agent: `claude`, directory: `/r/babysit`, activity: `idle`, ...fields } )

test( `rows: snoozed leaves Needs you for Idle, woke tops Needs you`, () => {
    const p = prefs( { asking: { until: new Date( NOW + HOUR ).toISOString() }, running: { until: new Date( NOW + HOUR ).toISOString() }, back: { until: new Date( NOW - HOUR ).toISOString() } } )
    const sessions = [ session( `asking`, { needs: `question` } ), session( `running`, { activity: `running` } ), session( `back` ), session( `other`, { needs: `question` } ) ]
    const server = new Map( [ [ `s-asking`, `question` ], [ `s-other`, `question` ] ] )
    const rows = build_rows( sessions, p, [], server, NOW )
    const by = Object.fromEntries( rows.map( row => [ row.thread_id, row ] ) )

    assert.equal( by.asking.needs, null )
    assert.equal( by.asking.snoozed, NOW + HOUR )
    assert.equal( column_of( by.asking ), `idle` )
    assert.equal( column_of( by.running ), `idle` )
    assert.equal( by.back.needs, `woke` )
    assert.equal( by.back.snoozed, null )
    assert.deepEqual( rank_needs( rows, [ `s-other` ] ).map( row => row.thread_id ), [ `back`, `other` ] )
} )

test( `rows: snoozed keeps its real need as held; server woke falls back once cleared locally`, () => {
    const p = prefs( { asking: { until: new Date( NOW + HOUR ).toISOString() } } )
    const [ held ] = build_rows( [ session( `asking`, { needs: `question` } ) ], p, [], new Map(), NOW )
    assert.equal( held.held, `question` )
    // The host still says woke, but this device already cleared it: the question shows
    const [ cleared ] = build_rows( [ session( `back`, { needs: `question` } ) ], prefs( {} ), [], new Map( [ [ `s-back`, `woke` ] ] ), NOW )
    assert.equal( cleared.needs, `question` )
    // A loop too: the server's woke never lingers on its glyph once cleared here
    const [ loop ] = build_rows( [ session( `loop`, { loop: true } ) ], prefs( {} ), [], new Map( [ [ `s-loop`, `woke` ] ] ), NOW )
    assert.notEqual( loop.raw_need, `woke` )
    assert.notEqual( glyph_state( loop ), `woke` )
} )

test( `rows: a need the server hasn't ranked yet (just unsnoozed) sorts after its order, not above`, () => {
    const rows = build_rows( [ session( `fresh`, { needs: `done` } ), session( `asked`, { needs: `question` } ) ], prefs( {} ), [], null, NOW )
    assert.deepEqual( rank_needs( rows, [ `s-asked` ] ).map( row => row.thread_id ), [ `asked`, `fresh` ] )
} )

test( `sidebar Recent sort keeps woken snoozes first`, () => {
    const rows = [ { needs: `question`, recent_at: NOW }, { needs: `woke`, recent_at: NOW - DAY } ]
    assert.deepEqual( sort_needs( rows, `recent` ).map( row => row.needs ), [ `woke`, `question` ] )
} )

test( `rows: a woken snooze shows even when muted`, () => {
    const p = normalize_prefs( { notify: { back: `mute` }, snooze: { back: { until: new Date( NOW - HOUR ).toISOString() } } } )
    const rows = build_rows( [ session( `back` ) ], p, [], null, NOW )
    assert.deepEqual( rank_needs( rows ).map( row => row.needs ), [ `woke` ] )
} )

// ── Server views ────────────────────────────────────────────────────

test( `server: snoozed has no need, woke ranks above a question`, () => {
    const published = { snooze: { a: { until: new Date( NOW + HOUR ).toISOString() }, b: { until: new Date( NOW - HOUR ).toISOString() } } }
    assert.equal( need_for( { thread_id: `a`, needs: `question` }, published, NOW ), null )
    assert.equal( need_for( { thread_id: `b` }, published, NOW ), `woke` )
    const realNow = Date.now
    Date.now = () => NOW
    try {
        const ranked = needs_you( [ { session_id: `sc`, thread_id: `c`, needs: `question` }, { session_id: `sb`, thread_id: `b` }, { session_id: `sa`, thread_id: `a`, needs: `ask` } ], published )
        assert.deepEqual( ranked.map( entry => [ entry.thread_id, entry.need ] ), [ [ `b`, `woke` ], [ `c`, `question` ] ] )
    } finally {
        Date.now = realNow
    }
} )

// ── Protocol ────────────────────────────────────────────────────────

test( `prefs patch: snooze takes { until } or null per thread`, () => {
    assert.doesNotThrow( () => validate_prefs_patch( { snooze: { t1: { until: new Date( NOW ).toISOString() }, t2: null } } ) )
    assert.throws( () => validate_prefs_patch( { snooze: { t1: { until: `soon` } } } ), /Invalid time/ )
    assert.throws( () => validate_prefs_patch( { snooze: { t1: { until: new Date( NOW ).toISOString(), extra: 1 } } } ) )
    assert.throws( () => validate_prefs_patch( { snooze: { t1: 5 } } ), /Invalid snooze/ )
    assert.throws( () => validate_prefs_patch( { snooze: [] } ), /Invalid snooze/ )
} )

// ── Kept in Idle: no end time ───────────────────────────────────────

test( `until: null keeps a thread in Idle for good, on the server and here`, () => {
    const wire = { snooze: { t1: { until: null } } }
    assert.doesNotThrow( () => validate_prefs_patch( wire ) )

    const later = NOW + 5 * 366 * DAY
    assert.equal( need_for( { thread_id: `t1`, needs: `question` }, wire, later ), null )

    // Normalizing twice (the local patch goes over the host's copy) keeps it
    const prefs = normalize_prefs( normalize_prefs( wire ) )
    const session = normalize_session( { session_id: `s1`, thread_id: `t1`, name: `one`, live: true, activity: `running`, needs: `question` } )
    const [ row ] = build_rows( [ session ], prefs, [], null, later )
    assert.equal( row.snoozed, `kept` )
    assert.equal( column_of( row ), `idle` )
    assert.deepEqual( rank_needs( [ row ] ), [] )
} )
