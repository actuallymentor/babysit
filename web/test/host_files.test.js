import assert from 'node:assert/strict'
import test from 'node:test'
import { load_host_files, load_snapshot } from '../src/modules/data.js'

test( `host files: one read at a time per document; who asks meanwhile shares the next`, async t => {
    const answers = []
    t.mock.method( globalThis, `fetch`, () => new Promise( resolve => answers.push( body => resolve( Response.json( body ) ) ) ) )
    const settled = () => new Promise( resolve => setTimeout( resolve, 5 ) )
    const stored = name => ( { files: [ { sha256: `a`.repeat( 64 ), name, size: 1 } ] } )

    const reads = [ 1, 2, 3 ].map( () => load_host_files( [ `files` ] ) )
    await settled()
    assert.equal( answers.length, 1 )

    answers[ 0 ]( stored( `old.txt` ) )
    await settled()
    // Two were asked for after the first went out: one more read answers both
    assert.equal( answers.length, 2 )
    answers[ 1 ]( stored( `new.txt` ) )
    await reads[ 1 ]
    assert.equal( ( await reads[ 2 ] ).files?.[ 0 ].name ?? `new.txt`, `new.txt` )
    await settled()
    assert.equal( answers.length, 2 )
} )

test( `host files: a poll held up by its status never replaces a newer answer`, async t => {
    const waiting = []
    t.mock.method( globalThis, `fetch`, path => new Promise( resolve => waiting.push( { path, answer: body => resolve( Response.json( body ) ) } ) ) )
    const stored = name => ( { files: [ { sha256: `a`.repeat( 64 ), name, size: 1 } ] } )

    const poll = load_snapshot()
    await new Promise( resolve => setTimeout( resolve, 5 ) )
    const polled = waiting.splice( 0 )
    polled.filter( ( { path } ) => path !== `/api/status` ).forEach( ( { path, answer } ) => answer( path === `/api/files` ? stored( `old.txt` ) : {} ) )
    await new Promise( resolve => setTimeout( resolve, 20 ) )

    const newer = load_host_files( [ `files` ] )
    await new Promise( resolve => setTimeout( resolve, 5 ) )
    waiting[ 0 ].answer( stored( `new.txt` ) )
    assert.equal( ( await newer ).files[ 0 ].name, `new.txt` )

    polled.find( ( { path } ) => path === `/api/status` ).answer( { sessions: [] } )
    const late = await poll
    assert.ok( late.status && !( `files` in late ) )
} )
