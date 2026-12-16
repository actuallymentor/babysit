/**
 * The thread stream as data: journal entries → timeline items (TL;DRs paired
 * with their replies) → flow nodes (turn cards, folded events, asks). Pure,
 * no React: Timeline.jsx renders the nodes, tests drive these directly.
 */

/**
 * Pair each TL;DR with the reply it summarises: same turn when the host says
 * so, else the newest reply at or before it. Replies no TL;DR covers become
 * entries of their own, so nothing the agent said is lost.
 * @param {Object[]} entries - Thread entries, oldest first
 * @returns {Object[]} Timeline items, oldest first (the stream reads down)
 */
export const timeline_items = entries => {

    const replies = []
    const reply_by_turn = new Map()
    for( const entry of entries ) {
        if( entry.kind !== `reply` ) continue
        replies.push( entry )
        const turn_id = entry.meta?.turn_id
        // Preserve first-match semantics for turn_id lookups
        if( turn_id && !reply_by_turn.has( turn_id ) ) reply_by_turn.set( turn_id, entry )
    }

    const claimed = new Set()
    const items = []

    for( const entry of entries ) {
        if( entry.kind === `tldr` ) {
            const turn_id = entry.meta?.turn_id
            let reply = turn_id ? reply_by_turn.get( turn_id ) : undefined
            if( !reply ) {
                // Scan backwards without cloning/reversing the replies array (O(N) vs O(N^2))
                const entry_at = entry.at || 0
                for( let i = replies.length - 1; i >= 0; i-- ) {
                    const candidate = replies[ i ]
                    if( ( candidate.at || 0 ) <= entry_at && !claimed.has( candidate.id ) ) {
                        reply = candidate
                        break
                    }
                }
            }
            if( reply ) claimed.add( reply.id )
            items.push( { ...entry, reply } )
        } else if( entry.kind === `event` || entry.kind === `user` || entry.kind === `ask` || entry.kind === `artifact` ) {
            items.push( entry )
        }
    }

    const orphans = replies.filter( reply => !claimed.has( reply.id ) ).map( reply => ( { ...reply, reply } ) )

    return [ ...items, ...orphans ].sort( ( first, second ) => ( first.at || 0 ) - ( second.at || 0 ) )

}

export const normalise = text => text.replace( /\s+/g, ` ` ).trim()

// Queue deliveries journal an event with the item's text before the agent sees it
export const is_loop_event = event => event.meta?.trigger === `repeat` || event.meta?.source === `loop`

/**
 * Who sent a prompt: the person, the queue or the loop. The runtime journals
 * a `queue` event for each delivery; a prompt whose text matches one came
 * from the queue. Loop texts are split into steps, so an unmatched prompt
 * after a loop delivery counts as that loop run (best effort). Anything short
 * of an exact text match or explicit meta is `guessed`: a muted loop turn never
 * hides it (only a pattern matching its own text does).
 * @param {Object} prompt - User entry
 * @param {Object[]} deliveries - Queue events since the last turn, unclaimed ones first
 * @returns {{ source: string, guessed: boolean, delivery?: string, meta?: Object }} `you`, `queue`, `loop`, `ask` or `thread`; guessed = no text or meta proves it; delivery = the queue event it claimed
 *   (a `thread` match also returns the prompt's meta with the sender, `from_thread`/`from_name`)
 */
const source_of = ( prompt, deliveries ) => {
    if( [ `queue`, `loop`, `ask`, `thread` ].includes( prompt.meta?.source ) ) return { source: prompt.meta.source, guessed: false }
    const said = normalise( prompt.text )
    const matched = deliveries.find( event => !event.claimed && said && ( said.startsWith( normalise( event.text ) ) || normalise( event.text ).startsWith( said ) ) )
    const match = matched || deliveries.find( event => !event.claimed && is_loop_event( event ) )
    if( !match ) return { source: `you`, guessed: false }
    match.claimed = true
    const delivery = match.id
    // Only the exact text proves it: `Check CI and explain the timeout` after a `Check CI` delivery is a person
    const guessed = !matched || normalise( match.text ) !== said
    if( is_loop_event( match ) ) return { source: `loop`, guessed, delivery }
    // Another thread's message: the delivery names the sender
    if( match.meta?.source === `thread` ) return { source: `thread`, guessed, delivery, meta: { ...prompt.meta, from_thread: match.meta.from_thread, from_name: match.meta.from_name } }
    return { source: match.meta?.source === `ask` ? `ask` : `queue`, guessed, delivery }
}


/**
 * Take delivery lines out of the events lines since the previous turn (an
 * ask may sit between them); emptied lines go too.
 * @param {Object[]} flow - Flow so far, edited in place
 * @param {Object[]} deliveries - The deliveries to drop
 */
const drop_deliveries = ( flow, deliveries ) => {

    const sent = new Set( deliveries.map( event => event.id ).filter( Boolean ) )
    if( !sent.size ) return

    for( let index = flow.length - 1; index >= 0; index-- ) {
        const node = flow[ index ]
        if( node.kind === `turn` || node.kind === `muted` ) break
        if( node.kind !== `events` ) continue
        node.events = node.events.filter( event => !sent.has( event.id ) )
        if( !node.events.length ) flow.splice( index, 1 )
    }

}

/**
 * The stream as cards: each agent turn absorbs the prompts that started it;
 * Babysit's events stay where they happened, folded into one line per run.
 * Prompts no turn has answered yet come back separately.
 * @param {Object[]} items - From timeline_items, oldest first
 * @param {Object} [options]
 * @param {Set<string>} [options.hidden_asks] - Ask ids the view shows as cards already
 * @param {Function} [options.muted] - Text → true when a reply or one of your answered messages folds away (prefs `muted`)
 * @returns {{ flow: Object[], open: Object[] }} Flow nodes (`turn`, `events`, `ask`, `artifact`, `muted`) and unanswered prompts
 */
export const turn_cards = ( items, { hidden_asks = new Set(), muted = () => false } = {} ) => {

    const flow = []
    let prompts = []
    let deliveries = []
    let runs = 0

    items.forEach( item => {

        if( item.kind === `event` ) {
            // Both arrays are this call's own: growing them in place keeps the walk linear
            if( item.meta?.type === `queue` ) deliveries.push( { ...item } )
            const last = flow[ flow.length - 1 ]
            if( last?.kind === `events` ) last.events.push( item )
            else flow.push( { kind: `events`, id: `events-${ item.id || item.at }`, at: item.at, events: [ item ] } )
            return
        }

        if( item.kind === `user` ) return prompts.push( { ...item, ...source_of( item, deliveries ) } )

        if( item.kind === `ask` ) {
            if( !hidden_asks.has( item.meta?.ask_id ) ) flow.push( item )
            return
        }

        // A published page or file: its own card where it happened
        if( item.kind === `artifact` ) return flow.push( item )

        // An agent turn: TL;DR (with or without its reply) or a reply no TL;DR covers.
        // Every loop run counts, muted or not: Run N is a fact, not a view of it
        const run = prompts.some( prompt => prompt.source === `loop` ) ? ++runs : null
        // asked_at: when the turn started, even if every prompt folds away
        const turn = { ...item, kind: `turn`, entry_kind: item.kind, prompts, run, asked_at: prompts[ 0 ]?.at ?? null }

        // Your own messages that match a pattern fold too, and so do their queue delivery lines.
        // Never a prompt the loop provably sent (the loop's, not yours) or another thread's message.
        // Unanswered messages (`open`) always show: their delivery status matters
        const said = prompts.filter( prompt => prompt.source !== `thread` && ( prompt.source !== `loop` || prompt.guessed ) && muted( prompt.text ) )
        const kept = prompts.filter( prompt => !said.includes( prompt ) )
        // Only a proven claim: a guessed one may be the loop's or another item's line
        const echoes = deliveries.filter( event => said.some( prompt => !prompt.guessed && prompt.delivery === event.id ) )

        // Muted reply: it folds into one quiet `muted` line, along with your muted messages,
        // the prompts a loop provably sent and its delivery lines. Every other prompt (you,
        // the queue, an answer, or a loop guess) is never hidden: the node carries it and it
        // renders as your message above the line. A turn without such prompts joins the line before it
        if( muted( item.reply?.text || item.text ) ) {
            drop_deliveries( flow, [ ...new Set( [ ...deliveries.filter( is_loop_event ), ...echoes ] ) ] )
            const mine = kept.filter( prompt => prompt.source !== `loop` || prompt.guessed )
            const last = flow[ flow.length - 1 ]
            if( !mine.length && last?.kind === `muted` ) {
                last.turns.push( turn )
                last.sent.push( ...said )
            } else {
                // Dated by its first message, so a day break lands above what you said
                flow.push( { kind: `muted`, id: `muted-${ item.id || item.at }`, at: prompts.find( prompt => mine.includes( prompt ) || said.includes( prompt ) )?.at || item.at, prompts: mine, turns: [ turn ], sent: said } )
            }
        } else {
            // A reply worth reading keeps its card, without your muted messages (`hushed`: kept for the card's kind)
            drop_deliveries( flow, echoes )
            flow.push( { ...turn, prompts: kept, hushed: said } )
        }

        prompts = []
        deliveries = []

    } )

    return { flow, open: prompts }

}
