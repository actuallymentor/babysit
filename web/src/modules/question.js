/**
 * Client copy of the protocol's question normalizer.
 */

const clip = ( value, max ) => typeof value === `string` ? value.slice( 0, max ) : ``

// The keys a card button may press: a digit, or a few named keys (Enter after a
// preview pick, Escape to dismiss, Tab/→ to the next question). Anything else
// falls back: an option to its digit, a present but unusable `next` to none.
const ANSWER_KEY = /^(?:[1-9]|enter|esc|tab|left|right)$/
const answer_keys = ( value, fallback ) => Array.isArray( value ) && value.length > 0 && value.length <= 4 && value.every( key => typeof key === `string` && ANSWER_KEY.test( key ) ) ? [ ...value ] : fallback

/**
 * A numbered-choice dialog the monitor read off the pane, or null. Mirror of
 * normalize_question in protocol.js (web/src cannot import web/server; the web
 * image builds src/ alone); web/test/question.test.js keeps them equal. `fingerprint` is the
 * host's hash of the full dialog; answers send it back as `expect`.
 * @param {*} raw - Published `question`
 * @returns {Object|null}
 */
export const normalize_question = raw => {
    if( !raw || typeof raw !== `object` || !Array.isArray( raw.options ) ) return null
    const options = raw.options.slice( 0, 9 ).filter( option => option && typeof option === `object` ).map( ( option, index ) => ( {
        key: String( index + 1 ),
        label: clip( option.label, 160 ),
        description: clip( option.description, 300 ),
        cursor: option.cursor === true,
        checked: typeof option.checked === `boolean` ? option.checked : null,
        free_text: option.free_text === true,
        recommended: option.recommended === true,
        // Older monitors publish no keys: every option was its digit
        keys: answer_keys( option.keys, [ String( index + 1 ) ] ),
    } ) )
    if( options.length < 2 ) return null
    return {
        text: clip( raw.text, 300 ),
        context: Array.isArray( raw.context ) ? raw.context.slice( 0, 8 ).map( line => clip( line, 200 ) ) : [],
        truncated: raw.truncated === true,
        options,
        multi: raw.multi === true,
        review: raw.review === true,
        // A focused text field takes digits as text: answer in the terminal
        editing: raw.editing === true,
        preview: raw.preview === true,
        // How a multi-select moves on (Claude →, OpenCode Tab). `[]`: the monitor
        // knows no key (Codex). null only when absent: an older monitor
        next: raw.next == null ? null : answer_keys( raw.next, [] ),
        fingerprint: typeof raw.fingerprint === `string` && /^[0-9a-f]{8}$/.test( raw.fingerprint ) ? raw.fingerprint : null,
        tabs: Array.isArray( raw.tabs ) ? raw.tabs.slice( 0, 8 ).filter( tab => tab && typeof tab === `object` ).map( tab => ( { label: clip( tab.label, 40 ), done: tab.done === true, submit: tab.submit === true } ) ) : [],
    }
}

// ── Card helpers ────────────────────────────────────────────────────

const KEY_GLYPHS = { enter: `⏎`, esc: `esc`, tab: `⇥`, left: `←`, right: `→` }

/**
 * What an option's key badge shows: its digit, or the named key it presses
 * (OpenCode's Confirm tab answers with Enter / Escape).
 * @param {{ key: string, keys: string[] }} option - Normalized option
 * @returns {string}
 */
export const key_label = option => KEY_GLYPHS[ option.keys[ 0 ] ] || option.key

/**
 * The keys that move a multi-select on, or null when there are none to press.
 * Offered for a multi-select whatever its tab count: toggles alone never
 * submit. `next: []` means the monitor knows no key (Codex): no button. Only
 * an absent `next` (older monitors) falls back to Claude's →, the only one then.
 * @param {Object} question - Normalized question
 * @returns {string[]|null}
 */
export const next_keys = question => {
    if( !question.multi ) return null
    const keys = question.next ?? [ `right` ]
    return keys.length ? keys : null
}

/**
 * The move-on button's label: more questions ahead, or only the submit step.
 * @param {Object} question - Normalized question
 * @returns {string}
 */
export const next_label = question => {
    if( question.tabs.filter( tab => !tab.submit ).length > 1 ) return `Next question`
    // A lone question without a Submit tab (Claude 2.1.346 `Ask · X`) submits straight away
    return question.tabs.length && !question.tabs.some( tab => tab.submit ) ? `Submit` : `Review and submit`
}

/**
 * An option's second line: the agent's recommendation, then its description.
 * @param {{ recommended: boolean, description: string }} option - Normalized option
 * @returns {string}
 */
export const option_hint = option => [ option.recommended && `Recommended`, option.description ].filter( Boolean ).join( ` · ` )
