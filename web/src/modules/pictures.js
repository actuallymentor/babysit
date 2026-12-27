/**
 * Repository pictures: the host draws one per repository (src/web_host/pictures.js)
 * and lists them in `fleet.pictures` as `{ [repo_key]: { id, subject, earlier: [ { id, subject } ] } }`.
 */

/**
 * A repository's picture, or null while it has none (or the host draws none).
 * @param {Object|null} fleet - Fleet document
 * @param {string} [repo_key]
 * @returns {{ id: string, subject: string, earlier: Object[] }|null}
 */
export const picture_of = ( fleet, repo_key ) => fleet?.pictures && Object.hasOwn( fleet.pictures, repo_key ) ? fleet.pictures[ repo_key ] : null

/**
 * An <img> can't be paused, so standing still is a file of its own.
 * @param {string} id - Picture id
 * @param {boolean} moving
 * @returns {string}
 */
export const picture_url = ( id, moving ) => `/api/pictures/${ id }${ moving ? `` : `-still` }.svg`

/**
 * Whether this person can change a repository's picture: everyone who can use it.
 * Hosts before 2.82 keep no earlier ones, and draw for the admin only.
 * @param {Object|null} fleet - Fleet document
 * @param {string} [repo_key]
 * @returns {boolean}
 */
export const can_change_picture = ( fleet, repo_key ) => Boolean( repo_key && fleet?.host_features?.includes( `picture_history` ) )

/**
 * Whether an agent works in a thread right now, also when it asks you something meanwhile:
 * only then its picture moves, so what moves on the board is what is busy.
 * @param {Object|null} row - Thread row
 * @returns {boolean}
 */
export const is_working = row => Boolean( row && !row.pending && !row.snoozed && row.session?.live && row.session.activity === `running` && row.session.status !== `frozen` )
