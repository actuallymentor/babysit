/**
 * Thread-wide search: every word in the stream (replies, TL;DRs, your
 * messages, asks, Babysit's events, muted turns) as hits that point at the
 * flow node holding them. Pure, no React: the timeline renders the hits and
 * opens the node a hit points at.
 */

import { thread_message_text } from './format.js'
import { read_images } from './images.js'

// Enough context either side to tell hits apart, short enough for one row
const CONTEXT = 48

// The most hits a query lists: past that, typing more narrows it
export const SEARCH_LIMIT = 50

// Markdown punctuation a person never reads: the snippet shows the words
const MARKUP = /(```|~~~|\*\*|__|`|^#{1,6}\s|^\s*[-*+>]\s)/gm
// Links read as their text: a URL is never on screen to land on
const LINK = /!?\[([^\]]*)\]\([^)]*\)/g

/** Whitespace runs → one space: how the index and the landing compare text. */
export const squash = text => ( text || `` ).replace( /\s+/g, ` ` ).trim()

/** Markdown → one line of plain words. */
const plain = text => squash( ( text || `` ).replace( LINK, `$1` ).replace( MARKUP, `` ) )

/**
 * One line of what was written: `__init__` and `**kwargs` stay findable. Replies render
 * markdown, so their links read as their text; everything else shows its text verbatim.
 */
const literal = ( text, kind ) => squash( kind === `reply` ? ( text || `` ).replace( LINK, `$1` ) : text )

// Characters a regex reads as syntax: a query is always literal text
const SYNTAX = /[.*+?^${}()|[\]\\]/g

/**
 * The query as a case-insensitive pattern, any whitespace run between its
 * words (rendered text keeps newlines and runs). Matching the original text,
 * never a lowercased copy: `İ` lowercases to two characters and would shift offsets.
 * @param {string} query - What was typed
 * @param {string} [flags] - Extra flags (`g` to walk every match)
 * @returns {RegExp|null} Null under 2 characters
 */
export const query_pattern = ( query, flags = `` ) => {
    const needle = squash( query )
    if( needle.length < 2 ) return null
    const source = needle.split( ` ` ).map( word => word.replace( SYNTAX, `\\$&` ) ).join( `\\s+` )
    return new RegExp( source, `iu${ flags }` )
}

// How much of a text tells its block apart from its neighbours in one card
const PROBE = 40

/**
 * A row's worth of text around the first match.
 * @param {string} text - Plain text holding the match
 * @param {number} index - Where the match starts
 * @param {number} length - Match length
 * @returns {{ before: string, match: string, after: string }}
 */
const snippet_of = ( text, index, length ) => {
    const start = Math.max( 0, index - CONTEXT )
    const end = Math.min( text.length, index + length + CONTEXT )
    return {
        before: `${ start > 0 ? `…` : `` }${ text.slice( start, index ) }`,
        match: text.slice( index, index + length ),
        after: `${ text.slice( index + length, end ) }${ end < text.length ? `…` : `` }`,
    }
}

/**
 * Every searchable text of one flow node. `node` is the flow node to page
 * back to and open; `key` the rendered element to land on. They differ only
 * for the prompts in front of a muted fold, which are bubbles of their own.
 * @param {Object} node - Flow node from turn_cards, or an unanswered prompt
 * @param {Function} key_of - Node → the key the timeline renders it under
 * @returns {{ node: string, key: string, kind: string, at: number|null, text: string }[]}
 */
const texts_of = ( node, key_of ) => {

    const key = key_of( node )
    const at = node.at ?? null
    // A thread message reads without the host's provenance header, and its images without their paths, as the timeline shows it
    const text_at = ( kind, item, target = key ) => ( { node: key, key: target, kind, at: item.at ?? at, text: read_images( thread_message_text( item.text, item.source ) ).text } )

    if( node.kind === `turn` ) return [
        { node: key, key, kind: `reply`, at, text: node.entry_kind === `tldr` ? `${ node.text }\n\n${ node.reply?.text || `` }` : node.reply?.text || `` },
        ...node.prompts.map( prompt => text_at( `prompt`, prompt ) ),
    ]

    if( node.kind === `events` ) return node.events.map( event => text_at( `event`, event ) )

    if( node.kind === `muted` ) return [
        ...node.prompts.map( prompt => text_at( `prompt`, prompt, key_of( prompt ) ) ),
        ...( node.sent || [] ).map( said => text_at( `prompt`, said ) ),
        ...node.turns.map( turn => text_at( `reply`, { at: turn.at, text: turn.reply?.text || turn.text } ) ),
    ]

    if( node.kind === `ask` ) return [ text_at( `ask`, node ) ]
    if( node.kind === `artifact` ) return [ text_at( `artifact`, node ) ]

    // Unanswered prompts arrive as bare user entries
    if( node.kind === `user` ) return [ text_at( `prompt`, node ) ]

    return []

}

/**
 * The thread as searchable rows, newest first, markdown already reduced to
 * words: built once per stream change, so a keystroke only scans.
 * @param {Object[]} nodes - Flow nodes, then unanswered prompts, oldest first
 * @param {Function} key_of - Node → the key the timeline renders it under
 * @returns {Object[]} Rows `{ node, key, kind, at, text, words, probe }`: `text` as written, `words` with
 *   markdown dropped (a query across `**bold**` still finds it), `probe` = its start, to find its own block on landing
 */
export const index_flow = ( nodes, key_of ) => nodes
    .flatMap( node => texts_of( node, key_of ) )
    .map( row => ( { ...row, text: literal( row.text, row.kind ), words: plain( row.text ), probe: squash( row.text ).slice( 0, PROBE ) } ) )
    .filter( row => row.text )
    // Newest first: the reader is usually after something recent. Reversed before
    // the (stable) sort, so equal or missing times keep the stream's order, newest first
    .reverse()
    .sort( ( first, second ) => ( second.at || 0 ) - ( first.at || 0 ) )

/**
 * Search the index: one hit per text that holds the query (case ignored),
 * so a long reply counts once.
 * @param {Object[]} index - From index_flow
 * @param {string} query - What was typed; under 2 characters finds nothing
 * @returns {{ hits: Object[], capped: boolean }} At most SEARCH_LIMIT hits `{ node, key, kind, at, probe, snippet }`; capped when more matched
 */
export const search_index = ( index, query ) => {

    const pattern = query_pattern( query )
    if( !pattern ) return { hits: [], capped: false }

    const hits = []

    for( const { text, words, ...row } of index ) {
        // As read (a clean snippet), else as written: `__init__` or `**kwargs` only match there
        const source = pattern.test( words ) ? words : pattern.test( text ) ? text : null
        if( !source ) continue
        if( hits.length === SEARCH_LIMIT ) return { hits, capped: true }
        const match = pattern.exec( source )
        hits.push( { ...row, snippet: snippet_of( source, match.index, match[ 0 ].length ) } )
    }

    return { hits, capped: false }

}

/**
 * Ranges of every match of the query inside an element's rendered text,
 * for the CSS highlight and the scroll target. Matches inside one text node
 * only: a query across formatting (`**bold** word`) falls back to the card.
 * @param {Element} root - Rendered node
 * @param {string} query - What was searched
 * @returns {Range[]} Matches in document order
 */
export const match_ranges = ( root, query ) => {

    const pattern = query_pattern( query, `g` )
    if( !root || !pattern ) return []

    const ranges = []
    const walker = document.createTreeWalker( root, NodeFilter.SHOW_TEXT )

    for( let text = walker.nextNode(); text; text = walker.nextNode() ) {
        // A reply's own buttons (a code block's Copy) are chrome, not what it said
        if( text.parentElement?.closest( `[data-testid="markdown-message"] button` ) ) continue
        for( const match of text.data.matchAll( pattern ) ) {
            const range = document.createRange()
            range.setStart( text, match.index )
            range.setEnd( text, match.index + match[ 0 ].length )
            ranges.push( range )
        }
    }

    return ranges

}
