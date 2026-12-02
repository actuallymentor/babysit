import { log } from '../utils/log.js'
import { checked_display_name, rename_thread } from '../web_host/rename.js'
import { read_journal, read_thread_meta, update_thread_meta } from './journal.js'

/**
 * Auto-title: a thread launched without a name gets one from the person's
 * first message. Babysit's own launch prompt never reaches the journal as a
 * `user` entry (ingest drops it by marker), so the first `user` entry is the
 * person's. Older threads whose first message was journaled before are left
 * alone: titling them from a later message would be a guess.
 *
 * One attempt per thread: `meta.auto_title` is claimed under the meta lock
 * before the model call, then ends `done` / `failed` / `named` (a name set
 * meanwhile, which always wins). Failures and restarts never retry.
 *
 * Same model and kill switch as the TL;DR summarizer (`web: { summaries: false }`).
 */

const MAX_TITLE = 60
const MAX_INPUT_CHARS = 4_000

/**
 * @param {string} message - The person's first message
 * @returns {string} Prompt
 */
export const build_title_prompt = message => `Name this coding agent thread from the person's first message.

<message>
${ String( message ).slice( 0, MAX_INPUT_CHARS ) }
</message>

Reply with only the title: 2 to 6 words, sentence case, no quotes, no trailing punctuation. Name the task, not the person ("Fix login redirect loop", not "User wants a fix").`

/**
 * Pull a usable title out of a model reply (CLI output can carry a preamble: last line wins).
 * Invisible format characters go (a zero-width joiner only survives inside an emoji).
 * @param {string} output - Model text
 * @returns {string|null} Title, or null when unusable
 */
export const parse_title = output => {

    const line = String( output ?? `` ).split( `\n` ).map( text => text.trim() ).filter( Boolean ).at( -1 ) || ``
    const cleaned = line
        .replace( /(?<=\p{Extended_Pictographic}️?)‍(?=\p{Extended_Pictographic})|\p{Cf}/gu, match => match === `‍` ? match : `` )
        .replace( /^(title|name)\s*:\s*/i, `` )
        .replace( /^[\s"'`*#_-]+|[\s"'`*_.!]+$/g, `` )
        .replace( /\s+/g, ` ` )

    // Whole code points: never half an emoji
    const title = Array.from( cleaned ).slice( 0, MAX_TITLE ).join( `` ).trim()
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
 * @param {Function} [options.rename] - ( thread_id, name ) => applies the title everywhere (record, meta, tmux bar)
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
    rename = ( id, name ) => rename_thread( id, name, { update_meta: ( target, patch ) => update_thread_meta( target, patch, store ) } ),
    on_change = () => {},
} ) => {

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

    const title = async message => {

        const name = parse_title( await model( build_title_prompt( message ) ) )
        if( !name ) throw new Error( `model answered without a usable title` )

        // Someone named it while the model thought
        if( read_thread_meta( thread_id, store ).name ) {
            settle( `named` )
            return null
        }

        await rename( thread_id, name )
        settle( `done` )
        on_change()
        return name

    }

    return {

        /**
         * Newly ingested journal entries; the first person message titles an unnamed thread.
         * @param {Object[]} entries
         * @returns {Promise<string|null>} The new name, or null when nothing happened
         */
        offer( entries = [] ) {

            if( done || !enabled || !model ) return Promise.resolve( null )
            const first = entries.find( entry => entry.kind === `user` && entry.text?.trim() )
            if( !first ) return Promise.resolve( null )
            done = true

            // Only the thread's very first person message, not one after a restart or upgrade
            const earliest = read_journal( thread_id, store ).find( entry => entry.kind === `user` )
            if( earliest && earliest.id !== first.id ) return Promise.resolve( null )
            if( !claim() ) return Promise.resolve( null )

            return title( first.text ).catch( error => {
                settle( `failed` )
                log.info( `Thread title skipped for ${ thread_id }: ${ error.message }` )
                return null
            } )

        },

    }

}
