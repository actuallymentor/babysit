import assert from 'node:assert/strict'
import test from 'node:test'
import { tightest_limit, usage_tone } from '../src/modules/usage.js'
import { model_label } from '../src/modules/format.js'

const limit = ( name, used_percent ) => ( { name, used_percent, remaining_percent: null, used: null, limit: null } )

test( `tightest limit picks the account with the least headroom`, () => {
    const usage = { agents: [
        { agent: `claude`, account: `work`, status: `ok`, limits: [ limit( `five_hour`, 42 ), limit( `seven_day`, 61 ) ] },
        { agent: `codex`, account: null, status: `ok`, limits: [ limit( `codex / 10080 min`, 12 ) ] },
        { agent: `claude`, account: `old`, status: `unauthenticated`, limits: [ limit( `five_hour`, 99 ) ] },
    ] }
    assert.deepEqual( tightest_limit( usage ), { name: `Claude · work`, percent: 61 } )
} )

test( `tightest limit is null without usable numbers`, () => {
    assert.equal( tightest_limit( null ), null )
    assert.equal( tightest_limit( { agents: [] } ), null )
    assert.equal( tightest_limit( { agents: [ { agent: `codex`, status: `unavailable`, limits: [ limit( `x`, null ) ] } ] } ), null )
} )

test( `usage tone turns amber above 80% and red at the limit`, () => {
    assert.equal( usage_tone( 42 ), `var(--primary)` )
    assert.equal( usage_tone( 80 ), `var(--primary)` )
    assert.equal( usage_tone( 81 ), `var(--warning)` )
    assert.equal( usage_tone( 100 ), `var(--critical)` )
} )

test( `thread header model label: family names read as words, versioned ids stay`, () => {
    assert.equal( model_label( `opus` ), `Opus` )
    assert.equal( model_label( `claude-sonnet-4-5` ), `Sonnet 4.5` )
    assert.equal( model_label( `gpt-6.1` ), `gpt-6.1` )
    assert.equal( model_label( `kimi-k2` ), `kimi-k2` )
    assert.equal( model_label( `` ), `` )
} )
