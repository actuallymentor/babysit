import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { read_thread_meta, update_thread_meta } from '../src/threads/journal.js'
import { build_title_prompt, create_titler, parse_title } from '../src/threads/title.js'

let dir
let store
beforeEach( () => {
    dir = mkdtempSync( join( tmpdir(), `babysit-title-` ) )
    store = { root: join( dir, `threads` ) }
} )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

// Records renames into meta like the real rename_thread does
const titler_for = ( { session = {}, answer = `Fix login redirect loop`, ...rest } = {} ) => {
    const prompts = []
    const renames = []
    const titler = create_titler( {
        thread_id: `t1`,
        session,
        store,
        model: async prompt => {
            prompts.push( prompt )
            return answer
        },
        rename: async ( thread_id, name ) => {
            renames.push( name )
            update_thread_meta( thread_id, { name }, store )
        },
        ...rest,
    } )
    return { titler, prompts, renames }
}

const USER = text => ( { kind: `user`, text } )

describe( `auto title`, () => {

    it( `titles an unnamed thread from the first person message, once`, async () => {
        const { titler, prompts, renames } = titler_for()
        expect( await titler.offer( [ { kind: `reply`, text: `hi` } ] ) ).toBe( null )
        expect( await titler.offer( [ USER( `the login page loops forever, fix it` ), USER( `also add tests` ) ] ) ).toBe( `Fix login redirect loop` )
        expect( prompts[0] ).toContain( `the login page loops forever` )
        expect( prompts[0] ).not.toContain( `also add tests` )
        expect( await titler.offer( [ USER( `another` ) ] ) ).toBe( null )
        expect( renames ).toEqual( [ `Fix login redirect loop` ] )
        expect( read_thread_meta( `t1`, store ).auto_title ).toBe( `done` )
    } )

    it( `leaves named threads alone`, async () => {
        const launched = titler_for( { session: { name: `given` } } )
        expect( await launched.titler.offer( [ USER( `x` ) ] ) ).toBe( null )
        expect( launched.prompts ).toEqual( [] )

        update_thread_meta( `t1`, { name: `renamed` }, store )
        const renamed = titler_for()
        expect( await renamed.titler.offer( [ USER( `x` ) ] ) ).toBe( null )
        expect( renamed.prompts ).toEqual( [] )
    } )

    it( `never retries a thread that was tried before (restart)`, async () => {
        update_thread_meta( `t1`, { auto_title: `pending` }, store )
        const { titler, prompts } = titler_for()
        expect( await titler.offer( [ USER( `x` ) ] ) ).toBe( null )
        expect( prompts ).toEqual( [] )
    } )

    it( `a name set while the model thinks wins`, async () => {
        const { titler, renames } = titler_for( { model: async () => {
            update_thread_meta( `t1`, { name: `person picked` }, store )
            return `Model pick`
        } } )
        expect( await titler.offer( [ USER( `x` ) ] ) ).toBe( null )
        expect( renames ).toEqual( [] )
        expect( read_thread_meta( `t1`, store ).name ).toBe( `person picked` )
    } )

    it( `survives model failure and the kill switch`, async () => {
        const failing = titler_for( { model: async () => {
            throw new Error( `HTTP 529` )
        } } )
        expect( await failing.titler.offer( [ USER( `x` ) ] ) ).toBe( null )

        const off = titler_for( { enabled: false } )
        expect( await off.titler.offer( [ USER( `x` ) ] ) ).toBe( null )
        expect( off.prompts ).toEqual( [] )
    } )

    it( `parses titles out of chatty replies`, () => {
        expect( parse_title( `Fix login redirect loop` ) ).toBe( `Fix login redirect loop` )
        expect( parse_title( `"Add retry logging."` ) ).toBe( `Add retry logging` )
        expect( parse_title( `Title: **Mobile repo picker**` ) ).toBe( `Mobile repo picker` )
        expect( parse_title( `codex preamble\n\nRefactor auth gate\n` ) ).toBe( `Refactor auth gate` )
        expect( parse_title( `` ) ).toBe( null )
        expect( parse_title( `12345` ) ).toBe( null )
        expect( parse_title( `x`.repeat( 200 ) ).length ).toBe( 60 )
        expect( build_title_prompt( `do the thing` ) ).toContain( `<message>\ndo the thing\n</message>` )
    } )

} )
