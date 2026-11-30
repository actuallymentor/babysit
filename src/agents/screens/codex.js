/**
 * Codex screen knowledge: activity only. Codex model/effort go over its
 * app-server RPC, so it has no native terminal controller.
 */

// Text Codex itself shows in an empty composer. 0.171 ships the first two
// (verified in the binary); older builds rotated dim suggestions. The pane
// arrives ANSI-free, so dim placeholder and typed draft look alike: anything
// else after `›` is a person's draft.
export const CODEX_PLACEHOLDERS = [
    `Ask Codex to do anything`,
    `Ask a follow-up question`,
    `Explain this codebase`,
    `Summarize recent commits`,
    `Implement {feature}`,
    `Find and fix a bug in @filename`,
    `Write tests for @filename`,
    `Improve documentation in @filename`,
    `Run /review on my current changes`,
    `Use /skills to list available skills`,
]

const PROMPT = /^\s*›/

// The composer's text: the last `›` row near the bottom, or null without one
const composer_text = lines => {
    const prompt = lines.findLast( line => PROMPT.test( line ) )
    return prompt === undefined ? null : prompt.replace( PROMPT, `` ).trim()
}

const empty_composer = text => text === `` || CODEX_PLACEHOLDERS.includes( text )

/**
 * Activity from Codex's composer, once the shared interrupt scan found nothing.
 * @param {{ lines: string[], footer: string }} pane - Last 8 ANSI-free rows, and joined
 * @returns {'idle'|'waiting'|null}
 */
const activity = ( { lines, footer } ) => {

    // A turn can end while a shell it started keeps running. The native
    // line sits right above the composer; tool output quoting it does not:
    // "1 background terminal running · /ps to view · /stop to close"
    const composer = lines.findLastIndex( line => PROMPT.test( line ) )
    const above = lines.slice( 0, Math.max( composer, 0 ) ).findLast( line => line.trim() )
    if( /^\s*[1-9]\d* background terminals? running · \/ps to view\b/.test( above || `` ) ) return `waiting`
    const text = composer_text( footer.split( `\n` ) )
    if( text !== null && text !== `` && empty_composer( text ) ) return `idle`
    if( /^\s*\?\s+for shortcuts\b/m.test( footer ) ) return `idle`
    return null

}

// An empty composer, positively identified: the last `›` row near the bottom
// holds nothing or a known placeholder. A draft (or a past `› message` with
// no composer below it) is not ready, so queued text never joins it.
const composer = screen => {
    const text = composer_text( screen.trimEnd().split( `\n` ).slice( -8 ) )
    return text !== null && empty_composer( text )
}

export const codex_screen = {

    // Approval controls also say Escape, but await the user
    approval: /^\s*Press enter to confirm or esc to (?:cancel|go back)\s*$/i,
    activity,
    composer,

}
