/**
 * Container DNS presets. Every Docker session resolves through one of these;
 * `host` leaves Docker's default (the host's resolvers) alone.
 *
 *   cf-malware  Cloudflare, malware blocked   1.1.1.2, 1.0.0.2   (default)
 *   cf-general  Cloudflare                    1.1.1.1, 1.0.0.1
 *   host        Host network default          (no --dns)
 *   google      Google                        8.8.8.8, 8.8.4.4
 */

export const DNS_PRESETS = {
    'cf-malware': { label: `CF Malware Blocked`, servers: [ `1.1.1.2`, `1.0.0.2` ] },
    'cf-general': { label: `CF General`, servers: [ `1.1.1.1`, `1.0.0.1` ] },
    host: { label: `Host default`, servers: [] },
    google: { label: `Google DNS`, servers: [ `8.8.8.8`, `8.8.4.4` ] },
}

export const DNS_NAMES = Object.keys( DNS_PRESETS )

export const DEFAULT_DNS = `cf-malware`

/**
 * Validate a typed preset name.
 * @param {*} value - `--dns` value; undefined means "not given"
 * @returns {string|false} Preset name, or false when not given
 * @throws On an unknown preset
 */
export const normalise_dns = value => {
    if( value === undefined || value === false || value === null ) return false
    if( Array.isArray( value ) ) throw new Error( `--dns may only be provided once` )
    const name = String( value ).trim().toLowerCase()
    if( !DNS_PRESETS[ name ] ) throw new Error( `--dns must be one of ${ DNS_NAMES.join( `, ` ) }` )
    return name
}

/**
 * The preset a launch runs with: the flag, else the stored or forked
 * session's, else the default. Records from before 2.28 carry none.
 * @param {Object} flags - Parsed flags
 * @param {Object} [records] - `{ stored, fork }` session records
 * @returns {string} Preset name
 */
export const resolve_dns = ( flags = {}, { stored = null, fork = null } = {} ) =>
    flags.dns || [ stored, fork ].map( record => record?.dns ).find( name => DNS_PRESETS[ name ] ) || DEFAULT_DNS

/**
 * Docker `--dns` flags for a preset (unknown or missing → the default).
 * @param {string} [name] - Preset name
 * @returns {string[]} e.g. [ '--dns', '1.1.1.2', '--dns', '1.0.0.2' ]
 */
export const dns_flags = name => ( DNS_PRESETS[ name ] || DNS_PRESETS[ DEFAULT_DNS ] ).servers.flatMap( server => [ `--dns`, server ] )
