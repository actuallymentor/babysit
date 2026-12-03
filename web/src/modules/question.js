/**
 * Client copy of the protocol's question normalizer.
 */

const clip = ( value, max ) => typeof value === `string` ? value.slice( 0, max ) : ``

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
    } ) )
    if( options.length < 2 ) return null
    return {
        text: clip( raw.text, 300 ),
        context: Array.isArray( raw.context ) ? raw.context.slice( 0, 8 ).map( line => clip( line, 200 ) ) : [],
        truncated: raw.truncated === true,
        options,
        multi: raw.multi === true,
        review: raw.review === true,
        fingerprint: typeof raw.fingerprint === `string` && /^[0-9a-f]{8}$/.test( raw.fingerprint ) ? raw.fingerprint : null,
        tabs: Array.isArray( raw.tabs ) ? raw.tabs.slice( 0, 8 ).filter( tab => tab && typeof tab === `object` ).map( tab => ( { label: clip( tab.label, 40 ), done: tab.done === true, submit: tab.submit === true } ) ) : [],
    }
}
