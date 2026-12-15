import assert from 'node:assert/strict'
import test from 'node:test'
import { REPO_HUES, order_by_repo, repo_hue } from '../src/modules/repos.js'

// Rows from `repo/id` strings
const rows = ( ...ids ) => ids.map( id => ( { repo_key: id.split( `/` )[ 0 ], thread_id: id } ) )
const ids = columns => columns.map( column => column.map( row => row.thread_id ) )

test( `a repo always gets the same hue, from the palette`, () => {
    assert.equal( repo_hue( `babysit` ), repo_hue( `babysit` ) )
    assert.ok( REPO_HUES.includes( repo_hue( `babysit` ) ) )
    assert.ok( REPO_HUES.includes( repo_hue() ) )
} )

test( `the palette spreads a handful of repos over several hues`, () => {
    const hues = new Set( [ `babysit`, `couchcaster`, `loopneus`, `dolist`, `olivia`, `yolo-factory` ].map( repo_hue ) )
    assert.ok( hues.size >= 4 )
} )

test( `columns share one repo order, set by first appearance left to right`, () => {
    const columns = order_by_repo( [ rows( `b/1`, `a/2`, `b/3` ), rows( `c/4`, `a/5`, `b/6` ), rows( `a/7`, `d/8`, `c/9` ) ] )
    assert.deepEqual( ids( columns ), [ [ `b/1`, `b/3`, `a/2` ], [ `b/6`, `a/5`, `c/4` ], [ `a/7`, `c/9`, `d/8` ] ] )
} )

test( `rows without a repo key fall back to the repo name, and the input is untouched`, () => {
    const input = [ [ { repo: `x`, thread_id: 1 }, { repo: `y`, thread_id: 2 }, { repo: `x`, thread_id: 3 } ] ]
    assert.deepEqual( ids( order_by_repo( input ) ), [ [ 1, 3, 2 ] ] )
    assert.deepEqual( input[ 0 ].map( row => row.thread_id ), [ 1, 2, 3 ] )
} )

test( `a group card goes by its first member's repo`, () => {
    const group = { key: `group:g`, group: `g`, rows: rows( `a/1`, `a/2` ) }
    const columns = order_by_repo( [ rows( `b/3` ), [ rows( `b/4` )[ 0 ], group ], rows( `a/5`, `b/6` ) ] )
    assert.deepEqual( columns.map( column => column.map( item => item.key || item.thread_id ) ), [ [ `b/3` ], [ `b/4`, `group:g` ], [ `b/6`, `a/5` ] ] )
} )
