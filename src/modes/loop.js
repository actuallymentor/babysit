import { existsSync, readFileSync } from 'fs'
import { resolve, join } from 'path'
import { log } from '../utils/log.js'
import { AGENTS_DIR } from '../utils/paths.js'
import { DEFAULT_PROMPTS } from '../babysit/prompts.js'

// Default loop text when no LOOP.md is found lives in prompts.js
export const DEFAULT_LOOP_TEXT = DEFAULT_PROMPTS.loop

// Queue items carry at most this much LOOP.md text (protocol MAX_TEXT_BYTES)
const MAX_LOOP_BYTES = 16 * 1_024

/**
 * Where --loop's text comes from: ./LOOP.md > ~/.agents/LOOP.md > loop_text.
 * @param {string} [workspace=process.cwd()] - Where LOOP.md is looked up
 * @param {Object} [options]
 * @param {boolean} [options.include_global_loop=true] - Allow the host ~/.agents fallback
 * @param {string} [options.loop_text] - Fallback text (babysit.yaml prompts.loop)
 * @returns {{ path: string|null, text: string }} Source path (null for the fallback) and its text
 */
export const resolve_loop_source = ( workspace = process.cwd(), {
    include_global_loop = true,
    loop_text = DEFAULT_LOOP_TEXT,
} = {} ) => {

    const local_loop = resolve( workspace, `LOOP.md` )
    const global_loop = join( AGENTS_DIR, `LOOP.md` )
    const path = existsSync( local_loop ) ? local_loop : include_global_loop && existsSync( global_loop ) ? global_loop : null

    if( !path ) return { path: null, text: loop_text || DEFAULT_LOOP_TEXT }

    const text = readFileSync( path, `utf8` ).trim()
    return { path, text: Buffer.from( text ).subarray( 0, MAX_LOOP_BYTES ).toString( `utf8` ).replace( /�$/, `` ) || DEFAULT_LOOP_TEXT }

}

/**
 * The repeat queue item --loop seeds. A hand-picked --config file that
 * defines its own idle action is the user's loop: no item then.
 * @param {Array} rules - Parsed rules
 * @param {string} workspace - Where LOOP.md is looked up
 * @param {Object} [options] - resolve_loop_source options plus `config_path`
 * @returns {{ text: string, trigger: 'repeat', source: 'loop' }|null}
 */
export const loop_queue_item = ( rules, workspace, { config_path = null, ...options } = {} ) => {

    if( config_path && rules.some( rule => rule.on.type === `idle` ) ) {
        log.info( `Loop mode: keeping the idle rule from ${ config_path }` )
        return null
    }

    const { path, text } = resolve_loop_source( workspace, options )
    log.info( `Loop mode: ${ path ? `using ${ path }` : `no LOOP.md found, using "${ text.slice( 0, 60 ) }"` }` )
    return { text, trigger: `repeat`, source: `loop` }

}

/**
 * Seconds of readiness before the repeat item goes out: the yaml idle rule's
 * timeout when there is one, else config.idle_timeout_s.
 * @param {Array} rules - Parsed rules
 * @param {Object} config - Parsed config
 * @returns {number}
 */
export const loop_idle_timeout = ( rules, config = {} ) =>
    rules.find( rule => rule.on.type === `idle` )?.timeout_s || config.idle_timeout_s || 300

/**
 * Point an existing `on: idle` rule at the loop source, keeping its timeout.
 * Since 2.13 the loop itself is a repeat queue item (loop_queue_item); this
 * no longer inserts a rule, so a deleted loop item stays deleted.
 * @param {Array} rules - The parsed babysit rules array (mutated in place)
 * @param {string} [workspace=process.cwd()] - Current working directory
 * @param {Object} [options]
 * @param {boolean} [options.include_global_loop=true] - Allow the host ~/.agents fallback
 * @param {string} [options.loop_text] - Fallback text when no LOOP.md exists (babysit.yaml prompts.loop)
 * @param {string|null} [options.config_path=null] - Explicit --config file; its own idle rule wins over LOOP.md
 */
export const apply_loop = ( rules, workspace = process.cwd(), {
    include_global_loop = true,
    loop_text = DEFAULT_LOOP_TEXT,
    config_path = null,
} = {} ) => {

    const idle_index = rules.findIndex( r => r.on.type === `idle` )
    if( idle_index < 0 ) return
    if( config_path ) {
        log.info( `Loop mode: keeping the idle rule from ${ config_path }` )
        return
    }

    const { path, text } = resolve_loop_source( workspace, { include_global_loop, loop_text } )

    // A prompt is typed literally, unlike a LOOP.md path
    rules[ idle_index ] = {
        on: { type: `idle` },
        do: path || { text },
        timeout_s: rules[ idle_index ].timeout_s ?? null,
        run_on_start: rules[ idle_index ].run_on_start ?? false,
        last_fired_at: 0,
    }

}
