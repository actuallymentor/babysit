import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const execute = promisify( execFile )

/*
 * Antigravity quota through its own CLI: `agy usage --json` (1.5.22+, no
 * inference; agy refreshes its own login). The JSON field names are not
 * documented, so rows are read by shape: any object carrying a remaining or
 * used fraction/percent/amount, named by its group/limit fields. Docs:
 * https://antigravity.google/docs/cli/commands/usage
 */

const number = value => typeof value === `number` && Number.isFinite( value ) ? value : null
const first = ( object, keys ) => keys.map( key => object[ key ] ).find( value => value !== undefined && value !== null )

const iso = ( value, seconds ) => {
    if( typeof value === `string` && Number.isFinite( Date.parse( value ) ) ) return new Date( value ).toISOString()
    if( number( value ) ) return new Date( value > 1e12 ? value : value * 1000 ).toISOString()
    if( number( seconds ) ) return new Date( Date.now() + seconds * 1000 ).toISOString()
    return null
}

const percent = ( fraction, value ) => {
    if( number( fraction ) !== null ) return Math.round( fraction * 1000 ) / 10
    if( number( value ) !== null ) return value
    return null
}

/**
 * Turn `agy usage --json` output into Babysit limit rows.
 * @param {*} data - Parsed JSON
 * @returns {Object[]} Limit rows (`name`, `kind`, `used_percent` | `remaining_percent` | `used`/`limit`, `resets_at`)
 */
export const agy_usage_rows = data => {

    const rows = []
    const visit = ( value, path ) => {
        if( Array.isArray( value ) ) return value.forEach( ( item, index ) => visit( item, [ ...path, String( index ) ] ) )
        if( !value || typeof value !== `object` ) return

        const remaining = percent( first( value, [ `remaining_fraction`, `remainingFraction` ] ), first( value, [ `remaining_percent`, `remainingPercent`, `percent_remaining` ] ) )
        const used = percent( first( value, [ `used_fraction`, `usedFraction` ] ), first( value, [ `used_percent`, `usedPercent`, `percent_used` ] ) )
        const amount = number( first( value, [ `remaining_amount`, `remainingAmount`, `remaining` ] ) )
        const limit = number( first( value, [ `limit`, `quota`, `total` ] ) )
        if( remaining === null && used === null && amount === null ) {
            Object.entries( value ).forEach( ( [ key, child ] ) => visit( child, [ ...path, key ] ) )
            return
        }

        const label = [ first( value, [ `model_group`, `modelGroup`, `group`, `bucket`, `name`, `display_name`, `displayName` ] ), first( value, [ `window`, `period`, `limit_name`, `limitName`, `type` ] ) ]
            .filter( part => typeof part === `string` && part ).join( ` / ` ) || path.filter( part => !/^\d+$/.test( part ) ).join( ` / ` ) || `quota`
        const resets_at = iso( first( value, [ `reset_time`, `resetTime`, `resets_at`, `resetsAt`, `reset_at` ] ), first( value, [ `reset_in_seconds`, `resetInSeconds` ] ) )

        if( remaining !== null || used !== null ) rows.push( {
            name: label, kind: `window`,
            ...used !== null ? { used_percent: used } : { used_percent: Math.round( ( 100 - remaining ) * 10 ) / 10, remaining_percent: remaining },
            resets_at,
        } )
        else rows.push( { name: label, unit: `requests`, used: limit !== null ? limit - amount : null, limit, remaining: amount, resets_at } )
    }
    visit( data, [] )
    return rows

}

/**
 * Query the installed agy. Missing CLI or login → unauthenticated; API-key
 * mode has no account quota.
 * @param {Object} [options] - Process seam
 * @returns {Promise<Object>} Usage entry body
 */
export const antigravity_usage = async ( { run = execute } = {} ) => {

    let stdout
    try {
        ( { stdout } = await run( `agy`, [ `usage`, `--json` ], { timeout: 30_000, maxBuffer: 1024 * 1024, env: { ...process.env, AGY_CLI_DISABLE_AUTO_UPDATE: `1` } } ) )
    } catch ( error ) {
        const text = `${ error.stdout || `` }${ error.stderr || `` }`
        if( error.code === `ENOENT` || /sign in|not logged in/i.test( text ) ) return { status: `unauthenticated`, message: `No credentials found`, limits: [] }
        if( /Gemini API key/i.test( text ) ) return { status: `unavailable`, message: `A Gemini API key has no account quota; see https://aistudio.google.com/usage`, limits: [] }
        throw new Error( `agy usage failed: ${ text.trim().split( `\n` ).at( -1 ) || error.message }` )
    }

    let data
    try {
        data = JSON.parse( stdout )
    } catch {
        throw new Error( `agy usage returned no JSON` )
    }
    const limits = agy_usage_rows( data )
    return limits.length
        ? { status: `ok`, source: `agy usage`, limits }
        : { status: `unavailable`, source: `agy usage`, message: `Antigravity returned no quota rows; run agy usage`, limits: [] }

}
