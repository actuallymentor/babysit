import assert from 'node:assert/strict'
import test from 'node:test'
import { filter_board, toggle_repo } from '../src/modules/repo_filter.js'

const row = ( thread_id, repo ) => ( { thread_id, repo } )
const board = {
    columns: { needs: [ row( `a`, `one` ), row( `b`, `two` ), row( `c`, `two` ) ], working: [ row( `d`, `one` ) ], idle: [ row( `e`, `three` ) ] },
    failed: [ { id: `f`, repo_name: `three` } ],
    queued: [ { id: `g`, repo_name: `one` } ],
}

test( `nothing ticked shows the whole board and lists its repositories by name`, () => {
    const all = filter_board( board, [] )
    assert.deepEqual( [ all.needs, all.shown, all.missed ], [ 4, 7, 0 ] )
    assert.deepEqual( all.columns, board.columns )
    assert.deepEqual( all.repos, [ { name: `one`, threads: 3 }, { name: `three`, threads: 2 }, { name: `two`, threads: 2 } ] )
} )

test( `ticked: only those show, queued launches too, and what needs you elsewhere is counted`, () => {
    const one = filter_board( board, [ `one` ] )
    assert.deepEqual( Object.values( one.columns ).flat().map( ( { thread_id } ) => thread_id ), [ `a`, `d` ] )
    assert.deepEqual( [ one.failed.length, one.queued.length ], [ 0, 1 ] )
    // Hidden: two threads of `two`, and the launch of `three` that could not start
    assert.deepEqual( [ one.needs, one.shown, one.missed ], [ 1, 3, 3 ] )
} )

test( `a ticked repository that left the board stays in the list, so it can be unticked`, () => {
    const gone = filter_board( board, [ `old` ] )
    assert.equal( gone.shown, 0 )
    assert.deepEqual( gone.repos.find( ( { name } ) => name === `old` ), { name: `old`, threads: 0 } )
    assert.deepEqual( toggle_repo( [ `old` ], `old` ), [] )
    assert.deepEqual( toggle_repo( [ `old` ], `one` ), [ `old`, `one` ] )
} )
