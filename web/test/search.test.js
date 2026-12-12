import assert from 'node:assert/strict'
import test from 'node:test'
import { SEARCH_LIMIT, search_flow } from '../src/modules/search.js'
import { timeline_items, turn_cards } from '../src/modules/flow.js'

const key_of = item => item.id || `${ item.kind }-${ item.at }`

const entries = [
    { id: `u1`, kind: `user`, at: 1, text: `Find the flaky test` },
    { id: `r1`, kind: `reply`, at: 2, text: `The **flaky** test was a race in the bridge sweep.` },
    { id: `e1`, kind: `event`, at: 3, text: `Session restarted` },
    { id: `a1`, kind: `ask`, at: 4, text: `Should I bump the timeout?`, meta: { ask_id: `x` } },
    { id: `u2`, kind: `user`, at: 5, text: `Not answered yet: check the timeout` },
]

const nodes = () => {
    const { flow, open } = turn_cards( timeline_items( entries ) )
    return [ ...flow, ...open ]
}


test( `hits point at the node that renders the text, newest first`, () => {

    const hits = search_flow( nodes(), `timeout`, key_of )
    assert.deepEqual( hits.map( hit => [ hit.key, hit.kind ] ), [ [ `u2`, `prompt` ], [ `a1`, `ask` ] ] )

    // A prompt lives on the turn card that answered it
    const flaky = search_flow( nodes(), `FLAKY`, key_of )
    assert.deepEqual( flaky.map( hit => [ hit.key, hit.kind ] ), [ [ `r1`, `prompt` ], [ `r1`, `reply` ] ] )

    assert.deepEqual( search_flow( nodes(), `restarted`, key_of ).map( hit => hit.key ), [ `events-e1` ] )

} )

test( `snippets read as plain words around the match`, () => {

    const [ , reply ] = search_flow( nodes(), `flaky`, key_of )
    assert.deepEqual( reply.snippet, { before: `The `, match: `flaky`, after: ` test was a race in the bridge sweep.` } )

    const long = [ { id: `r`, kind: `turn`, at: 1, prompts: [], reply: { text: `${ `a`.repeat( 100 ) } needle ${ `b`.repeat( 100 ) }` } } ]
    const [ hit ] = search_flow( long, `needle`, key_of )
    assert.ok( hit.snippet.before.startsWith( `…` ) && hit.snippet.after.endsWith( `…` ) )

} )

test( `short queries find nothing and long result lists stop at the limit`, () => {

    assert.deepEqual( search_flow( nodes(), ` t `, key_of ), [] )

    const many = Array.from( { length: SEARCH_LIMIT + 10 }, ( _, index ) => ( { id: `r${ index }`, kind: `turn`, at: index, prompts: [], reply: { text: `same words` } } ) )
    assert.equal( search_flow( many, `words`, key_of ).length, SEARCH_LIMIT )

} )
