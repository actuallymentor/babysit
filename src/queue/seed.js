import { existsSync } from 'fs'
import { resolve } from 'path'

import { log } from '../utils/log.js'
import { read_launch_section, validate_launch } from '../babysit/launch_config.js'
import { loop_queue_item } from '../modes/loop.js'
import { seed_queue } from '../threads/queue.js'

/**
 * The next instant a wall-clock time occurs: `09:30` today, or tomorrow
 * when it already passed. ISO strings pass through.
 * @param {string} value - `HH:MM` or an ISO time
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {string} ISO time
 */
export const next_clock_time = ( value, now = Date.now() ) => {

    const match = String( value ).match( /^(\d{1,2}):(\d{2})$/ )
    if( !match ) {
        if( Number.isNaN( Date.parse( value ) ) ) throw new Error( `Time must be HH:MM or an ISO time` )
        return new Date( value ).toISOString()
    }

    const [ hours, minutes ] = [ Number( match[ 1 ] ), Number( match[ 2 ] ) ]
    if( hours > 23 || minutes > 59 ) throw new Error( `Time must be HH:MM (00:00–23:59)` )

    const at = new Date( now )
    at.setHours( hours, minutes, 0, 0 )
    if( at.getTime() <= now ) at.setDate( at.getDate() + 1 )
    return at.toISOString()

}

/**
 * The `launch: queue:` items of the yaml a session supervises with.
 * @param {Object} session - Stored session
 * @param {string} workspace - Where babysit.yaml lives
 * @returns {Object[]} `{ text, trigger, at?, busy? }`, [] when absent or invalid
 */
export const launch_queue_items = ( session, workspace ) => {

    const path = session.config_path || resolve( workspace || `.`, `babysit.yaml` )
    if( !existsSync( path ) ) return []

    try {
        const { launch, errors } = validate_launch( read_launch_section( path ) )
        const problems = errors.filter( error => error.startsWith( `launch.queue` ) )
        if( problems.length ) {
            log.warn( `Ignoring launch.queue in ${ path }: ${ problems.join( `; ` ) }` )
            return []
        }
        return ( launch.queue || [] ).map( item => ( {
            text: item.text,
            trigger: item.trigger || `idle`,
            ...item.trigger === `at` ? { at: next_clock_time( item.at ) } : {},
            ...item.busy ? { busy: item.busy } : {},
            source: `yaml`,
        } ) )
    } catch ( error ) {
        log.warn( `Could not read launch.queue from ${ path }: ${ error.message }` )
        return []
    }

}

/**
 * Seed a thread's queue on its first launch only: --loop's repeat item and
 * `launch: queue:`. Successors inherit the store untouched.
 * @param {Object} options
 * @param {string} options.thread_id - Thread
 * @param {Object} options.session - Stored session (modifiers, config_path)
 * @param {Object} options.config - Parsed config (prompts.loop)
 * @param {Array} options.rules - Parsed rules
 * @param {string} options.workspace - Session workspace
 * @param {Object} [options.store] - `{ root }` (tests)
 * @returns {Object} Written queue
 */
export const seed_thread_queue = ( { thread_id, session, config, rules, workspace, store = {} } ) => {

    const modifiers = session.modifiers || []
    const loop = modifiers.includes( `loop` ) ? loop_queue_item( rules, workspace, {
        include_global_loop: !modifiers.includes( `ignore-host-agents-md` ),
        config_path: session.config_path || null,
        loop_text: config.prompts?.loop,
    } ) : null

    const yaml = launch_queue_items( session, workspace ).filter( item => !( loop && item.trigger === `repeat` ) )
    return seed_queue( thread_id, [ ...loop ? [ loop ] : [], ...yaml ], store )

}
