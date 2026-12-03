/**
 * Browser keyboard → monitor key names. Pure, so the mapping is testable
 * without a DOM; the debug drawer batches the result into `keys` requests.
 *
 *   named  → `enter`, `esc`, `up`, …  (protocol KEYS)
 *   chars  → one printable character, typed literally (needs `typing`)
 */

// Keys every monitor since the first key pad accepts
export const LEGACY_KEYS = [ `esc`, `enter`, `up`, `down`, `tab`, `ctrl_c` ]

// The protocol's request cap; longer pastes go out in several requests
export const MAX_KEYS_PER_REQUEST = 32

// What the protocol refuses in a key: controls and bidi overrides (UNSAFE_INPUT_TEXT)
const UNSAFE = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u

const NAMED = {
    Enter: `enter`, Escape: `esc`, Tab: `tab`, Backspace: `backspace`, Delete: `delete`,
    ArrowUp: `up`, ArrowDown: `down`, ArrowLeft: `left`, ArrowRight: `right`,
    Home: `home`, End: `end`, PageUp: `page_up`, PageDown: `page_down`,
}

/**
 * The key to forward for one keydown, or null to let the browser have it.
 * @param {{ key: string, ctrlKey?: boolean, metaKey?: boolean, altKey?: boolean, shiftKey?: boolean }} event
 * @returns {string|null}
 */
export const key_of = ( { key, ctrlKey = false, metaKey = false, altKey = false, shiftKey = false } ) => {

    // Browser and OS shortcuts (copy, tab switching) stay with the browser
    if( metaKey || altKey ) return null
    if( ctrlKey ) return key?.toLowerCase() === `c` ? `ctrl_c` : null

    if( key === `Tab` && shiftKey ) return `shift_tab`
    if( NAMED[ key ] ) return NAMED[ key ]
    if( key === ` ` ) return `space`

    // One printable character (`Shift`, `F5`, `Dead` and friends are names)
    return [ ...key || `` ].length === 1 && !UNSAFE.test( key ) ? key : null

}

/**
 * Pasted or typed text as literal key batches. Line breaks and tabs become
 * spaces: a paste never presses Enter or Tab by itself.
 * @param {string} text
 * @returns {string[][]} Batches of at most MAX_KEYS_PER_REQUEST keys
 */
export const text_batches = text => {
    const keys = [ ...String( text ).replace( /\r\n?|[\n\t]/g, ` ` ) ]
        .filter( char => !UNSAFE.test( char ) )
    const batches = []
    for( let index = 0; index < keys.length; index += MAX_KEYS_PER_REQUEST ) batches.push( keys.slice( index, index + MAX_KEYS_PER_REQUEST ) )
    return batches
}

/**
 * Whether a monitor can take these keys: anything beyond the first pad needs `typing`.
 * @param {string[]} capabilities - Session capabilities
 * @param {string[]} keys - Key names or characters
 */
export const accepts_keys = ( capabilities = [], keys = [] ) => capabilities.includes( `keys` )
    && ( capabilities.includes( `typing` ) || keys.every( key => LEGACY_KEYS.includes( key ) ) )
