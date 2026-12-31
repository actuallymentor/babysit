/**
 * Settings › Prompts: `GET /api/prompts` checked, and what a reset would do. Pure.
 */

const text = value => typeof value === `string` ? value : ``
const list = value => Array.isArray( value ) ? value : []

/**
 * @param {Object|null} raw - Body of `/api/prompts`, null before the host published it
 * @returns {{ prompts: Object[], own_start: boolean, saved_defaults: Object[] }|null}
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
    saved_defaults: list( raw.saved_defaults ).filter( prompt => text( prompt?.id ) && text( prompt.name ) && text( prompt.body ) ),
} : null

/**
 * Prompts under their headings, in the host's order.
 * @param {Object[]} prompts - Normalized
 * @returns {[string, Object[]][]}
 */
export const by_group = prompts => [ ...new Set( prompts.map( ( { group } ) => group ) ) ].map( group => [ group, prompts.filter( prompt => prompt.group === group ) ] )

/**
 * What to store for an edited prompt: null when blank or the default, so a
 * better default in a later release still arrives.
 * @param {string} draft - Editor value
 * @param {string} fallback - The default
 * @returns {string|null}
 */
export const stored_prompt = ( draft, fallback ) => {
    const trimmed = draft.trim()
    return !trimmed || trimmed === fallback.trim() ? null : trimmed
}

/**
 * The prompt menu with the bundled ones as they came; everybody's own stay.
 * One the person already has under another name counts as there.
 * @param {Object[]} saved - prefs.prompts
 * @param {Object[]} defaults - `{ id, name, body }`
 * @returns {Object[]|null} The new list, or null when nothing would change
 */
export const with_saved_defaults = ( saved, defaults ) => {
    const restored = saved.map( prompt => defaults.find( ( { id } ) => id === prompt.id ) || prompt )
    const missing = defaults.filter( ( { id, body } ) => !saved.some( prompt => prompt.id === id || prompt.body.trim() === body ) )
    const next = [ ...restored, ...missing ].map( ( { id, name, body } ) => ( { id, name, body } ) )
    const now = saved.map( ( { id, name, body } ) => ( { id, name, body } ) )
    return JSON.stringify( next ) === JSON.stringify( now ) ? null : next
}
