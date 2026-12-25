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
// 0.180 draws the composer between two full-width rules
const BORDER = /^─{10,}\s*$/
// The shortcuts / context line under the composer ends its region
const FOOTER = /^\s*(?:\?\s+for shortcuts\b|⏎ send\b)|\bcontext left\s*$/

/**
 * The composer's rows: the last `›` row near the bottom plus its continuation
 * rows up to the first blank row or footer, `›` stripped and trimmed. A multiline draft can
 * start with a blank or placeholder-looking row, so every row counts. Between
 * borders (0.180) the region is exact; a cut-off top border is no composer.
 * @param {string[]} lines - Pane rows
 * @returns {string[]|null} Non-empty rows, or null without a composer
 */
const composer_rows = lines => {
    const start = lines.findLastIndex( line => PROMPT.test( line ) )
    if( start === -1 ) return null

    const bottom = lines.findIndex( ( line, index ) => index > start && BORDER.test( line ) )
    if( bottom !== -1 ) {
        const top = lines.slice( 0, start ).findLastIndex( line => BORDER.test( line ) )
        const [ first = ``, ...rest ] = lines.slice( top + 1, bottom )
        if( top === -1 || !PROMPT.test( first ) ) return null
        return [ first.replace( PROMPT, `` ), ...rest ].map( line => line.trim() ).filter( Boolean )
    }

    const rows = []
    for( const [ index, line ] of lines.slice( start ).entries() ) {
        // Continuation rows hug the prompt; a blank row (or a known footer)
        // separates the composer from status lines such as "usage refreshed"
        if( index && ( !line.trim() || FOOTER.test( line ) ) ) break
        rows.push( ( index ? line : line.replace( PROMPT, `` ) ).trim() )
    }
    return rows.filter( Boolean )
}

// Empty, or a lone placeholder: anything else anywhere in the region is a draft
const empty_composer = rows => !rows.length || rows.length === 1 && CODEX_PLACEHOLDERS.includes( rows[ 0 ] )

/**
 * Activity from Codex's composer, once the shared interrupt scan found nothing.
 * @param {{ screen: string[], footer: string }} pane - ANSI-free rows; footer is the last 8 joined
 * @returns {'idle'|'waiting'|null}
 */
const activity = ( { screen, footer } ) => {

    // A turn can end while a shell it started keeps running. The native
    // line sits right above the composer (and its border); tool output quoting it does not:
    // "1 background terminal running · /ps to view · /stop to close"
    // Read from the whole pane: borders, a draft or a wrapped footer push it past 8 rows
    const composer = screen.findLastIndex( line => PROMPT.test( line ) )
    const above = screen.slice( 0, Math.max( composer, 0 ) ).findLast( line => line.trim() && !BORDER.test( line ) )
    if( /^\s*[1-9]\d* background terminals? running · \/ps to view\b/.test( above || `` ) ) return `waiting`
    const rows = composer_rows( footer.split( `\n` ) )
    if( rows?.length && empty_composer( rows ) ) return `idle`
    if( /^\s*\?\s+for shortcuts\b/m.test( footer ) ) return `idle`
    return null

}

// An empty composer, positively identified: the last `›` region near the
// bottom holds nothing or a lone known placeholder. A draft on any row (or a
// past `› message` with no composer below it) is not ready, so queued text
// never joins it.
const composer = screen => {
    const rows = composer_rows( screen.trimEnd().split( `\n` ).slice( -8 ) )
    return rows !== null && empty_composer( rows )
}

// Any live Codex composer (empty, placeholder, or single/multiline/numbered draft)
// sits above Codex's own composer footer (`? for shortcuts`, `⏎ send`, `context left`),
// which never appears under request_user_input or trust dialogs.
const COMPOSER_FOOTER = /(?:\?\s+for shortcuts\b|⏎ send\b|\bcontext left\s*$)/
const composer_visible = screen => {
    const lines = screen.trimEnd().split( `\n` ).slice( -16 )
    const non_blank = lines.filter( line => line.trim() )
    if( !non_blank.slice( -3 ).some( line => COMPOSER_FOOTER.test( line ) ) ) return false
    return lines.some( line => PROMPT.test( line ) )
}

export const codex_screen = {

    // Approval controls also say Escape, but await the user
    approval: /^\s*Press enter to confirm or esc to (?:cancel|go back)\s*$/i,
    activity,
    composer,
    composer_visible,

}
