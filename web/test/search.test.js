import assert from 'node:assert/strict'
import test from 'node:test'
import { SEARCH_LIMIT, index_flow, search_index } from '../src/modules/search.js'
import { timeline_items, turn_cards } from '../src/modules/flow.js'

const key_of = item => item.id || `${ item.kind }-${ item.at }`

const entries = [
    { id: `u1`, kind: `user`, at: 1, text: `Find the flaky test` },
    { id: `r1`, kind: `reply`, at: 2, text: `The **flaky** test was a race in the [bridge sweep](https://example.com/sweep).` },
    { id: `e1`, kind: `event`, at: 3, text: `Session restarted` },
    { id: `a1`, kind: `ask`, at: 4, text: `Should I bump the timeout?`, meta: { ask_id: `x` } },
    { id: `u2`, kind: `user`, at: 5, text: `Not answered yet: check the timeout` },
]

const index = ( muted = () => false, source = entries ) => {
    const { flow, open } = turn_cards( timeline_items( source ), { muted } )
    return index_flow( [ ...flow, ...open ], key_of )
}
const find = ( query, built = index() ) => search_index( built, query ).hits


test( `hits point at the node that renders the text, newest first`, () => {

    assert.deepEqual( find( `timeout` ).map( hit => [ hit.key, hit.kind ] ), [ [ `u2`, `prompt` ], [ `a1`, `ask` ] ] )

    // A prompt lives on the turn card that answered it, below its (newer) reply
    assert.deepEqual( find( `FLAKY` ).map( hit => [ hit.node, hit.key, hit.kind ] ), [ [ `r1`, `r1`, `reply` ], [ `r1`, `r1`, `prompt` ] ] )

    assert.deepEqual( find( `restarted` ).map( hit => hit.key ), [ `events-e1` ] )

} )

test( `a prompt in front of a muted fold lands on its bubble but pages by the fold`, () => {

    const source = [
        { id: `u1`, kind: `user`, at: 1, text: `idle check please` },
        { id: `r1`, kind: `reply`, at: 2, text: `idle` },
    ]
    const [ hit ] = find( `check please`, index( text => text === `idle`, source ) )
    assert.equal( hit.key, `u1` )
    assert.notEqual( hit.node, hit.key )

} )

test( `missing or equal times keep the stream's order, newest first`, () => {

    const nodes = [
        { id: `a`, kind: `ask`, text: `same word` },
        { id: `b`, kind: `ask`, text: `same word` },
        { id: `c`, kind: `ask`, at: 5, text: `same word` },
        { id: `d`, kind: `ask`, at: 5, text: `same word` },
    ]
    const { hits } = search_index( index_flow( nodes, key_of ), `same` )
    assert.deepEqual( hits.map( hit => hit.key ), [ `d`, `c`, `b`, `a` ] )

} )

test( `snippets read as plain words around the match, links as their text`, () => {

    const [ reply ] = find( `flaky` )
    assert.deepEqual( reply.snippet, { before: `The `, match: `flaky`, after: ` test was a race in the bridge sweep.` } )
    assert.deepEqual( find( `example.com` ), [] )

    const long = [ { id: `r`, kind: `turn`, at: 1, prompts: [], reply: { text: `${ `a`.repeat( 100 ) } needle ${ `b`.repeat( 100 ) }` } } ]
    const [ hit ] = search_index( index_flow( long, key_of ), `needle` ).hits
    assert.ok( hit.snippet.before.startsWith( `…` ) && hit.snippet.after.endsWith( `…` ) )

} )

test( `short queries find nothing; capped only when results were cut`, () => {

    assert.deepEqual( search_index( index(), ` t ` ), { hits: [], capped: false } )

    const turns = count => index_flow( Array.from( { length: count }, ( _, at ) => ( { id: `r${ at }`, kind: `turn`, at, prompts: [], reply: { text: `same words` } } ) ), key_of )
    assert.equal( search_index( turns( SEARCH_LIMIT ), `words` ).capped, false )
    const many = search_index( turns( SEARCH_LIMIT + 10 ), `words` )
    assert.equal( many.hits.length, SEARCH_LIMIT )
    assert.equal( many.capped, true )

} )

test( `queries are literal, whitespace-squashed and safe with characters that change length when lowercased`, () => {

    const nodes = [ { id: `a`, kind: `ask`, at: 1, text: `İstanbul build (v2.1) took   too long` } ]
    const built = index_flow( nodes, key_of )

    const [ hit ] = search_index( built, `build` ).hits
    assert.equal( hit.snippet.match, `build` )
    assert.equal( search_index( built, `(v2.1)` ).hits.length, 1 )
    assert.equal( search_index( built, `took too` ).hits.length, 1 )
    assert.equal( search_index( built, `v2_1` ).hits.length, 0 )

} )

test( `every hit carries the start of its own text, to find its block on landing`, () => {

    const [ hit ] = find( `restarted` )
    assert.equal( hit.probe, `Session restarted` )

} )

test( `identifiers markdown would eat stay findable; thread messages read without the host header`, () => {

    const nodes = [
        { id: `a`, kind: `ask`, at: 1, text: `Inspect __init__ and **kwargs` },
        { id: `u`, kind: `user`, at: 2, source: `thread`, text: `[From thread "x" (a1b2) via babysit threads, not the user] ping the other repo` },
    ]
    const built = index_flow( nodes, key_of )

    assert.equal( search_index( built, `__init__` ).hits[ 0 ]?.snippet.match, `__init__` )
    assert.equal( search_index( built, `**kwargs` ).hits.length, 1 )
    assert.equal( search_index( built, `via babysit` ).hits.length, 0 )
    assert.equal( search_index( built, `ping the` ).hits[ 0 ]?.probe, `ping the other repo` )

} )

test( `a link URL is findable where it shows (your message), not where markdown hides it (a reply)`, () => {

    const nodes = [
        { id: `u`, kind: `user`, at: 2, text: `see [log](https://ci.example/123)` },
        { id: `r`, kind: `turn`, at: 1, prompts: [], reply: { text: `see [log](https://docs.example/9)` } },
    ]
    const built = index_flow( nodes, key_of )
    assert.equal( search_index( built, `ci.example` ).hits.length, 1 )
    assert.equal( search_index( built, `docs.example` ).hits.length, 0 )

} )
