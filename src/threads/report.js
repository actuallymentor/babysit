import { log } from '../utils/log.js'
import { DEFAULT_REPORT_PROMPT, MAX_REPORT_PROMPT_CHARACTERS } from '../web_bridge/protocol.js'

/**
 * On-demand side chat: the person sends the default opener (a status report)
 * or asks anything and the session's workhorse model answers from the thread's
 * own records: recent journal and TL;DRs, plan, where-we're-at, queue and
 * open asks. Never typed into the pane, never automatic (the close check,
 * close_check.js, reuses only its thread_records). One report in
 * flight per launch; it runs in the background, never on the monitor tick.
 *
 *   bare ask (no question, no chat) → JSON { done, now, needs, next }   published as `sections`
 *   any question                    → free text                          published as `answer`
 *
 * Prompt = instructions (editable in the web, prefs `report_prompt`) + the
 * thread's records + the answer contract, last so it overrides the instructions.
 * Only the instructions change; a custom prompt can't redefine the sections
 * (best effort: it is still a model reading it).
 */

export const REPORT_TIMEOUT_MS = 100_000
export const REPORT_MAX_TOKENS = 2_000
export const REPORT_JOURNAL_ENTRIES = 60
const MAX_ENTRY_CHARS = 1_500
const MAX_ACTIVITY_CHARS = 24_000
const MAX_SECTION = 1_200
const MAX_ANSWER = 8_000
const MAX_ERROR = 200
const MAX_LIST_ITEMS = 30
const MAX_PROMPT_BYTES = 100_000
const SECTION_KEYS = [ `done`, `now`, `needs`, `next` ]

// Model text is shown, never executed: drop controls except newline and tab
const clean_text = ( text, max ) => String( text ?? `` ).replace( /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, `` ).trim().slice( 0, max )
const one_line = ( text, max ) => String( text ?? `` ).replace( /\s+/g, ` ` ).trim().slice( 0, max )

/**
 * The instructions a report uses: the custom ones, else the default. Published
 * with the report (`prompt`), so the web knows which prompt it was written with.
 * @param {string|null} instructions - prefs `report_prompt`
 * @returns {string}
 */
export const report_guidance = instructions => clean_text( instructions, MAX_REPORT_PROMPT_CHARACTERS ) || DEFAULT_REPORT_PROMPT

/**
 * The thread's own records as prompt text: name, catch-up, plan, queue, open
 * asks and the recent journal. Shared by the side chat and the close check.
 * @param {Object} input - `{ name, entries, plan, where, summary, queue, asks }` (see build_report_prompt)
 * @param {number} [activity_room=MAX_ACTIVITY_CHARS] - Characters of journal to keep (the newest)
 * @returns {string}
 */
export const thread_records = ( { name = null, entries = [], plan = [], where = null, summary = null, queue = [], asks = [] }, activity_room = MAX_ACTIVITY_CHARS ) => {

    const activity = entries
        .map( entry => `[${ entry.at || `?` }] ${ entry.kind }${ entry.meta?.type ? `/${ entry.meta.type }` : `` }: ${ one_line( entry.text, MAX_ENTRY_CHARS ) }` )
        .join( `\n` )
        .slice( -activity_room )
        // Transcript text is untrusted: it must not close the block it sits in
        .replace( /<\/?activity>/gi, tag => tag.replace( `<`, `‹` ) )
    const section = ( title, lines ) => lines.length ? `${ title }:\n${ lines.join( `\n` ) }\n\n` : ``

    return `${ name ? `Thread: "${ one_line( name, 80 ) }"\n\n` : `` }${ section( `Current catch-up`, where ? [ `- Now: ${ where.now || `-` }`, `- Needs from the person: ${ where.needs || `nothing` }`, `- Next: ${ where.next || `-` }` ] : summary ? [ summary ] : [] ) }${ section( `Agent's plan`, plan.map( step => `- [${ step.status }] ${ one_line( step.text, 200 ) }` ) ) }${ section( `Queued messages (not sent yet)`, queue.slice( 0, MAX_LIST_ITEMS ).map( item => `- (${ item.trigger }) ${ one_line( item.text, 300 ) }` ) ) }${ section( `Open questions the agent asked`, asks.slice( 0, MAX_LIST_ITEMS ).map( ask => `- ${ one_line( ask.text, 500 ) }` ) ) }Recent activity (journal, oldest first; tldr = turn summaries):
<activity>
${ activity || `(nothing recorded yet)` }
</activity>`

}

/**
 * The report prompt.
 * @param {Object} input
 * @param {string|null} [input.instructions] - Custom instructions; blank means DEFAULT_REPORT_PROMPT
 * @param {string|null} [input.name] - Thread name
 * @param {Object[]} [input.entries] - Recent journal entries, oldest first
 * @param {Object[]} [input.plan] - Plan steps
 * @param {Object|null} [input.where] - `{ now, needs, next }`
 * @param {string|null} [input.summary] - Legacy summary paragraph
 * @param {Object[]} [input.queue] - Pending queue items
 * @param {Object[]} [input.asks] - Open asks from this thread
 * @param {string} [input.question] - The person's question
 * @param {Object[]} [input.context] - Earlier `{ role, text }` turns of this side chat
 * @returns {string} Prompt
 */
const compose_report_prompt = ( { instructions = null, question, context = [], ...records }, activity_room ) => {

    // Any question gets a direct answer; only a bare ask is a sectioned status report
    const follow_up = context.length > 0 || Boolean( question )
    const guidance = report_guidance( instructions )

    // A fixed first line: the prompt travels as one argv string, and custom
    // text starting with `-` (a markdown bullet) would read as a CLI option
    return `Instructions:
${ guidance }

Use only the records below; say so when they do not tell.

${ thread_records( records, activity_room ) }

${ follow_up
        ? `${ context.length ? `Conversation so far:\n${ context.map( turn => `${ turn.role === `user` ? `Person` : `You` }: ${ turn.text }` ).join( `\n\n` ) }\n\n` : `` }Person: ${ question || `Go on.` }\n\nAnswer the person directly in plain text (short paragraphs or a short list). No JSON.`
        : `Whatever the instructions above say, reply with only JSON, each field a markdown string:
{"done": "...", "now": "...", "needs": "...", "next": "..."}

- done: what the agent has accomplished so far, outcomes first
- now: what is happening right now, or what it waits for
- needs: the specific decisions, answers or actions needed from the person; an empty string when none
- next: the remaining work and what comes after it` }`

}

export const build_report_prompt = ( input ) => {
    // One argv string: stay well under Linux's 128 KiB per-argument limit by
    // giving the activity log less room until the whole prompt fits
    for( let room = MAX_ACTIVITY_CHARS; ; room = Math.floor( room / 2 ) ) {
        const prompt = compose_report_prompt( input, room )
        if( Buffer.byteLength( prompt ) <= MAX_PROMPT_BYTES || room < 1_000 ) return prompt
    }
}

/**
 * Read a model's report.
 * @param {string} output - Model text
 * @param {Object} [options]
 * @param {boolean} [options.follow_up=false] - Free-text answer expected
 * @returns {{ sections: Object }|{ answer: string }|null}
 */
export const parse_report = ( output, { follow_up = false } = {} ) => {

    const text = String( output ?? `` )

    if( follow_up ) {
        // A model that answers JSON anyway: take its answer field
        try {
            const value = JSON.parse( text.trim() )
            if( typeof value?.answer === `string` ) return value.answer.trim() ? { answer: clean_text( value.answer, MAX_ANSWER ) } : null
        } catch { /* plain text, as asked */ }
        const answer = clean_text( text, MAX_ANSWER )
        return answer ? { answer } : null
    }

    const start = text.indexOf( `{` )
    const end = text.lastIndexOf( `}` )
    if( start < 0 || end <= start ) return null
    try {
        const value = JSON.parse( text.slice( start, end + 1 ) )
        // Each section is text or absent: an object would show as `[object Object]`
        if( SECTION_KEYS.some( key => value?.[ key ] != null && typeof value[ key ] !== `string` ) ) return null
        const sections = Object.fromEntries( SECTION_KEYS.map( key => [ key, clean_text( value?.[ key ], MAX_SECTION ) ] ) )
        if( !sections.done && !sections.now && !sections.next ) return null
        if( /^nothing (is )?needed/i.test( sections.needs ) ) sections.needs = ``
        return { sections }
    } catch {
        return null
    }

}

/** Refused before it started (busy, no model); the message is safe to show. */
export class ReportRefused extends Error {}

/**
 * One per thread runtime: runs at most one report at a time and keeps the
 * latest outcome for the monitor state.
 * @param {Object} options
 * @param {string} options.thread_id - Thread (logs only)
 * @param {Function|null} options.model - async ( prompt ) => text, with `model_name`
 * @param {Function} options.inputs - () => build_report_prompt input without question/context
 * @param {Function} [options.on_change] - Called whenever `latest` changes
 * @param {Function} [options.now=Date.now] - Clock seam
 * @param {number} [options.timeout_ms=REPORT_TIMEOUT_MS] - Give up after
 * @returns {{ request: Function, latest: Object|null, busy: boolean, available: boolean }}
 */
export const create_reporter = ( { thread_id, model, inputs, on_change = () => {}, now = Date.now, timeout_ms = REPORT_TIMEOUT_MS } ) => {

    let latest = null
    let in_flight = null
    const model_name = model?.model_name || `unknown`

    const settle = ( fields, started ) => {
        latest = { ...latest, ...fields, ms: Math.max( 0, now() - started ), at: new Date( now() ).toISOString() }
        on_change()
    }

    const run = async ( { request_id, question, context }, started ) => {
        const follow_up = context.length > 0 || Boolean( question )
        let timer = null
        let call = null
        try {
            const input = inputs()
            const prompt = build_report_prompt( { ...input, question, context } )
            // Which instructions this report follows, for the web's Outdated check
            if( latest?.request_id === request_id ) latest = { ...latest, prompt: report_guidance( input.instructions ) }
            const timeout = new Promise( ( _, reject ) => {
                timer = setTimeout( () => reject( new Error( `The model took too long` ) ), timeout_ms )
            } )
            call = model( prompt )
            const parsed = parse_report( await Promise.race( [ call, timeout ] ), { follow_up } )
            if( !parsed ) throw new Error( `The model gave no usable answer` )
            if( latest?.request_id === request_id ) settle( { status: `done`, ...parsed }, started )
        } catch ( error ) {
            log.info( `Status report failed for ${ thread_id }: ${ error.message }` )
            if( latest?.request_id === request_id ) settle( { status: `failed`, error: one_line( error.message, MAX_ERROR ) || `Failed` }, started )
        } finally {
            clearTimeout( timer )
            // A timed-out call still runs (docker exec, quota): stay busy until it ends,
            // so a new report can't stack another one beside it
            await call?.catch( () => {} )
        }
    }

    return {

        get latest() {
            return latest
        },

        get busy() {
            return Boolean( in_flight )
        },

        available: Boolean( model ),

        /**
         * Start one report in the background.
         * @param {Object} request - Validated `report` request
         * @returns {string} Result message
         */
        request( { request_id, question, context = [] } ) {
            if( !model ) throw new ReportRefused( `No model can write reports for this session` )
            if( in_flight ) throw new ReportRefused( `A report is already being written; wait for it` )

            const started = now()
            latest = { request_id, status: `pending`, model: model_name, ms: 0, at: new Date( started ).toISOString() }
            on_change()
            in_flight = run( { request_id, question, context }, started ).finally( () => {
                in_flight = null
            } )
            return `Writing report…`
        },

        /** Tests await the background call */
        settled: () => in_flight || Promise.resolve(),

    }

}
