import { describe, expect, it } from 'bun:test'
import { iso_time, stamp_plan } from '../src/threads/plan.js'

describe( `stamp_plan`, () => {

    const plan = [ { text: `Write tests`, status: `active` }, { text: `Ship`, status: `pending` } ]

    it( `stamps a new or changed plan`, () => {
        expect( stamp_plan( {}, plan, `T1` ) ).toEqual( { plan, plan_at: `T1` } )
        // A status flip is a change: the last step going done must move the stamp
        const done = plan.map( step => ( { ...step, status: `done` } ) )
        expect( stamp_plan( { plan, plan_at: `T1` }, done, `T2` ).plan_at ).toBe( `T2` )
    } )

    it( `keeps the stamp when nothing really changed`, () => {
        const same = plan.map( step => ( { ...step, text: ` ${ step.text } ` } ) )
        expect( stamp_plan( { plan, plan_at: `T1` }, same, `T2` ).plan_at ).toBe( `T1` )
    } )

} )

describe( `iso_time`, () => {

    it( `reads ISO strings and epoch ms, falls back to now`, () => {
        expect( iso_time( `2026-12-09T10:00:00Z` ) ).toBe( `2026-12-09T10:00:00.000Z` )
        expect( iso_time( Date.UTC( 2026, 11, 9, 10 ) ) ).toBe( `2026-12-09T10:00:00.000Z` )
        expect( Date.parse( iso_time( null ) ) ).toBeGreaterThan( Date.UTC( 2026, 0, 1 ) )
    } )

} )
