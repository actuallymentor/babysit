import assert from 'node:assert/strict'
import { describe, it } from 'node:test'
import { board_items, cluster_groups, flat_items, group_title } from '../src/modules/triage.js'

// Bare rows: what the helpers read
const row = ( thread_id, group = null, title = thread_id ) => ( { thread_id, title, session: { group } } )

describe( `thread groups`, () => {

    it( `cluster members at the first one's place; lone members stay rows`, () => {
        const rows = [ row( `a` ), row( `b`, `g1` ), row( `c` ), row( `d`, `g1` ), row( `e`, `g2` ) ]
        const items = cluster_groups( rows )
        assert.deepEqual( items.map( item => item.group ? `[${ item.rows.map( member => member.thread_id ).join( `` ) }]` : item.thread_id ), [ `a`, `[bd]`, `c`, `e` ] )
        // Flattened as drawn: members walk together
        assert.deepEqual( flat_items( items ).map( item => item.thread_id ), [ `a`, `b`, `d`, `c`, `e` ] )
    } )

    it( `board: a group sits in its most urgent column, holding every member`, () => {
        const columns = {
            needs: [ row( `n1` ), row( `codex`, `g` ) ],
            working: [ row( `claude`, `g` ), row( `w1` ) ],
            idle: [ row( `agy`, `g` ), row( `solo`, `lone` ) ],
        }
        const items = board_items( columns, [ `needs`, `working`, `idle` ] )
        const names = list => list.map( item => item.group ? `[${ item.rows.map( member => member.thread_id ).join( `,` ) }]` : item.thread_id )
        assert.deepEqual( names( items.needs ), [ `n1`, `[codex,claude,agy]` ] )
        assert.deepEqual( names( items.working ), [ `w1` ] )
        // A group of one is a plain card
        assert.deepEqual( names( items.idle ), [ `solo` ] )
    } )

    it( `a group goes by its first member's title`, () => {
        assert.equal( group_title( [ row( `a`, `g`, `Find bugs` ), row( `b`, `g`, `Other` ) ] ), `Find bugs` )

        // A long shared prompt: cut with an …, later on the board
        const asked = [ { ...row( `a`, `g` ), session: { first_message: `x`.repeat( 100 ) } } ]
        assert.equal( group_title( asked ), `${ `x`.repeat( 79 ) }…` )
        assert.equal( group_title( asked, 200 ), `x`.repeat( 100 ) )
    } )

} )
