import assert from 'node:assert/strict'
import test from 'node:test'
import { by_group, normalize_prompts, stored_prompt, with_saved_defaults } from '../src/modules/bundled_prompts.js'
import { scope_host_document } from '../server/scope.js'

const DEFAULTS = [ { id: `d1`, name: `remindme`, body: `Remind me` }, { id: `d2`, name: `safeclose`, body: `Can I close?` } ]
const mine = { id: `m`, name: `Mine`, body: `Do it` }

test( `prompts document: junk dropped, grouped in the host's order`, () => {
    assert.equal( normalize_prompts( null ), null )
    const { prompts, own_start } = normalize_prompts( { prompts: [ { key: `a`, group: `One`, text: `x` }, null, { key: `b` }, { key: `c`, group: `Two`, text: `y`, custom: `z`, locked: true }, { key: `d`, group: `One`, text: `w` } ] } )
    assert.deepEqual( by_group( prompts ).map( ( [ group, list ] ) => [ group, list.map( ( { key } ) => key ) ] ), [ [ `One`, [ `a`, `d` ] ], [ `Two`, [ `c` ] ] ] )
    assert.deepEqual( [ prompts[ 1 ].custom, prompts[ 1 ].locked, prompts[ 0 ].custom, own_start ], [ `z`, true, null, false ] )
} )

test( `an edit back to the default, or to nothing, is stored as no override`, () => {
    assert.equal( stored_prompt( ` Default \n`, `Default` ), null )
    assert.equal( stored_prompt( `  `, `Default` ), null )
    assert.equal( stored_prompt( ` Mine `, `Default` ), `Mine` )
} )

test( `restoring the prompt menu puts bundled ones back and keeps the person's own`, () => {
    assert.deepEqual( with_saved_defaults( [], DEFAULTS ), DEFAULTS )
    assert.equal( with_saved_defaults( [ ...DEFAULTS, mine ], DEFAULTS ), null )
    assert.deepEqual( with_saved_defaults( [ mine, { ...DEFAULTS[ 1 ], body: `Edited` } ], DEFAULTS ), [ mine, DEFAULTS[ 1 ], DEFAULTS[ 0 ] ] )
    // The same text saved by hand earlier is not added twice
    assert.equal( with_saved_defaults( DEFAULTS.map( ( prompt, index ) => ( { ...prompt, id: `own${ index }` } ) ), DEFAULTS ), null )
} )

test( `colleagues never get the prompts document`, () => {
    assert.equal( scope_host_document( `prompts`, { protocol: 1, prompts: [] }, { admin: false, user: `u_aaaaaaaaaaaa`, grants: {} } ), null )
} )
