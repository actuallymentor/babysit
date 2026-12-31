/**
 * Settings › Prompts: `GET /api/prompts` checked, and what a reset would do. Pure.
 */

const text = value => typeof value === `string` ? value : ``
const list = value => Array.isArray( value ) ? value : []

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
        custom: text( prompt.custom ) || null,
        locked: prompt.locked === true,
        placeholders: list( prompt.placeholders ).map( ( { name, meaning } ) => ( { name: text( name ), meaning: text( meaning ) } ) ),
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
