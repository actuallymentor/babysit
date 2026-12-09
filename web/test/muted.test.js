import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_MUTED, matcher, muted_by, valid_pattern } from '../src/modules/muted.js'
import { normalize_prefs } from '../src/modules/data.js'
import { validate_prefs_patch } from '../server/protocol.js'


// ── Matching ────────────────────────────────────────────────────────

test( `plain text matches the whole reply, case and outer punctuation ignored`, () => {

    const idle = muted_by( [ `idle` ] )

    for( const reply of [ `idle`, `Idle.`, `  IDLE  `, `**idle**`, `_Idle_ …` ] ) assert.equal( idle( reply ), true, reply )
    for( const reply of [ `The idle timer fired`, `idler`, ``, undefined ] ) assert.equal( idle( reply ), false, String( reply ) )

} )

test( `/regex/flags tests the whole reply; g and y never flip-flop`, () => {

    const nothing = muted_by( [ `/^nothing to (do|update)/i` ] )
    assert.equal( nothing( `Nothing to update: every dependency is current.` ), true )
    assert.equal( nothing( `Found nothing to do` ), false )

    const sticky = muted_by( [ `/idle/g` ] )
    assert.equal( sticky( `idle` ), true )
    assert.equal( sticky( `idle` ), true )

} )

test( `bad patterns are skipped, not thrown`, () => {

    assert.equal( matcher( `/(/` ), null )
    assert.equal( matcher( `   ` ), null )
    assert.equal( valid_pattern( `/(/` ), false )
    assert.equal( valid_pattern( `idle` ), true )
    assert.equal( muted_by( [ `/(/`, `idle` ] )( `Idle` ), true )
    assert.equal( muted_by( null )( `idle` ), false )

} )


// ── Prefs ───────────────────────────────────────────────────────────

test( `prefs: "idle" until the host stores a list, then the host's list (empty included)`, () => {

    assert.deepEqual( normalize_prefs( null ).muted, DEFAULT_MUTED )
    assert.deepEqual( normalize_prefs( { rev: 3 } ).muted, [ `idle` ] )
    assert.deepEqual( normalize_prefs( { muted: [] } ).muted, [] )
    assert.deepEqual( normalize_prefs( { muted: [ `done`, 4, `  ` ] } ).muted, [ `done` ] )

} )

test( `validator: list of non-blank strings, regexes must compile`, () => {

    assert.doesNotThrow( () => validate_prefs_patch( { muted: [ `idle`, `/^no changes/i` ] } ) )
    assert.doesNotThrow( () => validate_prefs_patch( { muted: [] } ) )
    assert.throws( () => validate_prefs_patch( { muted: [ `/(/` ] } ), /regex/ )
    assert.throws( () => validate_prefs_patch( { muted: [ `` ] } ), /muted/ )
    assert.throws( () => validate_prefs_patch( { muted: `idle` } ), /muted/ )
    assert.throws( () => validate_prefs_patch( { muted: [ `x`.repeat( 201 ) ] } ), /muted/ )

} )
