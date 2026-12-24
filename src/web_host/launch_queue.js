import { randomUUID } from 'crypto'
import { join } from 'path'

import { WEB_HOST_DIR } from '../utils/paths.js'
import { mutate_json_store, read_json_store } from './json_store.js'

/**
 * Launches waiting for their moment, oldest first (`launch_queue.json`).
 *
 *   waiting ── claim ──▶ launching ── every agent up ──▶ gone (it is a thread now)
 *      ▲                     └── some agent failed ──▶ failed ── claim again ─▶ …
 *      └──────────── edit ───────────────────────────────┘
 *
 * Every change runs under one lock and checks the state it leaves, so an entry
 * is claimed once however many hands reach for it. Entries can wait for each
 * other by id; when one becomes real threads, the same write swaps its id for
 * theirs in whoever waited.
 */

export const MAX_QUEUED_LAUNCHES = 50

export const REMOVED_MESSAGE = `The queued thread it waited for was removed; edit it or launch it now`

const empty = () => ( { rev: 0, entries: [] } )
const queue_path = root => join( root, `launch_queue.json` )

/** A change the queue refuses; the message is safe to show. */
export class LaunchQueueError extends Error {}
const refuse = message => {
    throw new LaunchQueueError( message )
}

/**
 * @param {Object} [options]
 * @param {string} [options.root=WEB_HOST_DIR] - Store root
 * @returns {Object[]} Entries, oldest first
 */
export const read_launch_queue = ( { root = WEB_HOST_DIR } = {} ) => read_json_store( queue_path( root ), empty ).entries || []

const mutate = ( root, change ) => {
    let outcome
    mutate_json_store( queue_path( root ), document => {
        document.entries ||= []
        outcome = change( document )
    }, { fallback: empty } )
    return outcome
}

// Every change to an entry counts up: an edit names the version it was made from
const touch = entry => Object.assign( entry, { rev: ( entry.rev || 0 ) + 1 } )

const find = ( document, id ) => document.entries.find( entry => entry.id === id ) || refuse( `That queued thread is gone; it may have started already` )

const waits_for = entry => entry.when.kind === `threads` ? entry.when.entry_ids || [] : []

// Would `entry` end up waiting for itself?
const is_circular = ( entry, entries ) => {
    const seen = new Set()
    const next = [ ...waits_for( entry ) ]
    while( next.length ) {
        const id = next.pop()
        if( id === entry.id ) return true
        if( seen.has( id ) ) continue
        seen.add( id )
        const other = entries.find( candidate => candidate.id === id )
        if( other ) next.push( ...waits_for( other ) )
    }
    return false
}

// `entry` left the queue: whoever waited for it now waits for the threads it became
const release_waiters = ( document, entry ) => {
    for( const waiter of document.entries.filter( other => waits_for( other ).includes( entry.id ) ) ) {
        const { when } = waiter
        const entry_ids = when.entry_ids.filter( id => id !== entry.id )
        const thread_ids = [ ...new Set( [ ...when.thread_ids || [], ...entry.launched ] ) ]
        // As the protocol has it: a list that is empty is not there
        waiter.when = { kind: when.kind, ...thread_ids.length && { thread_ids }, ...entry_ids.length && { entry_ids } }
        // Removed before it ever ran: nothing to wait for, and never a reason to start by itself.
        // One that is starting already (Launch now) waits for nobody any more
        if( !entry.launched.length && waiter.state === `waiting` ) Object.assign( waiter, { state: `failed`, error: REMOVED_MESSAGE } )
        touch( waiter )
    }
    document.entries = document.entries.filter( other => other !== entry )
}

/**
 * Queue a launch, or edit one in place (`replaces`: same id, owner and place in line).
 * @param {Object} fields - `{ owner, when, launch, agents, repo, slug }`
 * @param {Object} [options]
 * @param {string|null} [options.replaces] - Entry to edit
 * @param {number|null} [options.rev] - The version the edit was made from; a newer one refuses it
 * @param {string|null} [options.asked_by] - The request it came from: the same one again returns what it stored
 * @param {string} [options.root=WEB_HOST_DIR] - Store root
 * @param {Function} [options.now=Date.now] - Clock seam
 * @returns {Object} The stored entry
 */
export const queue_launch = ( fields, { replaces = null, rev = null, asked_by = null, root = WEB_HOST_DIR, now = Date.now } = {} ) => mutate( root, document => {

    const stored = asked_by && document.entries.find( entry => entry.asked_by === asked_by )
    if( stored ) return stored

    const was = replaces && find( document, replaces )
    if( was?.state === `launching` ) refuse( `It is starting already` )
    if( was && was.rev !== rev ) refuse( `It changed while you were editing; open it again` )
    // A launch that may still come up is matched to its agent by place: keep the places
    const agents_of = ( { agents } ) => agents.map( ( { agent } ) => agent ).join()
    if( was?.agents.some( agent => agent.unconfirmed ) && agents_of( was ) !== agents_of( fields ) ) refuse( `Its agents may still be starting; try again now, or remove it and queue a new one` )
    if( !was && document.entries.length >= MAX_QUEUED_LAUNCHES ) refuse( `The queue is full (${ MAX_QUEUED_LAUNCHES }); remove one first` )

    const at = new Date( now() ).toISOString()
    const entry = {
        id: was?.id || randomUUID(),
        created_at: was?.created_at || at,
        // Agents of it that already run (a group that came up halfway)
        launched: was?.launched || [],
        ...fields,
        asked_by,
        // One that may still come up keeps its launch id: started again, it is found, never doubled
        agents: fields.agents.map( ( agent, index ) => was?.agents[ index ]?.unconfirmed ? { ...agent, babysit_id: was.agents[ index ].babysit_id, unconfirmed: true } : agent ),
        // An admin's edit of a colleague's entry leaves it theirs
        owner: was?.owner || fields.owner,
        state: `waiting`,
        updated_at: at,
        rev: ( was?.rev || 0 ) + 1,
    }

    const known = new Set( document.entries.map( other => other.id ) )
    if( waits_for( entry ).some( id => !known.has( id ) ) ) refuse( `A queued thread you picked is gone; it may have started already` )
    if( is_circular( entry, document.entries ) ) refuse( `These queued threads would wait for each other` )

    if( was ) document.entries[ document.entries.indexOf( was ) ] = entry
    else document.entries.push( entry )
    return entry

} )

/**
 * Take an entry to launch it. The ids its agents launch under are stored
 * before anything starts, so a dispatcher that dies here resumes the same
 * launches instead of making new ones.
 * @param {string} id - Entry
 * @param {Object} options
 * @param {Function} options.identify - ( agent ) => `{ babysit_id, request_id }`
 * @param {string[]} [options.from] - States it may leave
 * @param {number} [options.rev] - Claim only this version: an edit in between wins
 * @param {string} [options.root=WEB_HOST_DIR] - Store root
 * @returns {Object} The claimed entry
 */
export const claim_launch = ( id, { identify, from = [ `waiting` ], rev = null, root = WEB_HOST_DIR } ) => mutate( root, document => {
    const entry = find( document, id )
    if( !from.includes( entry.state ) || rev !== null && entry.rev !== rev ) refuse( entry.state === `launching` ? `It is starting already` : `It changed meanwhile; look again` )
    entry.agents = entry.agents.map( agent => ( { ...agent, ...identify( agent ) } ) )
    entry.state = `launching`
    delete entry.error
    return touch( entry )
} )

/**
 * Record how a claimed entry's agents ended. The ones that run leave it; with
 * none left it is done, otherwise it stays as failed with only the rest.
 * @param {string} id - Entry
 * @param {Object[]} outcomes - Per agent, in order: `{ thread_id }` or `{ error, unconfirmed? }`
 * @param {Object} [options]
 * @param {string} [options.root=WEB_HOST_DIR] - Store root
 * @returns {Object} The entry as it ended
 */
export const settle_launch = ( id, outcomes, { root = WEB_HOST_DIR } = {} ) => mutate( root, document => {
    const entry = find( document, id )
    entry.launched.push( ...outcomes.map( outcome => outcome.thread_id ).filter( Boolean ) )
    entry.agents = entry.agents
        .map( ( { unconfirmed: _, ...agent }, index ) => ( { ...agent, ...outcomes[ index ].unconfirmed && { unconfirmed: true } } ) )
        .filter( ( _, index ) => !outcomes[ index ].thread_id )
    touch( entry )
    if( entry.agents.length ) Object.assign( entry, { state: `failed`, error: outcomes.find( outcome => outcome.error ).error } )
    else release_waiters( document, entry )
    return entry
} )

/**
 * Remove an entry that is not starting.
 * @param {string} id - Entry
 * @param {Object} [options]
 * @param {number|null} [options.rev] - Only this version of it
 * @param {string} [options.root=WEB_HOST_DIR] - Store root
 */
export const remove_launch = ( id, { rev = null, root = WEB_HOST_DIR } = {} ) => mutate( root, document => {
    const entry = find( document, id )
    if( rev !== null && entry.rev !== rev ) refuse( `It changed meanwhile; look again` )
    if( entry.state === `launching` ) refuse( `It is starting already; close the thread instead` )
    release_waiters( document, entry )
} )
