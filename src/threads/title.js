import { log } from '../utils/log.js'
import { checked_display_name, rename_thread } from '../web_host/rename.js'
import { read_thread_meta, update_thread_meta } from './journal.js'

/**
 * Auto-title: a thread launched without a name gets one from the person's
 * first message. Babysit's own launch prompt never reaches the journal as a
 * `user` entry (ingest drops it by marker), so the first `user` entry is the
 * person's. One attempt per thread (`meta.auto_title`), recorded before the
 * model call so restarts and failures never retry in a loop. A name set
 * meanwhile (`--name`, `babysit rename`, the web) always wins.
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
 * @param {string} output - Model text
 * @returns {string|null} Title, or null when unusable
 */
export const parse_title = output => {

    const line = String( output ?? `` ).split( `\n` ).map( text => text.trim() ).filter( Boolean ).at( -1 ) || ``
    const title = line
        .replace( /^(title|name)\s*:\s*/i, `` )
        .replace( /^[\s"'`*#_]+|[\s"'`*_.!]+$/g, `` )
        .replace( /\s+/g, ` ` )
        .slice( 0, MAX_TITLE )
        .trim()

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
 * @param {Function} [options.rename=rename_thread] - Applies the title everywhere (record, meta, tmux bar)
 * @param {Function} [options.on_change] - Called after a rename
 * @param {Object} [options.store] - `{ root }` (tests)
 * @returns {{ offer: Function }}
 */
export const create_titler = ( { thread_id, session, model, enabled = true, rename = rename_thread, on_change = () => {}, store = {} } ) => {

    let done = false

    const named = () => {
        const meta = read_thread_meta( thread_id, store )
        return Boolean( session.name || meta.name || meta.auto_title )
    }

    const title = async message => {

        update_thread_meta( thread_id, meta => ( { ...meta, auto_title: `pending` } ), store )
        const name = parse_title( await model( build_title_prompt( message ) ) )
        if( !name ) throw new Error( `model answered without a usable title` )

        // Someone named it while the model thought
        const meta = read_thread_meta( thread_id, store )
        if( meta.name ) return null

        await rename( thread_id, name )
        update_thread_meta( thread_id, current => ( { ...current, auto_title: `done` } ), store )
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
            if( named() ) return Promise.resolve( null )
            return title( first.text ).catch( error => {
                log.info( `Thread title skipped for ${ thread_id }: ${ error.message }` )
                return null
            } )
        },

    }

}
