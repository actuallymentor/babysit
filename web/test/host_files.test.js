import assert from 'node:assert/strict'
import test from 'node:test'
import { load_host_files } from '../src/modules/data.js'

test( `host files: a slow older answer never replaces a newer one`, async t => {
    const answers = []
    t.mock.method( globalThis, `fetch`, () => new Promise( resolve => answers.push( body => resolve( Response.json( body ) ) ) ) )

    const older = load_host_files( [ `files`, `results` ] )
    const newer = load_host_files( [ `files` ] )
    const [ old_files, old_results, new_files ] = answers

    new_files( { files: [] } )
    assert.deepEqual( await newer, { files: [] } )

    // The first round lands late: only what the second one did not ask for counts
    old_files( { files: [ { sha256: `a`.repeat( 64 ), name: `gone.txt`, size: 1 } ] } )
    old_results( { results: [ { id: 1 } ] } )
    assert.deepEqual( await older, { results: [ { id: 1 } ] } )
} )
