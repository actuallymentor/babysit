/**
 * Sidebar search: plain words plus `key:value` tokens. Pure, so node tests
 * can import it (triage.js pulls in the store).
 *
 *   repo:babysit    repo name or key contains
 *   agent:codex     agent contains
 *   label:urgent    a label contains
 *   is:pinned       pinned | loop | needs | running | waiting | idle | archived
 *
 * An unknown key (`foo:bar`) stays a plain word, so pasted URLs still match.
 */

const TOKEN_KEYS = [ `repo`, `agent`, `label`, `is` ]

/**
 * Split a query into plain words and tokens, lowercased.
 * @param {string} query - Search text
 * @returns {{ words: string[], tokens: { key: string, value: string }[] }}
 */
export const parse_query = ( query = `` ) => {

    const words = []
    const tokens = []

    for( const part of String( query ?? `` ).toLowerCase().split( /\s+/ ).filter( Boolean ) ) {
        const [ , key, value ] = part.match( /^([a-z]+):(.*)$/ ) || []
        // `repo:` mid-typing filters nothing yet, rather than emptying the list
        if( TOKEN_KEYS.includes( key ) ) value && tokens.push( { key, value } )
        else words.push( part )
    }

    return { words, tokens }

}

// What `is:` can ask of a row
const IS = {
    pinned: row => row.pinned,
    loop: row => row.loop,
    needs: row => Boolean( row.needs ),
    running: row => row.activity === `running`,
    waiting: row => row.activity === `waiting`,
    idle: row => row.activity === `idle`,
    archived: row => Boolean( row.archived ),
}

/**
 * Compile a query once into a predicate over row facts (see `live_facts`
 * and `closed_facts`), so a list filters without re-parsing per row.
 * @param {string} query - Search text
 * @returns {Function} facts → boolean; facts are `{ text, repo, agent, labels, pinned, loop, needs, activity, archived }`
 */
export const compile_query = query => {

    const { words, tokens } = parse_query( query )
    if( !words.length && !tokens.length ) return () => true
    const has = ( value, wanted ) => ( value || `` ).toLowerCase().includes( wanted )

    return facts => {
        const haystack = facts.text.toLowerCase()
        return words.every( word => haystack.includes( word ) ) && tokens.every( ( { key, value } ) => {
            if( key === `repo` ) return has( facts.repo, value )
            if( key === `agent` ) return has( facts.agent, value )
            if( key === `label` ) return facts.labels.some( label => has( label, value ) )
            // Own keys only: `is:constructor` or `is:__proto__` must not reach the prototype
            return Object.hasOwn( IS, value ) && IS[ value ]( facts )
        } )
    }

}

/** Whether one row's facts pass the query (one-off; lists use compile_query). */
export const matches_facts = ( facts, query ) => compile_query( query )( facts )

/** Facts of a live thread row (triage `build_rows`). */
export const live_facts = row => ( {
    text: [ row.name, row.session?.title, row.repo, row.session?.preview, row.session?.agent, ...row.labels || [] ].join( ` ` ),
    repo: `${ row.repo || `` } ${ row.repo_key || `` }`,
    agent: row.session?.agent,
    labels: row.labels || [],
    pinned: Boolean( row.pinned ),
    loop: Boolean( row.loop ),
    needs: row.needs,
    activity: row.session?.activity,
    archived: false,
} )

/**
 * Facts of a closed thread (fleet history entry); labels and pins live in
 * prefs by thread id and outlive the session.
 * @param {Object} thread - History entry
 * @param {Object} [prefs] - Normalized prefs
 */
export const closed_facts = ( thread, prefs = {} ) => ( {
    text: [ thread.name, thread.directory, thread.summary, thread.agent, ...prefs.labels?.[ thread.thread_id ] || [] ].join( ` ` ),
    repo: `${ thread.directory || `` } ${ thread.repo_key || `` }`,
    agent: thread.agent,
    labels: prefs.labels?.[ thread.thread_id ] || [],
    pinned: Boolean( prefs.pins?.includes( thread.thread_id ) ),
    loop: false,
    needs: null,
    activity: `closed`,
    archived: Boolean( thread.archived ),
} )
