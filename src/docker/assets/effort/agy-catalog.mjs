import { execFile } from 'node:child_process'
import { promisify } from 'node:util'

const exec_file = promisify( execFile )

const EFFORTS = [ `low`, `medium`, `high`, `xhigh`, `max` ]
const EFFORT_SUFFIX = new RegExp( `-(${ EFFORTS.join( `|` ) })$` )

/**
 * Parse `agy models`: `<slug>\t<Display name>` rows (1.5.26). Effort is part
 * of each slug (`gemini-3.8-flash-high` = Gemini 3.8 Flash (High)).
 * @param {string} output - Native stdout
 * @returns {{ id: string, name: string, effort?: string, family: string, family_name: string }[]}
 */
export const parse_agy_models = output => output.split( /\r?\n/ ).flatMap( line => {
    const match = line.match( /^([^\s]+)\t+(.+?)\s*$/ )
    if( !match ) return []
    const [ , id, name ] = match
    const effort = id.match( EFFORT_SUFFIX )?.[ 1 ]
    return [ {
        id, name, effort,
        family: effort ? id.slice( 0, -effort.length - 1 ) : id,
        family_name: name.replace( /\s*\([^)]*\)\s*$/, `` ),
    } ]
} )

/** Ask the installed, authenticated CLI for its catalog; no inference. */
export const agy_catalog = async ( { run = exec_file } = {} ) => {
    let output
    try {
        output = await run( `agy`, [ `models` ], { timeout: 30_000, maxBuffer: 1024 * 1024 } )
    } catch {
        // Native errors may carry account details; callers only need the next step
        throw new Error( `Cannot read Antigravity models. Check 'agy models' and its login in this session.` )
    }
    const models = parse_agy_models( output.stdout )
    if( !models.length ) throw new Error( `Antigravity returned no model catalog. Check 'agy models'.` )
    return { models }
}

/**
 * Resolve a model request to one exact catalog slug. Accepts the slug, the
 * display name, or a family (slug or name) — a family picks its medium
 * variant, else its first. Never invents an effort the catalog lacks.
 * @param {string} name - Requested model
 * @param {Object} [options] - Catalog seam
 * @returns {Promise<Object>} Catalog entry plus `efforts` of its family
 */
export const resolve_agy_model = async ( name, { catalog = agy_catalog } = {} ) => {
    const { models } = await catalog()
    const wanted = name.toLowerCase()
    const exact = models.find( model => model.id === name || model.name.toLowerCase() === wanted )
    const family = models.filter( model => model.family === name || model.family_name.toLowerCase() === wanted )
    const target = exact || family.find( model => model.effort === `medium` ) || family[ 0 ]
    if( !target ) throw new Error( `Unsupported Antigravity model '${ name }'. Run babysit model to list available models.` )
    const efforts = models.filter( model => model.family === target.family ).map( model => model.effort ).filter( Boolean )
    return { ...target, efforts }
}

/** Listing for `babysit model`: one row per family with its efforts. */
export const format_agy_catalog = models => {
    const families = new Map()
    for( const model of models ) {
        const row = families.get( model.family ) || { family: model.family, name: model.family_name, efforts: [] }
        if( model.effort ) row.efforts.push( model.effort )
        families.set( model.family, row )
    }
    return [
        `Antigravity models (switch with babysit model <family|slug>):`,
        ...[ ...families.values() ].map( row => `${ row.family } — ${ row.name }${ row.efforts.length ? `; efforts: ${ row.efforts.join( `, ` ) }` : `` }` ),
    ].join( `\n` )
}
