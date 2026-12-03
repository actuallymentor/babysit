import assert from 'node:assert/strict'
import test from 'node:test'
import { read_last_read, write_last_read } from '../src/modules/last_read.js'

// A Map-backed stand-in for the browser's storage
const store = new Map()
globalThis.localStorage = {
    getItem: name => store.get( name ) ?? null,
    setItem: ( name, value ) => store.set( name, value ),
}

test( `last_read: a first visit has no position`, () => {
    assert.equal( read_last_read( `th-new` ), null )
} )

test( `last_read: only ever moves forward`, () => {
    write_last_read( `th-a`, 200 )
    assert.equal( read_last_read( `th-a` ), 200 )

    // A visit that read less never rewinds it
    write_last_read( `th-a`, 100 )
    assert.equal( read_last_read( `th-a` ), 200 )

    write_last_read( `th-a`, 300 )
    assert.equal( read_last_read( `th-a` ), 300 )
} )

test( `last_read: nothing to remember writes nothing`, () => {
    write_last_read( `th-b`, null )
    write_last_read( null, 100 )
    assert.equal( read_last_read( `th-b` ), null )
} )
