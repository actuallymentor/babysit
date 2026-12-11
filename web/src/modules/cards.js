/**
 * Pure facts about timeline cards: how long a reply is, how much weight its
 * card deserves, when the running turn started, and what is new since the
 * last visit. No React, no DOM: the timeline memoizes the results per
 * flow change, and measures length and weight only for the cards it shows.
 */


// ── Length ──────────────────────────────────────────────────────────

// Fence lines and table rules render as nothing a person reads as a line
const FENCE = /^\s*(```|~~~)/
const TABLE_RULE = /^\s*\|?\s*:?-{2,}:?\s*(\|\s*:?-{2,}:?\s*)*\|?\s*$/

/**
 * Lines a reply renders as: non-empty lines of its markdown, code-block
 * lines included, fence markers and table separator rows left out.
 * @param {string} markdown - Reply text
 * @returns {number} Line count, 0 for an empty reply
 */
export const line_count = markdown => {

    if( !markdown ) return 0

    return markdown
        .split( `\n` )
        .filter( line => line.trim() && !FENCE.test( line ) && !TABLE_RULE.test( line ) )
        .length

}

/** Chip words: `1 line`, `84 lines`. */
export const lines_label = count => `${ count } ${ count === 1 ? `line` : `lines` }`

/** Shortest reply worth a length chip: below it the card's own size says "short". */
export const CHIP_MIN_LINES = 3

/** Whether a reply of this many lines carries the length chip. */
export const shows_length = count => count >= CHIP_MIN_LINES


// ── Weight ──────────────────────────────────────────────────────────

/** Longest reply that still reads as a passing update. */
export const UPDATE_MAX_LINES = 3

// Markup that makes a reply worth opening: code, tables, headings, lists, quotes
const STRUCTURE = /^\s*(```|~~~|\||#{1,6}\s|[-*+]\s|\d+[.)]\s|>)/m

/**
 * How much a card weighs. A TL;DR means the agent closed a turn with a
 * summary: always worth a full card. Without one, a short plain reply
 * (≤ 3 rendered lines, no code, table, heading, list or quote) is a passing
 * `update` and shrinks to a slim row; anything longer or structured is a
 * `report`.
 * @param {Object} facts
 * @param {boolean} [facts.tldr] - The turn carries a TL;DR
 * @param {string} [facts.reply] - Reply markdown
 * @returns {'update'|'report'}
 */
export const card_weight = ( { tldr = false, reply = `` } = {} ) => {

    if( tldr ) return `report`
    if( line_count( reply ) > UPDATE_MAX_LINES ) return `report`
    if( STRUCTURE.test( reply ) ) return `report`

    return `update`

}


// ── Turn start ──────────────────────────────────────────────────────

// What starts a turn: a prompt reaching the agent, or a queue/loop delivery
const starts_turn = entry => entry.kind === `user` || entry.kind === `event` && entry.meta?.type === `queue`
const ends_turn = entry => entry.kind === `reply` || entry.kind === `tldr`

/**
 * When the running turn started: the earliest prompt or queue delivery
 * journaled since the last reply. `last_activity_at` moves on every bit of
 * activity, so it only stands in when nothing marks the start.
 * @param {Object[]} entries - Thread entries, oldest first
 * @returns {number|null} Epoch ms, or null when the journal has no start
 */
export const turn_start = entries => {

    let start = null

    // Walk back from the newest entry until the previous turn's reply
    for( let index = entries.length - 1; index >= 0; index-- ) {
        const entry = entries[ index ]
        if( ends_turn( entry ) ) break
        if( starts_turn( entry ) && entry.at ) start = entry.at
    }

    return start

}


// ── New since you left ──────────────────────────────────────────────

// Nodes a person reads: agent turns, its asks and what it published, not Babysit's events
const readable = node => [ `turn`, `ask`, `artifact` ].includes( node.kind )

/**
 * Where the unseen part of the stream starts.
 * @param {Object[]} flow - Flow nodes from turn_cards, oldest first
 * @param {number|null} last_read - Newest entry time seen on the last visit
 * @param {number} [horizon=Infinity] - Newest entry time when this visit began: later arrivals are live, not unseen
 * @returns {{ key: string|null, count: number, ids: string[] }} First unseen node's id, how many readable nodes are unseen, and their ids
 */
export const unseen_since = ( flow, last_read, horizon = Infinity ) => {

    // First visit on this device: nothing to compare against, mark nothing
    if( !last_read ) return { key: null, count: 0, ids: [] }

    // A turn's TL;DR can land after the visit began: its reply's time keeps the turn inside the horizon
    const within = node => Math.min( node.at || 0, node.reply?.at ?? Infinity ) <= horizon
    const unseen = flow.filter( node => readable( node ) && ( node.at || 0 ) > last_read && within( node ) )

    return { key: unseen[ 0 ]?.id || null, count: unseen.length, ids: unseen.map( node => node.id ).filter( Boolean ) }

}

/**
 * How many of the newest flow nodes to render: the page size, stretched back
 * far enough to reach the first unseen node, so its divider can mount. The
 * stretch stops at `cap`: a first unseen node further back stays behind
 * "Show older entries" and the view lands at the window's top instead.
 * @param {Object[]} flow - Flow nodes, oldest first
 * @param {string|null} key - First unseen node's id
 * @param {number} limit - Page size the reader asked for
 * @param {number} [cap=200] - Most nodes the stretch may render
 * @returns {number} Nodes to render from the end
 */
export const window_size = ( flow, key, limit, cap = 200 ) => {
    const index = key ? flow.findIndex( node => node.id === key ) : -1
    return index < 0 ? limit : Math.max( limit, Math.min( cap, flow.length - index ) )
}


// ── The plan on a card ──────────────────────────────────────────────

/**
 * How the thread's plan shows on the stream. A running turn gets the rail
 * while steps are left, and keeps it once its own work finished them; a
 * plan whose last step went done during the latest turn folds into a chip
 * on that card. An old finished plan shows nowhere, and a plan of fewer
 * than two steps stays a line of text.
 * @param {Object} input
 * @param {Object[]} input.plan - `{ text, status }` steps
 * @param {number|null} input.plan_at - When the plan last changed (epoch ms); null on older monitors
 * @param {boolean} input.live - A turn is running
 * @param {number|null} [input.since] - When the turn in question started (its first prompt); null when unknown
 * @returns {{ rail: boolean, chip: boolean, host: number }} What to draw, and the step that carries "now"
 */
export const plan_view = ( { plan, plan_at, live, since = null } ) => {

    const planned = plan.length >= 2
    const left = plan.some( step => step.status !== `done` )

    // The step "now" belongs under: the first active, else the next pending, else the last done
    const active = plan.findIndex( step => step.status === `active` )
    const pending = plan.findIndex( step => step.status === `pending` )
    const host = active >= 0 ? active : pending >= 0 ? pending : plan.length - 1

    // Changed during this turn: a turn's start comes after the previous turn's summary stamped its plan
    const fresh = plan_at !== null && ( since === null || plan_at >= since )

    return {
        rail: live && planned && ( left || fresh ),
        chip: !live && planned && !left && fresh,
        host,
    }

}
