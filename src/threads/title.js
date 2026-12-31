import { prompt_text } from '../settings/prompt_store.js'
import { log } from '../utils/log.js'
import { MAX_NAME_CHARACTERS } from '../web_bridge/protocol.js'
import { checked_display_name, rename_thread } from '../web_host/rename.js'
import { read_journal, read_thread_meta, update_thread_meta } from './journal.js'
import { without_files } from './named_files.js'

/**
 * Auto-title: a thread launched without a name gets one from the person's
 * first message.
 *
 * Web launches store the sheet's first message as `meta.first_message`: that
 * text, and only that text, names the thread, right at boot. The transcript is
 * never consulted for them (a launch prompt that slips past the marker filter
 * would otherwise become the title).
 *
 * Everything else (CLI launches, web launches without a message) falls back
 * to the journal. Babysit's own launch prompt never reaches the journal as a
 * `user` entry (ingest drops it by marker), so the first `user` entry is the
 * person's. Text Babysit types itself (a custom `initial_prompt` without the
 * marker, loop/watchdog prompts, rule actions) is skipped too. Older threads
 * whose first message was journaled before are left alone: titling them from
 * a later message would be a guess.
 *
 * One attempt per thread: `meta.auto_title` is claimed under the meta lock
 * before the model call, then ends `done` / `failed` / `named` (a name set
 * meanwhile, which always wins). Failures and restarts never retry.
 *
 * Same model and kill switch as the TL;DR summarizer (`web: { summaries: false }`).
 */

const MAX_TITLE = 60
const MAX_INPUT_CHARS = 4_000

// The admin can replace this part (Settings › Prompts › Thread names)
export const TITLE_INSTRUCTIONS = `2 to 6 words, sentence case, no quotes, no trailing punctuation. Name the task, not the person ("Fix login redirect loop", not "User wants a fix").`

/**
 * @param {string} message - The person's first message
 * @param {string} [instructions=TITLE_INSTRUCTIONS] - How to name it
 * @returns {string} Prompt
 */
export const build_title_prompt = ( message, instructions = TITLE_INSTRUCTIONS ) => `Name this coding agent thread from the person's first message.

<message>
${ String( message ).slice( 0, MAX_INPUT_CHARS ) }
</message>

Reply with only the title: ${ instructions }`

/**
 * Pull a usable title out of a model reply (CLI output can carry a preamble: last line wins).
 * Invisible format characters go (a zero-width joiner only survives inside an emoji).
 * @param {string} output - Model text
 * @returns {string|null} Title, or null when unusable
 */
export const parse_title = output => {

    const line = String( output ?? `` ).split( `\n` ).map( text => text.trim() ).filter( Boolean ).at( -1 ) || ``
    const cleaned = line
        // Format characters go, except the joiners scripts and emoji need...
        .replace( /(?![\u200C\u200D])\p{Cf}/gu, `` )
        // ...and a zero-width joiner only stays between two emoji (no lookbehind: Bun misreads it here)
        .replace( /(\p{Extended_Pictographic}[\uFE0F\p{Emoji_Modifier}]?)?\u200D/gu, ( match, emoji = ``, offset, text ) =>
            emoji && /^\p{Extended_Pictographic}/u.test( text.slice( offset + match.length ) ) ? match : emoji )
        .replace( /^(title|name)\s*:\s*/i, `` )
        .replace( /^[\s"'`*#_-]+|[\s"'`*_.!]+$/g, `` )
        .replace( /\s+/g, ` ` )

    // Whole code points (never half an emoji), within the name limit in UTF-16 units
    const points = Array.from( cleaned ).slice( 0, MAX_TITLE )
    while( points.join( `` ).length > MAX_NAME_CHARACTERS ) points.pop()
    // A cut emoji sequence must not end on its joiner
    const title = points.join( `` ).replace( /\u200D+$/u, `` ).trim()
    if( /^all$/i.test( title ) ) return null

    try {
        return checked_display_name( title )
    } catch {
        return null
    }

}

/**
 * @param {Object} options
 * @param {string} options.thread_id - Thread
 * @param {Object} options.session - Launch record (its `name` counts as a given title)
 * @param {Function|null} options.model - async ( prompt ) => text
 * @param {boolean} [options.enabled=true] - Kill switch
 * @param {string} [options.launch_prompt] - Babysit's launch prompt (matched by prefix: it can gain a clone-safety tail)
 * @param {string[]} [options.automated] - Other texts Babysit types itself (prompts, rule actions), matched whole
 * @param {Function} [options.rename] - ( thread_id, name ) => applies the title everywhere, only if still
 *   unnamed under the meta lock; null when a name won
 * @param {Function} [options.on_change] - Called after a rename
 * @param {Object} [options.store] - `{ root }` (tests)
 * @returns {{ offer: Function }}
 */
export const create_titler = ( {
    thread_id,
    session,
    model,
    enabled = true,
    store = {},
    launch_prompt = null,
    automated = [],
    rename = ( id, name ) => rename_thread( id, name, { if_unnamed: true, update_meta: ( target, patch ) => update_thread_meta( target, patch, store ) } ),
    on_change = () => {},
} ) => {

    // Babysit's own input, whitespace-normalised. Only the whole launch prompt matches
    // as a prefix, so "Keep going with the parser" still counts as the person's
    const squash = text => String( text ).replace( /\s+/g, ` ` ).trim()
    const launch = typeof launch_prompt === `string` ? squash( launch_prompt ) : ``
    const exact = new Set( automated.filter( text => typeof text === `string` ).map( squash ).filter( Boolean ) )
    // A short launch prompt only matches whole, or "Fix" would swallow "Fix login"
    const launched = text => text === launch || launch.length >= 40 && text.startsWith( launch )
    const is_babysit = text => Boolean( launch ) && launched( squash( text ) ) || exact.has( squash( text ) )
    const is_person = entry => entry.kind === `user` && Boolean( entry.text?.trim() ) && !is_babysit( entry.text )

    // Decided once per runtime: after the first person message, never look again
    let done = false

    const settle = state => update_thread_meta( thread_id, meta => ( { ...meta, auto_title: state } ), store )

    // Claim under the meta lock: two monitors on one thread cannot both title it
    const claim = () => {
        let claimed = false
        update_thread_meta( thread_id, meta => {
            if( session.name || meta.name || meta.auto_title ) return meta
            claimed = true
            return { ...meta, auto_title: `claimed` }
        }, store )
        return claimed
    }

    // The web sheet's first message; undefined when there is none (or the store is unreadable)
    const seeded = () => {
        try {
            const text = read_thread_meta( thread_id, store ).first_message
            return typeof text === `string` && text.trim() ? without_files( text ) : undefined
        } catch ( error ) {
            log.debug( `Could not read the first message for ${ thread_id }: ${ error.message }` )
            return undefined
        }
    }

    const title = async message => {

        const name = parse_title( await model( build_title_prompt( message, prompt_text( `title`, TITLE_INSTRUCTIONS ) ) ) )
        if( !name ) throw new Error( `model answered without a usable title` )

        // Someone named it while the model thought: theirs wins (checked under the meta lock)
        if( !await rename( thread_id, name ) ) {
            settle( `named` )
            return null
        }

        settle( `done` )
        on_change()
        return name

    }

    return {

        /**
         * Newly ingested journal entries; the first person message titles an unnamed thread.
         * A web first message (`meta.first_message`) wins and needs no entries: call with none at boot.
         * @param {Object[]} entries
         * @returns {Promise<string|null>} The new name, or null when nothing happened
         */
        offer( entries = [] ) {

            if( done || !enabled || !model ) return Promise.resolve( null )

            // Web launch with a first message: that text names it, with or without entries
            const seed = seeded()
            const first = seed ? null : entries.find( is_person )
            if( !seed && !first ) return Promise.resolve( null )
            done = true

            // Only the thread's very first person message, not one after a restart or upgrade.
            // A store error (lock timeout) must not throw into the ingest that called us
            try {
                if( first ) {
                    const earliest = read_journal( thread_id, store ).find( is_person )
                    if( earliest && earliest.id !== first.id ) return Promise.resolve( null )
                }
                if( !claim() ) return Promise.resolve( null )
            } catch ( error ) {
                log.info( `Thread title skipped for ${ thread_id }: ${ error.message }` )
                return Promise.resolve( null )
            }

            // Never rejects: the runtime fires this and forgets it
            return title( seed ?? first.text ).catch( error => {
                log.info( `Thread title skipped for ${ thread_id }: ${ error.message }` )
                try {
                    settle( `failed` )
                } catch ( settle_error ) {
                    log.debug( `Could not record the failed title for ${ thread_id }: ${ settle_error.message }` )
                }
                return null
            } )

        },

    }

}
