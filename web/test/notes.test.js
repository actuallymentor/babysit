import assert from 'node:assert/strict'
import test from 'node:test'
import { normalize_prefs } from '../src/modules/data.js'
import { validate_prefs_patch } from '../server/protocol.js'

test( `prefs normalize: notes keep text + time, blank ones drop, compact is the default density`, () => {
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
    assert.equal( normalize_prefs( null ).view.density, `compact` )
    assert.equal( normalize_prefs( { view: { density: `comfortable` } } ).view.density, `comfortable` )
    assert.deepEqual( normalize_prefs( null ).notes, {} )
} )

test( `server protocol accepts note patches and rejects bad ones`, () => {
    assert.doesNotThrow( () => validate_prefs_patch( { notes: { t1: { text: `ok`, at: `2026-12-02T10:00:00.000Z` }, t2: null } } ) )
    assert.throws( () => validate_prefs_patch( { notes: { t1: { text: `x`.repeat( 501 ), at: `2026-12-02T10:00:00.000Z` } } } ), /too long/ )
    assert.throws( () => validate_prefs_patch( { notes: { t1: `text` } } ), /Invalid note/ )
    assert.throws( () => validate_prefs_patch( { notes: { 'bad id!': null } } ), /Invalid notes/ )
} )
