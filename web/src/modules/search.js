/**
 * Thread-wide search: every word in the stream (replies, TL;DRs, your
 * messages, asks, Babysit's events, muted turns) as hits that point at the
 * flow node holding them. Pure, no React: the timeline renders the hits and
 * opens the node a hit points at.
 */

// Enough context either side to tell hits apart, short enough for one row
const CONTEXT = 48

// The most hits a query lists: past that, typing more narrows it
export const SEARCH_LIMIT = 50

// Markdown punctuation a person never reads: the snippet shows the words
const MARKUP = /(```|~~~|\*\*|__|`|^#{1,6}\s|^\s*[-*+>]\s)/gm

/** Markdown → one line of plain words. */
const plain = text => ( text || `` ).replace( MARKUP, `` ).replace( /\s+/g, ` ` ).trim()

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
 * Every searchable text of one flow node, with the node it opens.
 * Muted nodes keep their own key for the replies they fold, while the
 * prompts in front of them are bubbles of their own.
 * @param {Object} node - Flow node from turn_cards
 * @param {Function} key_of - Node → the key the timeline renders it under
 * @returns {{ key: string, kind: string, at: number|null, text: string }[]}
 */
const texts_of = ( node, key_of ) => {

    const key = key_of( node )
    const at = node.at ?? null

    if( node.kind === `turn` ) return [
        { key, kind: `reply`, at, text: node.entry_kind === `tldr` ? `${ node.text }\n${ node.reply?.text || `` }` : node.reply?.text || `` },
        ...node.prompts.map( prompt => ( { key, kind: `prompt`, at: prompt.at ?? at, text: prompt.text } ) ),
    ]

    if( node.kind === `events` ) return node.events.map( event => ( { key, kind: `event`, at: event.at ?? at, text: event.text } ) )

    if( node.kind === `muted` ) return [
        ...node.prompts.map( prompt => ( { key: key_of( prompt ), kind: `prompt`, at: prompt.at ?? null, text: prompt.text } ) ),
        ...( node.sent || [] ).map( said => ( { key, kind: `prompt`, at: said.at ?? null, text: said.text } ) ),
        ...node.turns.map( turn => ( { key, kind: `reply`, at: turn.at ?? null, text: turn.reply?.text || turn.text } ) ),
    ]

    if( node.kind === `ask` ) return [ { key, kind: `ask`, at, text: node.text } ]

    if( node.kind === `artifact` ) return [ { key, kind: `artifact`, at, text: node.text } ]

    // Unanswered prompts arrive as bare user entries
    if( node.kind === `user` ) return [ { key, kind: `prompt`, at, text: node.text } ]

    return []

}

/**
 * Search the thread, newest hit first: one hit per text that holds the
 * query (case ignored), so a long reply counts once.
 * @param {Object[]} nodes - Flow nodes, then unanswered prompts, oldest first
 * @param {string} query - What was typed; under 2 characters finds nothing
 * @param {Function} key_of - Node → the key the timeline renders it under
 * @returns {{ key: string, kind: string, at: number|null, snippet: Object }[]} At most SEARCH_LIMIT hits
 */
export const search_flow = ( nodes, query, key_of ) => {

    const needle = query.trim().toLowerCase()
    if( needle.length < 2 ) return []

    const hits = []

    // Newest first: the reader is usually after something recent
    for( const node of [ ...nodes ].reverse() ) {
        for( const { text: raw, ...hit } of texts_of( node, key_of ).reverse() ) {
            const text = plain( raw )
            const index = text.toLowerCase().indexOf( needle )
            if( index < 0 ) continue
            hits.push( { ...hit, snippet: snippet_of( text, index, needle.length ) } )
            if( hits.length >= SEARCH_LIMIT ) return hits
        }
    }

    return hits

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

    const needle = query.trim().toLowerCase()
    if( !root || !needle ) return []

    const ranges = []
    const walker = document.createTreeWalker( root, NodeFilter.SHOW_TEXT )

    for( let text = walker.nextNode(); text; text = walker.nextNode() ) {
        const haystack = text.data.toLowerCase()
        for( let index = haystack.indexOf( needle ); index >= 0; index = haystack.indexOf( needle, index + needle.length ) ) {
            const range = document.createRange()
            range.setStart( text, index )
            range.setEnd( text, index + needle.length )
            ranges.push( range )
        }
    }

    return ranges

}
