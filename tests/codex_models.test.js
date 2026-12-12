import { afterAll, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, utimesSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { codex_models } from '../src/agents/codex_models.js'

const root = mkdtempSync( join( tmpdir(), `codex-models-test-` ) )
afterAll( () => rmSync( root, { recursive: true, force: true } ) )

// One models_cache.json; a fresh name per test so the reader's memo never carries over
let count = 0
const cache = body => {
    const path = join( root, `models_cache-${ count++ }.json` )
    writeFileSync( path, typeof body === `string` ? body : JSON.stringify( body ) )
    return path
}

describe( `codex_models`, () => {

    it( `lists visible slugs in Codex's priority order`, () => {
        const path = cache( { models: [
            { slug: `gpt-6.2-sol`, visibility: `list`, priority: 2 },
            { slug: `codex-auto-review`, visibility: `hide`, priority: 3 },
            { slug: `gpt-6.3-astra`, visibility: `list`, priority: 1 },
        ] } )
        expect( codex_models( { path } ) ).toEqual( [ `gpt-6.3-astra`, `gpt-6.2-sol` ] )
    } )

    it( `drops option-looking and duplicate slugs, sorts unranked entries last`, () => {
        const path = cache( { models: [
            { slug: `unranked-a`, visibility: `list` },
            { slug: `--yolo`, visibility: `list`, priority: 0 },
            { slug: `has space`, visibility: `list`, priority: 0 },
            { slug: `gpt-6.3-astra`, visibility: `list`, priority: 1 },
            { slug: `gpt-6.3-astra`, visibility: `list`, priority: 2 },
            { slug: `unranked-b`, visibility: `list` },
        ] } )
        expect( codex_models( { path } ) ).toEqual( [ `gpt-6.3-astra`, `unranked-a`, `unranked-b` ] )
    } )

    it( `re-reads the file once Codex rewrites it`, () => {
        const path = cache( { models: [ { slug: `gpt-6.2-astra`, visibility: `list`, priority: 1 } ] } )
        expect( codex_models( { path } ) ).toEqual( [ `gpt-6.2-astra` ] )
        writeFileSync( path, JSON.stringify( { models: [ { slug: `gpt-6.3-astra`, visibility: `list`, priority: 1 } ] } ) )
        utimesSync( path, new Date(), new Date( Date.now() + 5_000 ) )
        expect( codex_models( { path } ) ).toEqual( [ `gpt-6.3-astra` ] )
    } )

    it( `is empty without a usable cache`, () => {
        expect( codex_models( { path: join( root, `missing.json` ) } ) ).toEqual( [] )
        expect( codex_models( { path: cache( `not json` ) } ) ).toEqual( [] )
        expect( codex_models( { path: cache( { models: `nope` } ) } ) ).toEqual( [] )
        expect( codex_models( { path: root } ) ).toEqual( [] )
    } )

} )
