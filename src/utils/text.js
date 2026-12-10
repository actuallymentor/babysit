// Text from other agents and from the filesystem reaches an agent's terminal,
// its prompt and the user's web view. Everything that is invisible or moves
// what is shown goes:
//   C0/C1 controls (tab and newline stay)     \u0000-\u0008 \u000b-\u001f \u007f-\u009f
//   bidi marks, embeddings, isolates          \u061c \u200e \u200f \u202a-\u202e \u2066-\u2069
//   zero-width space/joiners, BOM             \u200b-\u200d \ufeff
//   word joiner, invisible operators          \u2060-\u2064
//   tag characters (hidden ASCII)             \u{e0000}-\u{e007f}
// Line and paragraph separators (and CR) become plain newlines first.
// Spelled escaped: raw bidi characters in source are refused (tests/bidi_source.test.js).
const INVISIBLE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u061c\u200b-\u200f\u202a-\u202e\u2060-\u2064\u2066-\u2069\ufeff\u{e0000}-\u{e007f}]/gu
const LINE_BREAKS = /\r\n?|[\u2028\u2029]/g

/**
 * The one sanitizer for untrusted display text: strips controls, bidi and
 * zero-width characters and tag characters; keeps `\n` and `\t`.
 * @param {*} text - Any value (stringified)
 * @returns {string}
 */
export const strip_invisible = text => String( text ?? `` ).replace( LINE_BREAKS, `\n` ).replace( INVISIBLE, `` )

/**
 * strip_invisible, then every whitespace run (newlines included) as one space.
 * @param {*} text - Any value (stringified)
 * @returns {string}
 */
export const one_line = text => strip_invisible( text ).replace( /\s+/g, ` ` ).trim()

/**
 * At most `characters` code points, an ellipsis marking the cut.
 * @param {string} text - Text
 * @param {number} characters - Cap
 * @returns {string}
 */
export const clip = ( text, characters ) => [ ...text ].length > characters ? `${ [ ...text ].slice( 0, characters - 1 ).join( `` ) }…` : text
