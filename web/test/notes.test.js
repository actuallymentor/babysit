import assert from 'node:assert/strict'
import test from 'node:test'
import { normalize_prefs } from '../src/modules/data.js'
import { validate_prefs_patch } from '../server/protocol.js'

test( `prefs normalize: notes keep text + time, blank ones drop, a stale density never surfaces`, () => {
    const prefs = normalize_prefs( { notes: {
        t1: { text: `flip DNS`, at: `2026-12-02T10:00:00.000Z` },
        t2: { text: `   `, at: `2026-12-02T10:00:00.000Z` },
        t3: null,
        t4: { text: `already normalized`, at: 1_700_000_000_000 },
    } } )
    assert.deepEqual( prefs.notes, {
        t1: { text: `flip DNS`, at: Date.parse( `2026-12-02T10:00:00.000Z` ) },
        t4: { text: `already normalized`, at: 1_700_000_000_000 },
    } )
    // Rows are always one line: a stored density from older clients is dropped, and still accepted on the wire
    assert.equal( `density` in normalize_prefs( { view: { density: `comfortable` } } ).view, false )
    assert.doesNotThrow( () => validate_prefs_patch( { view: { sort: `recent`, density: `comfortable` } } ) )
    assert.deepEqual( normalize_prefs( null ).notes, {} )
} )

test( `server protocol accepts note patches and rejects bad ones`, () => {
    assert.doesNotThrow( () => validate_prefs_patch( { notes: { t1: { text: `ok`, at: `2026-12-02T10:00:00.000Z` }, t2: null } } ) )
    assert.doesNotThrow( () => validate_prefs_patch( { notes: { t1: { text: `x`.repeat( 2_000 ), at: `2026-12-02T10:00:00.000Z` } } } ) )
    assert.throws( () => validate_prefs_patch( { notes: { t1: { text: `x`.repeat( 2_001 ), at: `2026-12-02T10:00:00.000Z` } } } ), /too long/ )
    assert.throws( () => validate_prefs_patch( { notes: { t1: `text` } } ), /Invalid note/ )
    assert.throws( () => validate_prefs_patch( { notes: { 'bad id!': null } } ), /Invalid notes/ )
} )

test( `note_parts: links become parts, trailing punctuation stays text`, async () => {
    const { note_parts } = await import( '../src/modules/notes.js' )
    assert.deepEqual( note_parts( `see https://example.com/a?b=1. then` ), [
        { text: `see ` },
        { text: `https://example.com/a?b=1`, url: `https://example.com/a?b=1` },
        { text: `. then` },
    ] )
    assert.deepEqual( note_parts( `plain` ), [ { text: `plain` } ] )
    assert.deepEqual( note_parts( `` ), [] )
    // Only http(s): no javascript: or other schemes
    assert.deepEqual( note_parts( `javascript:alert(1)` ), [ { text: `javascript:alert(1)` } ] )
} )

test( `note_parts: a link keeps a ")" it opened, a wrapping one stays text`, async () => {
    const { note_parts } = await import( '../src/modules/notes.js' )
    assert.deepEqual( note_parts( `see https://en.wikipedia.org/wiki/Foo_(bar) ok` )[ 1 ], { text: `https://en.wikipedia.org/wiki/Foo_(bar)`, url: `https://en.wikipedia.org/wiki/Foo_(bar)` } )
    assert.deepEqual( note_parts( `(see https://x.com/a)` ), [ { text: `(see ` }, { text: `https://x.com/a`, url: `https://x.com/a` }, { text: `)` } ] )
} )

test( `note_cap: 2000 only on hosts advertising long_notes, 500 otherwise and while loading`, async () => {
    const { note_cap } = await import( '../src/modules/notes.js' )
    assert.equal( note_cap( { host_features: [ `prompts`, `sections`, `long_notes` ] } ), 2_000 )
    assert.equal( note_cap( { host_features: [ `prompts`, `sections` ] } ), 500 )
    assert.equal( note_cap( null ), 500 )
    assert.equal( note_cap( { host_features: [ `long_notes` ] }, false ), 500, `a cached fleet is not proof` )
} )

test( `note_parts: scheme matches in any case`, async () => {
    const { note_parts } = await import( '../src/modules/notes.js' )
    assert.equal( note_parts( `HTTPS://Example.com/x` )[ 0 ].url, `HTTPS://Example.com/x` )
} )
