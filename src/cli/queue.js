import { randomUUID } from 'crypto'
import { existsSync } from 'fs'

import { list_sessions } from '../tmux/session.js'
import { list_stored_sessions, load_session } from '../sessions/store.js'
import { ASKS_DIR, THREADS_DIR } from '../utils/paths.js'
import { next_clock_time } from '../queue/seed.js'
import { thread_id_of } from '../threads/identity.js'
import { thread_dir } from '../threads/journal.js'
import { edit_queue, read_queue } from '../threads/queue.js'
import { order_active_sessions } from './list.js'
import { select_active_session } from './archive.js'

export { QUEUE_USAGE, parse_queue_args } from './queue_args.js'

/*
 * babysit queue <n|id> ["text"] [--at HH:MM] [--repeat] [--interrupt]
 * babysit queue <n|id> --list | --remove N | --clear | --pause | --resume
 * babysit queue [--list]                       every live thread's queue
 *
 * Host only. Edits the thread's queue store; the live monitor (if any)
 * delivers. Session numbers match `babysit list`.
 */

/**
 * The thread a selector names: a live list number, id or name first, then a
 * stored session id or a thread id with a store (dormant threads).
 * @param {string} selector - `babysit list` number, babysit id, name or thread id
 * @param {Object} [deps] - Listing seams
 * @returns {Promise<{ thread_id: string, label: string }>}
 */
export const resolve_queue_thread = async ( selector, {
    list_sessions_fn = list_sessions,
    list_stored_fn = list_stored_sessions,
    load = load_session,
    root = THREADS_DIR,
} = {} ) => {

    const stored = list_stored_fn()
    try {
        const session = select_active_session( selector, order_active_sessions( await list_sessions_fn(), stored ), stored )
        return { thread_id: thread_id_of( session, load ), label: session.name || session.babysit_id }
    } catch ( error ) {
        if( /^\d+$/.test( selector ) ) throw error
        const session = load( selector )
        if( session ) return { thread_id: thread_id_of( session, load ), label: session.name || session.babysit_id }
        if( existsSync( thread_dir( selector, root ) ) ) return { thread_id: selector, label: selector }
        throw error
    }

}

const describe_item = ( item, index ) => {
    const when = item.trigger === `at` ? `at ${ new Date( item.at ).toLocaleString() }${ item.busy === `interrupt` ? `, interrupts` : item.busy === `now` ? `, sending now` : `` }` : item.trigger === `repeat` ? `repeat on idle` : `on idle`
    const state = item.state === `pending` ? `` : ` — ${ item.state }`
    const text = item.text.replace( /\s+/g, ` ` )
    return `  ${ index + 1 }. [${ when }] ${ text.length > 100 ? `${ text.slice( 0, 99 ) }…` : text }${ state }`
}

/**
 * Render one queue.
 * @param {Object} queue - Queue document
 * @param {string} label - Thread label
 * @returns {string}
 */
export const format_queue = ( queue, label ) => [
    `${ label }${ queue.paused ? ` (paused)` : `` }:`,
    ...queue.items.length ? queue.items.map( describe_item ) : [ `  (empty)` ],
].join( `\n` )

/**
 * `babysit queue`.
 * @param {Object} cmd - parse_queue_args result
 * @param {Object} [deps] - `{ print, now, root, asks_root, resolve, list_live }` seams
 * @returns {Promise<number>} Exit code
 */
export const cmd_queue = async ( cmd, {
    print = console.log,
    now = Date.now,
    root = THREADS_DIR,
    asks_root = ASKS_DIR,
    resolve = selector => resolve_queue_thread( selector, { root } ),
    list_live = async () => {
        const stored = list_stored_sessions()
        return order_active_sessions( await list_sessions(), stored )
            .filter( tmux => !tmux.exited )
            .map( tmux => stored.find( session => session.tmux_session === tmux.name ) )
            .filter( Boolean )
    },
} = {} ) => {

    const store = { root }
    const { selector, text, options } = cmd

    // Global outbox: every live thread with something queued
    if( !selector ) {
        const sessions = await list_live()
        const rows = sessions.flatMap( session => {
            const queue = read_queue( thread_id_of( session ), store )
            return queue.items.length || queue.paused ? [ format_queue( queue, session.name || session.babysit_id ) ] : []
        } )
        print( rows.length ? rows.join( `\n\n` ) : `No queued messages.` )
        return 0
    }

    const { thread_id, label } = await resolve( selector )
    const apply = body => edit_queue( thread_id, body, { source: `cli`, now, root, asks_root } )

    if( options.remove !== undefined ) {
        const { items } = read_queue( thread_id, store )
        const item = /^\d+$/.test( options.remove ) ? items[ Number( options.remove ) - 1 ] : items.find( entry => entry.id === options.remove )
        if( !item ) throw new Error( `No queue item ${ options.remove } for ${ label }` )
        apply( { op: `remove`, item_id: item.id } )
        print( `Removed: ${ item.text.slice( 0, 80 ) }` )
        return 0
    }
    if( options.clear ) {
        apply( { op: `clear` } )
        print( `Cleared the queue of ${ label }` )
        return 0
    }
    if( options.pause || options.resume ) {
        apply( { op: options.pause ? `pause` : `resume` } )
        print( `Queue of ${ label } ${ options.pause ? `paused` : `resumed` }` )
        return 0
    }

    if( text ) {
        // --interrupt alone means "as soon as possible, even mid-turn"
        const timed = options.at || options.interrupt
        const item = {
            id: randomUUID(),
            text,
            trigger: options.repeat ? `repeat` : timed ? `at` : `idle`,
            ...timed ? { at: options.at ? next_clock_time( options.at, now() ) : new Date( now() ).toISOString() } : {},
            ...options.interrupt ? { busy: `interrupt` } : {},
        }
        apply( { op: `add`, item } )
        print( `Queued for ${ label }: ${ describe_item( { ...item, busy: item.busy || `wait`, state: `pending` }, read_queue( thread_id, store ).items.length - 1 ).trim() }` )
        return 0
    }

    print( format_queue( read_queue( thread_id, store ), label ) )
    return 0

}
