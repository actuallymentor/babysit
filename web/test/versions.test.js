import test from 'node:test'
import assert from 'node:assert/strict'
import { is_older, old_version_of, old_version_text } from '../src/modules/versions.js'

test( `versions compare by number, not by text`, () => {
    assert.ok( is_older( `2.84.0`, `2.85.0` ) )
    assert.ok( is_older( `2.85.0`, `2.85.1` ) )
    assert.ok( is_older( `2.9.0`, `2.10.0` ) )
    assert.ok( is_older( `2.99.9`, `3.0.0` ) )
    assert.ok( !is_older( `2.85.0`, `2.85.0` ) )
    assert.ok( !is_older( `3.0.0`, `2.99.9` ) )
} )

test( `only a thread behind its host gets the marker`, () => {
    const runs = babysit => ( { versions: { babysit } } )
    const host = { version: `2.85.0` }
    assert.deepEqual( old_version_of( runs( `2.82.0` ), host ), { runs: `2.82.0`, host: `2.85.0` } )
    assert.equal( old_version_of( runs( `2.85.0` ), host ), null )

    // The host went back a version: a restart would not update anything
    assert.equal( old_version_of( runs( `2.86.0` ), host ), null )

    // Unknown on either side: nothing is claimed
    assert.equal( old_version_of( { versions: {} }, host ), null )
    assert.equal( old_version_of( null, host ), null )
    assert.equal( old_version_of( runs( `2.82.0` ), null ), null )
    assert.equal( old_version_of( runs( `dev` ), host ), null )
    assert.equal( old_version_of( runs( `2..9` ), host ), null )
} )

test( `the tooltip names both versions and the way out`, () => {
    assert.equal( old_version_text( { runs: `2.82.0`, host: `2.85.0` } ), `Old version: runs Babysit 2.82.0, the server has 2.85.0. Restart to update` )
} )
