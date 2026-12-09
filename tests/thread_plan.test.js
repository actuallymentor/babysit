import { describe, expect, it } from 'bun:test'
import { stamp_plan } from '../src/threads/plan.js'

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
