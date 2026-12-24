import { can } from './data.js'

/**
 * Safe to close?: how the Close icon and dialog show a monitor's verdict.
 * Read it from the summary session (the list row), never a merged detail:
 * a null verdict (busy) must not fall back to an older detail copy.
 */

const LOOKS = {
    safe: { tone: `safe`, color: `var(--success)`, label: `Safe to close` },
    unsure: { tone: `unsure`, color: `var(--warning-text)`, label: `Unsure` },
    unsafe: { tone: `unsafe`, color: `var(--danger)`, label: `Would lose work` },
}
const UNCHECKED = { tone: `unchecked`, color: `var(--muted)`, label: `Not checked yet` }

// Why there is no verdict yet: only a ready, unfrozen agent is ever checked
const waiting_for = session => {
    if( session.status === `frozen` ) return `Not checked while frozen`
    if( session.activity !== `idle` ) return `Checked once the agent is idle`
    if( !session.ready ) return `Checked once nothing is waiting on screen`
    return `Checked after two quiet minutes`
}

/**
 * The verdict's look, or null when the monitor predates the check (the icon stays as today).
 * @param {Object|null} session - Normalized summary session
 * @returns {{ tone: string, color: string, label: string, reasons: string[] }|null}
 */
export const close_look = session => {
    if( !can( session, `close_check` ) ) return null
    const check = session.close_check
    const look = LOOKS[ check?.verdict ]
    if( !look ) return { ...UNCHECKED, reasons: [ waiting_for( session ) ] }
    return { ...look, reasons: check.reasons }
}

/**
 * The Close tooltip: the verdict and its reasons on one line.
 * @param {Object|null} look - close_look result
 * @returns {string}
 */
export const close_title = look => look ? [ `Close · ${ look.label }`, ...look.reasons ].join( ` · ` ) : `Close`
