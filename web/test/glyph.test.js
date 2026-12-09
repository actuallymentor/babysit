import assert from 'node:assert/strict'
import test from 'node:test'
import { glyph_state } from '../src/modules/triage.js'

// A row as build_rows makes it; `loop` sets the monitor's loop verdict
const row = ( { needs = null, activity = `idle`, status = null, loop = false, pending = false } = {} ) => ( {
    needs, pending,
    session: { activity, status, loop, modifiers: [] },
} )

test( `threads: needs, then status, then activity`, () => {
    assert.equal( glyph_state( row( { activity: `running` } ) ), `running` )
    assert.equal( glyph_state( row( { needs: `turn`, activity: `idle` } ) ), `turn` )
    assert.equal( glyph_state( row( { status: `frozen`, activity: `running` } ) ), `frozen` )
    assert.equal( glyph_state( row( { pending: true } ) ), `starting` )
} )

test( `loops show live states like threads, rest as the loop glyph, never unread`, () => {
    assert.equal( glyph_state( row( { loop: true, activity: `running` } ) ), `running` )
    assert.equal( glyph_state( row( { loop: true, activity: `waiting` } ) ), `waiting` )
    assert.equal( glyph_state( row( { loop: true, activity: `idle` } ) ), `loop` )
    assert.equal( glyph_state( row( { loop: true, activity: `unknown` } ) ), `loop` )
    assert.equal( glyph_state( row( { loop: true, status: `stuck`, activity: `running` } ) ), `stuck` )
    assert.equal( glyph_state( row( { loop: true, needs: `ask` } ) ), `ask` )
    // Unread is a loop's routine
    assert.equal( glyph_state( row( { loop: true, needs: `turn`, activity: `idle` } ) ), `loop` )
    assert.equal( glyph_state( row( { loop: true, needs: `done`, activity: `running` } ) ), `running` )
} )
