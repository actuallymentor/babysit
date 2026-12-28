import assert from 'node:assert/strict'
import test from 'node:test'
import { REPO_HUES, order_by_repo, remote_label, repo_hue, repo_hues } from '../src/modules/repos.js'
import { select_model } from '../src/modules/triage.js'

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

test( `repos in the most columns come first, then the leftmost ones, then by name, in every column alike`, () => {
    const columns = { needs: rows( `z/1`, `b/2`, `m/3` ), working: rows( `c/4`, `m/5`, `z/6` ), idle: rows( `z/7`, `a/8`, `m/9`, `z/10` ) }
    assert.deepEqual( ids( Object.values( order_by_repo( columns ) ) ), [
        [ `m/3`, `z/1`, `b/2` ],
        [ `m/5`, `z/6`, `c/4` ],
        [ `m/9`, `z/7`, `z/10`, `a/8` ],
    ] )
    // b is in Needs you + Working, a in Working + Idle: b leads both of its columns
    assert.deepEqual( ids( Object.values( order_by_repo( { needs: rows( `b/1` ), working: rows( `a/2`, `b/3` ), idle: rows( `a/4` ) } ) ) ), [ [ `b/1` ], [ `b/3`, `a/2` ], [ `a/4` ] ] )
} )

test( `inside a repo, cards keep the column's order; more cards alone move no repo up`, () => {
    assert.deepEqual( ids( Object.values( order_by_repo( { needs: rows( `z/1`, `b/2`, `z/3`, `b/4`, `z/5` ) } ) ) ), [ [ `b/2`, `b/4`, `z/1`, `z/3`, `z/5` ] ] )
} )

test( `two checkouts of one repo name share a block; a missing repo sorts first`, () => {
    const items = [ { repo: `api`, repo_key: `/w/two/api`, thread_id: 1 }, { repo: `web`, thread_id: 2 }, { repo: `api`, repo_key: `/w/one/api`, thread_id: 3 }, { thread_id: 4 } ]
    assert.deepEqual( order_by_repo( { idle: items } ).idle.map( item => item.thread_id ), [ 4, 1, 3, 2 ] )
} )

test( `a group card goes by its first member's repo; the input stays untouched`, () => {
    const group = { key: `group:g`, group: `g`, rows: rows( `a/1`, `a/2` ) }
    const working = [ ...rows( `b/4` ), group ]
    assert.deepEqual( ids( [ order_by_repo( { working } ).working ] ), [ [ `group:g`, `b/4` ] ] )
    assert.deepEqual( ids( [ working ] ), [ [ `b/4`, `group:g` ] ] )
} )

test( `the palette is seven hues, evenly apart, none that reads as a warning`, () => {
    // Changing it reshuffles every repo's color for everyone: make that a deliberate edit
    assert.deepEqual( REPO_HUES, [ 130, 165, 200, 235, 270, 305, 340 ] )
    // Red to yellow is 15–110: along an edge that says trouble or "needs you"
    assert.ok( REPO_HUES.every( hue => hue > 110 ) )
} )

test( `listed repos never share a hue while the palette lasts`, () => {
    // Two full rounds: each block of seven (alphabetical) uses every hue exactly once
    const names = Array.from( { length: REPO_HUES.length * 2 }, ( _, index ) => `repo-${ String( index ).padStart( 2, `0` ) }` )
    const hues = repo_hues( names )
    assert.equal( hues.size, names.length )

    const round = block => new Set( block.map( name => hues.get( name ) ) ).size
    assert.equal( round( names.slice( 0, REPO_HUES.length ) ), REPO_HUES.length )
    assert.equal( round( names.slice( REPO_HUES.length ) ), REPO_HUES.length )
    assert.deepEqual( repo_hues( [ ...names ].reverse() ), hues )
} )

test( `up to three repos never get neighbouring hues`, () => {
    const names = [ `babysit`, `couchcaster`, `dolist`, `mentie`, `airier`, `olivia`, `loopneus`, `yolo-factory` ]
    const trios = names.flatMap( ( first, at ) => names.slice( at + 1 ).flatMap( ( second, next ) => names.slice( at + next + 2 ).map( third => [ first, second, third ] ) ) )
    trios.forEach( trio => {
        const [ low, mid, high ] = [ ...repo_hues( trio ).values() ].sort( ( one, other ) => one - other )
        assert.ok( mid - low > 35 && high - mid > 35, `${ trio }: ${ low }, ${ mid }, ${ high }` )
    } )
} )

test( `a queued launch's repo counts too: no thread shares its hue`, () => {
    const state = { snapshot: { launch_queue: [ { id: `q`, state: `waiting`, repo: { key: `new`, name: `new` }, launch: {}, agents: [] } ] }, launches: [], users: [], prefs_patch: {}, me: null }
    assert.equal( select_model( state ).hues.get( `new` ), repo_hue( `new` ) )
    // A folder of repos goes by the name its threads have
    const dev = { ...state, snapshot: { fleet: { repos: [ { key: `d`, name: `dev`, kind: `workspace` } ] }, launch_queue: [ { id: `q`, state: `waiting`, repo: { key: `d`, name: `dev` }, launch: {}, agents: [] } ] } }
    assert.deepEqual( [ ...select_model( dev ).hues.keys() ], [ `dev · all repos` ] )
} )

test( `a lone repo keeps its hashed hue; blanks and duplicates are ignored`, () => {
    assert.equal( repo_hues( [ `babysit`, `babysit`, ``, null ] ).get( `babysit` ), repo_hue( `babysit` ) )
    assert.equal( repo_hues( [ `babysit`, `` ] ).size, 1 )
} )

test( `a repo's remote in one line: only what needs a person is a warning`, () => {
    const main = { remote: true, branch: `main`, on: `main`, ahead: 0, behind: 0 }
    const label = ( fields, rest ) => remote_label( { status: { ...main, ...fields }, ...rest } )
    assert.deepEqual( label(), { text: `main is up to date` } )
    assert.deepEqual( label( { ahead: 2 } ), { text: `main is up to date · 2 commits not pushed` } )
    assert.deepEqual( label( { on: `fix/x` } ), { text: `main is up to date · fix/x is checked out` } )
    assert.deepEqual( label( { behind: 1 } ), { text: `main is 1 commit behind`, tone: `warning` } )
    assert.equal( label( { behind: 3, ahead: 2, problem: `merge it by hand` } ).text, `main is 3 commits behind, 2 ahead. Not pulled: merge it by hand` )
    assert.equal( label( { ahead: null, behind: null } ).text, `No local main` )
    assert.equal( remote_label( { status: { remote: false } } ).text, `No remote to compare with` )
    assert.equal( remote_label( { error: `timed out` } ).text, `Can't check the remote: timed out` )
    assert.equal( remote_label( { error: `timed out`, pulled: true } ).text, `Pull failed: timed out` )
    assert.equal( remote_label( { status: main, busy: `pull` } ).text, `Pulling from the remote…` )
} )
