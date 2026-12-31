/**
 * Settings › Prompts: `GET /api/prompts` checked, what a reset would do, and the
 * prompt menu's limits. Pure.
 */

const text = value => typeof value === `string` ? value : ``
const list = value => Array.isArray( value ) ? value : []

// Host limits (protocol.js): 32 prompts, 80-char names, bodies without control
// or bidi characters. The whole list travels in one /api/host request, which
// the web server caps at 17 KiB, so the list gets 16 KiB and the envelope the rest
export const MAX_PROMPTS = 32
export const MAX_NAME = 80
const MAX_TOTAL_BYTES = 16 * 1_024
export const UNSAFE_BODY = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u
const UNSAFE_NAME = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u2028\u2029]|\p{Cs}/u
const bytes = text => new TextEncoder().encode( text ).length

/** What the host would refuse in a prompt menu, or `` when it can be saved. */
export const menu_problem = prompts => {
    if( prompts.length > MAX_PROMPTS ) return `At most ${ MAX_PROMPTS } prompts`
    if( prompts.some( prompt => !prompt.name.trim() ) ) return `Every prompt needs a name`
    if( prompts.some( prompt => !prompt.body.trim() ) ) return `Every prompt needs a body`
    if( prompts.some( prompt => UNSAFE_NAME.test( prompt.name ) || UNSAFE_BODY.test( prompt.body ) ) ) return `Remove control or text-direction characters`
    if( bytes( JSON.stringify( prompts ) ) > MAX_TOTAL_BYTES ) return `Prompts are too long in total (16 KB max)`
    return ``
}

/**
 * @param {Object|null} raw - Body of `/api/prompts`, null before the host published it
 * @returns {{ prompts: Object[], own_start: boolean, problem: string|null, saved_defaults: Object[] }|null}
 */
export const normalize_prompts = raw => raw ? {
    prompts: list( raw.prompts ).filter( prompt => text( prompt?.key ) && text( prompt.text ) ).map( prompt => ( {
        key: prompt.key,
        group: text( prompt.group ),
        label: text( prompt.label ) || prompt.key,
        hint: text( prompt.hint ),
        // What a reset goes back to: the bundled text, or the host's ~/.babysitrc.yaml
        text: prompt.text,
        from_yaml: prompt.from_yaml === true,
        // Babysit's own text, also when that file has another one
        bundled: text( prompt.bundled ) || prompt.text,
        custom: text( prompt.custom ) || null,
        locked: prompt.locked === true,
        placeholders: list( prompt.placeholders ).filter( Boolean ).map( ( { name, meaning } ) => ( { name: text( name ), meaning: text( meaning ) } ) ),
    } ) ),
    // ~/.babysitrc.yaml brings its own opening prompt: the bundled start texts are not sent
    own_start: raw.own_start === true,
    // The host can't read its stored versions: the defaults are in use and nothing can be saved
    problem: text( raw.problem ) || null,
    saved_defaults: list( raw.saved_defaults ).filter( prompt => text( prompt?.id ) && text( prompt.name ) && text( prompt.body ) ),
} : null

/**
 * Prompts under their headings, in the host's order.
 * @param {Object[]} prompts - Normalized
 * @returns {[string, Object[]][]}
 */
export const by_group = prompts => [ ...new Set( prompts.map( ( { group } ) => group ) ) ].map( group => [ group, prompts.filter( prompt => prompt.group === group ) ] )

/**
 * What to store for an edited prompt: null when it is the default, so a
 * better default in a later release still arrives.
 * @param {string} draft - Editor value
 * @param {string} fallback - The default
 * @returns {string|null}
 */
export const stored_prompt = ( draft, fallback ) => {
    const trimmed = draft.trim()
    return trimmed === fallback.trim() ? null : trimmed
}

/**
 * The prompt menu with the missing bundled ones added at the end. What is there
 * stays as it is, also a bundled one the person edited or renamed.
 * @param {Object[]} saved - prefs.prompts
 * @param {Object[]} defaults - `{ id, name, body }`
 * @returns {Object[]|null} The new list, or null when none is missing
 */
export const with_saved_defaults = ( saved, defaults ) => {
    const missing = defaults.filter( ( { id, body } ) => !saved.some( prompt => prompt.id === id || prompt.body.trim() === body ) )
    return missing.length ? [ ...saved, ...missing ].map( ( { id, name, body } ) => ( { id, name, body } ) ) : null
}
