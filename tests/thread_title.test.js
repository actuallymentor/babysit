import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { append_journal, read_thread_meta, update_thread_meta } from '../src/threads/journal.js'
import { checked_display_name, rename_thread } from '../src/web_host/rename.js'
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
        // Like rename_thread's if_unnamed: a name already there wins
        rename: async ( thread_id, name ) => {
            if( read_thread_meta( thread_id, store ).name ) return null
            renames.push( name )
            update_thread_meta( thread_id, { name }, store )
            return { name }
        },
        ...rest,
    } )
    return { titler, prompts, renames }
}

// Journaled like ingest does, so entries carry ids
let seq = 0
const USER = text => append_journal( `t1`, [ { kind: `user`, text, source_id: `user:${ ++seq }` } ], store )[0]

describe( `auto title`, () => {

    it( `titles an unnamed thread from the first person message, once`, async () => {
        const { titler, prompts, renames } = titler_for()
        expect( await titler.offer( [ { kind: `reply`, text: `hi` } ] ) ).toBe( null )
        expect( await titler.offer( [ USER( `the login page loops forever, fix it` ), USER( `also add tests` ) ] ) ).toBe( `Fix login redirect loop` )
        expect( prompts[0] ).toContain( `the login page loops forever` )
        expect( prompts[0] ).not.toContain( `also add tests` )
        expect( await titler.offer( [ USER( `another` ) ] ) ).toBe( null )
        expect( renames ).toEqual( [ `Fix login redirect loop` ] )
        expect( prompts ).toHaveLength( 1 )
        expect( read_thread_meta( `t1`, store ).auto_title ).toBe( `done` )
    } )

    it( `a web first message titles the thread at boot, transcript ignored`, async () => {
        update_thread_meta( `t1`, { first_message: `the login page loops forever, fix it` }, store )
        const { titler, prompts, renames } = titler_for()
        expect( await titler.offer() ).toBe( `Fix login redirect loop` )
        expect( prompts[0] ).toContain( `the login page loops forever` )
        // A launch prompt that slipped past the marker filter never names it
        expect( await titler.offer( [ USER( `You are running inside Babysit…` ) ] ) ).toBe( null )
        expect( renames ).toEqual( [ `Fix login redirect loop` ] )
        expect( prompts ).toHaveLength( 1 )
    } )

    it( `a web first message wins over the transcript even on the first ingest`, async () => {
        update_thread_meta( `t1`, { first_message: `add dark mode` }, store )
        const { titler, prompts } = titler_for()
        await titler.offer( [ USER( `You are running inside Babysit…` ) ] )
        expect( prompts[0] ).toContain( `add dark mode` )
        expect( prompts[0] ).not.toContain( `running inside Babysit` )
    } )

    it( `a web first message never titles a named or already-titled thread`, async () => {
        update_thread_meta( `t1`, { first_message: `x`, auto_title: `done` }, store )
        const restarted = titler_for()
        expect( await restarted.titler.offer() ).toBe( null )
        expect( restarted.prompts ).toEqual( [] )

        const named = titler_for( { session: { name: `given` } } )
        expect( await named.titler.offer() ).toBe( null )
        expect( named.prompts ).toEqual( [] )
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

    it( `leaves older threads alone: a later message is not the first`, async () => {
        USER( `journaled before the upgrade` )
        const { titler, prompts } = titler_for()
        expect( await titler.offer( [ USER( `ok do it` ) ] ) ).toBe( null )
        expect( prompts ).toEqual( [] )
        expect( read_thread_meta( `t1`, store ).auto_title ).toBeUndefined()
    } )

    it( `skips text Babysit typed itself and blank entries`, async () => {
        const launch = `Read README.md and wait for instructions`
        const { titler, prompts } = titler_for( { launch_prompt: launch, automated: [ null, `Keep going` ] } )
        expect( await titler.offer( [ USER( `${ launch }\n\nclone safety tail` ), USER( `   ` ), USER( ` Keep  going ` ) ] ) ).toBe( null )
        expect( prompts ).toEqual( [] )
        // Prompts match whole: a person's message that merely starts like one is theirs
        expect( await titler.offer( [ USER( `Keep going with the parser migration` ) ] ) ).toBe( `Fix login redirect loop` )
        expect( prompts[0] ).toContain( `Keep going with the parser migration` )
    } )

    it( `a short launch prompt never swallows the person's message`, async () => {
        const { titler, prompts } = titler_for( { launch_prompt: `Fix` } )
        expect( await titler.offer( [ USER( `Fix login` ) ] ) ).toBe( `Fix login redirect loop` )
        expect( prompts ).toHaveLength( 1 )
    } )

    it( `never retries a thread that was tried before (restart)`, async () => {
        update_thread_meta( `t1`, { auto_title: `claimed` }, store )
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
        expect( read_thread_meta( `t1`, store ) ).toMatchObject( { name: `person picked`, auto_title: `named` } )
    } )

    it( `never rejects, even when recording the failure fails`, async () => {
        const { titler } = titler_for( { model: async () => {
            rmSync( dir, { recursive: true, force: true } )
            writeFileSync( dir, `not a directory` )
            throw new Error( `HTTP 529` )
        } } )
        expect( await titler.offer( [ USER( `x` ) ] ) ).toBe( null )
        rmSync( dir, { force: true } )
    } )

    it( `survives model failure and the kill switch`, async () => {
        const failing = titler_for( { model: async () => {
            throw new Error( `HTTP 529` )
        } } )
        expect( await failing.titler.offer( [ USER( `x` ) ] ) ).toBe( null )
        expect( read_thread_meta( `t1`, store ).auto_title ).toBe( `failed` )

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
        expect( parse_title( `- all` ) ).toBe( null )
        expect( parse_title( `Fix\u200Dbug` ) ).toBe( `Fixbug` )
        expect( parse_title( `Dev 👩🏽\u200D💻 setup` ) ).toBe( `Dev 👩🏽\u200D💻 setup` )
        expect( parse_title( `فارسی\u200Cها` ) ).toBe( `فارسی\u200Cها` )
        expect( parse_title( `🚀`.repeat( 60 ) ).length ).toBeLessThanOrEqual( 80 )
        expect( parse_title( `${ `a`.repeat( 58 ) }👨\u200D👩` ) ).toBe( `${ `a`.repeat( 58 ) }👨` )
        expect( parse_title( `Fix\u200Bbug \u202Egnp.exe` ) ).toBe( `Fixbug gnp.exe` )
        expect( parse_title( `Family 👨\u200D👩\u200D👧 photos` ) ).toBe( `Family 👨\u200D👩\u200D👧 photos` )
        // Never half an emoji
        expect( parse_title( `${ `a`.repeat( 59 ) }😀😀` ) ).toBe( `${ `a`.repeat( 59 ) }😀` )
        expect( build_title_prompt( `do the thing` ) ).toContain( `<message>\ndo the thing\n</message>` )
    } )

    it( `every rename path refuses direction tricks and broken emoji`, () => {
        expect( () => checked_display_name( `invoice\u202Etxt.exe` ) ).toThrow( /direction/ )
        expect( () => checked_display_name( `line\u2028break` ) ).toThrow()
        expect( () => checked_display_name( `half \ud83d` ) ).toThrow()
        expect( checked_display_name( `Ship it 🚀` ) ).toBe( `Ship it 🚀` )
    } )

    it( `rename_thread if_unnamed never overwrites a name that landed first`, async () => {
        const seams = meta => {
            const writes = []
            return { writes, seams: {
                list: () => [ { babysit_id: `b1`, thread_id: `t1` } ],
                update: ( id, patch ) => writes.push( [ id, patch ] ),
                update_meta: ( id, patch ) => {
                    meta = typeof patch === `function` ? patch( meta ) : { ...meta, ...patch }
                    return meta
                },
                label: async () => {},
                if_unnamed: true,
            } }
        }
        const taken = seams( { name: `person picked` } )
        expect( await rename_thread( `t1`, `Auto pick`, taken.seams ) ).toBe( null )
        expect( taken.writes ).toEqual( [] )

        const free = seams( {} )
        expect( await rename_thread( `t1`, `Auto pick`, free.seams ) ).toMatchObject( { name: `Auto pick` } )
        expect( free.writes ).toEqual( [ [ `b1`, { name: `Auto pick` } ] ] )
    } )

} )
