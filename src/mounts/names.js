/*
 * Mount names, shared by the flag parser and the store. Kept apart from
 * store.js so parsing a command never loads the Docker helpers.
 * The web protocol (src/web_bridge/protocol.js, web/server/protocol.js) keeps
 * the same MOUNT_NAME and limit; tests/mounts.test.js holds them equal.
 */

export const MOUNT_NAME = /^[a-z0-9][a-z0-9_-]{0,31}$/
export const MAX_MOUNTS = 16

/**
 * Validate a --mounts value: comma or space separated names, repeatable.
 * @param {string|string[]|undefined} value - Raw flag value
 * @returns {string[]|null} Names, [] for an explicit "none", null when absent
 */
export const normalise_mount_names = value => {

    if( value === undefined || value === false ) return null
    const names = [ value ].flat().flatMap( item => String( item ).split( /[,\s]+/ ) ).filter( Boolean )
    const invalid = names.find( name => !MOUNT_NAME.test( name ) )
    if( invalid ) throw new Error( `--mounts takes mount names (babysit mounts list); "${ invalid }" is not one` )
    const unique = [ ...new Set( names ) ]
    if( unique.length > MAX_MOUNTS ) throw new Error( `--mounts takes at most ${ MAX_MOUNTS } names` )
    return unique

}
