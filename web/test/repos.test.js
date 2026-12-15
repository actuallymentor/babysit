import assert from 'node:assert/strict'
import test from 'node:test'
import { REPO_HUES, order_by_repo, repo_hue } from '../src/modules/repos.js'

// Rows from `repo/id` strings (the repo name doubles as its key)
const rows = ( ...ids ) => ids.map( id => ( { repo: id.split( `/` )[ 0 ], repo_key: id.split( `/` )[ 0 ], thread_id: id } ) )
const ids = columns => columns.map( column => column.map( item => item.key || item.thread_id ) )

test( `a repo always gets the same hue, from the palette, by name`, () => {
    assert.equal( repo_hue( `babysit` ), repo_hue( `babysit` ) )
    assert.ok( REPO_HUES.includes( repo_hue( `babysit` ) ) )
    assert.ok( REPO_HUES.includes( repo_hue() ) )
    assert.ok( REPO_HUES.includes( repo_hue( null ) ) )
} )

test( `the palette spreads a handful of repos over several hues`, () => {
    const hues = new Set( [ `babysit`, `couchcaster`, `loopneus`, `dolist`, `olivia`, `yolo-factory` ].map( repo_hue ) )
    assert.ok( hues.size >= 4 )
} )

test( `Needs you keeps its ranking; Working and Idle follow its repo order`, () => {
    // Needs you interleaves repos (b, a, b): ranked, it is not ours to touch
    const needs = rows( `b/1`, `a/2`, `b/3` )
    const [ working, idle ] = order_by_repo( needs, [ rows( `a/4`, `c/5`, `b/6` ), rows( `c/7`, `a/8`, `b/9` ) ] )
    assert.deepEqual( ids( [ needs, working, idle ] ), [ [ `b/1`, `a/2`, `b/3` ], [ `b/6`, `a/4`, `c/5` ], [ `b/9`, `a/8`, `c/7` ] ] )
} )

test( `repos with nothing in Needs you follow alphabetically, whatever their recency`, () => {
    const [ working, idle ] = order_by_repo( rows( `m/1` ), [ rows( `z/2`, `b/3`, `m/4` ), rows( `b/5`, `z/6` ) ] )
    assert.deepEqual( ids( [ working, idle ] ), [ [ `m/4`, `b/3`, `z/2` ], [ `b/5`, `z/6` ] ] )
} )

test( `a group card goes by its first member's repo; inputs stay untouched`, () => {
    const group = { key: `group:g`, group: `g`, rows: rows( `a/1`, `a/2` ) }
    const working = [ ...rows( `b/4` ), group ]
    const [ ordered ] = order_by_repo( rows( `a/3` ), [ working ] )
    assert.deepEqual( ids( [ ordered ] ), [ [ `group:g`, `b/4` ] ] )
    assert.deepEqual( ids( [ working ] ), [ [ `b/4`, `group:g` ] ] )
} )
