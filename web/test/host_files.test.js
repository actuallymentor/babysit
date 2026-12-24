import assert from 'node:assert/strict'
import test from 'node:test'
import { load_host_files, load_snapshot } from '../src/modules/data.js'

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

test( `host files: a poll held up by its status never replaces a newer answer`, async t => {
    const waiting = []
    t.mock.method( globalThis, `fetch`, path => new Promise( resolve => waiting.push( { path, answer: body => resolve( Response.json( body ) ) } ) ) )
    const stored = name => ( { files: [ { sha256: `a`.repeat( 64 ), name, size: 1 } ] } )

    const poll = load_snapshot()
    const polled = waiting.splice( 0 )
    polled.filter( ( { path } ) => path !== `/api/status` ).forEach( ( { path, answer } ) => answer( path === `/api/files` ? stored( `old.txt` ) : {} ) )
    await new Promise( resolve => setTimeout( resolve, 20 ) )

    const newer = load_host_files( [ `files` ] )
    waiting[ 0 ].answer( stored( `new.txt` ) )
    assert.equal( ( await newer ).files[ 0 ].name, `new.txt` )

    polled.find( ( { path } ) => path === `/api/status` ).answer( { sessions: [] } )
    const late = await poll
    assert.ok( late.status && !( `files` in late ) )
} )
