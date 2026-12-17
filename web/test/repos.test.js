import assert from 'node:assert/strict'
import test from 'node:test'
import { REPO_HUES, order_by_repo, repo_hue, repo_hues } from '../src/modules/repos.js'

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

test( `cards order by repo name, keeping the column's order inside a repo`, () => {
    assert.deepEqual( ids( [ order_by_repo( rows( `z/1`, `b/2`, `m/3`, `b/4`, `z/5` ) ) ] ), [ [ `b/2`, `b/4`, `m/3`, `z/1`, `z/5` ] ] )
} )

test( `two checkouts of one repo name share a block; a missing repo sorts first`, () => {
    const items = [ { repo: `api`, repo_key: `/w/two/api`, thread_id: 1 }, { repo: `web`, thread_id: 2 }, { repo: `api`, repo_key: `/w/one/api`, thread_id: 3 }, { thread_id: 4 } ]
    assert.deepEqual( order_by_repo( items ).map( item => item.thread_id ), [ 4, 1, 3, 2 ] )
} )

test( `a group card goes by its first member's repo; the input stays untouched`, () => {
    const group = { key: `group:g`, group: `g`, rows: rows( `a/1`, `a/2` ) }
    const working = [ ...rows( `b/4` ), group ]
    assert.deepEqual( ids( [ order_by_repo( working ) ] ), [ [ `group:g`, `b/4` ] ] )
    assert.deepEqual( ids( [ working ] ), [ [ `b/4`, `group:g` ] ] )
} )

test( `listed repos never share a hue while the palette lasts`, () => {
    const names = [ `babysit`, `couchcaster`, `loopneus`, `dolist`, `olivia`, `yolo-factory`, `mentie`, `taofu`, `site` ]
    const first = names.slice( 0, REPO_HUES.length )
    assert.equal( new Set( repo_hues( first ).values() ).size, first.length )

    // Past the palette it starts over, still covering every hue
    const hues = repo_hues( names )
    assert.equal( new Set( hues.values() ).size, REPO_HUES.length )
    assert.deepEqual( repo_hues( [ ...names ].reverse() ), hues )
} )

test( `a lone repo keeps its hashed hue; blanks and duplicates are ignored`, () => {
    assert.equal( repo_hues( [ `babysit`, `babysit`, ``, null ] ).get( `babysit` ), repo_hue( `babysit` ) )
    assert.equal( repo_hues( [ `babysit`, `` ] ).size, 1 )
} )
