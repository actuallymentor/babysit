import { existsSync, readFileSync, readdirSync } from 'fs'
import { join } from 'path'

import { ASKS_DIR, THREADS_DIR, VOICE_DIR, WEB_HOST_DIR } from '../utils/paths.js'

/**
 * Files that messages still waiting for their moment need: a launch queued for next
 * month must not lose its files to the store's limits. A message names its files in
 * its text (named_files.js), so the documents those messages wait in say it all.
 */

const NAMED = /\/tmp\/babysit-attachments\/([0-9a-f]{12})\//g

const read = path => {
    try {
        return readFileSync( path, `utf8` )
    } catch {
        return ``
    }
}
const names_in = directory => existsSync( directory ) ? readdirSync( directory ) : []

// Answers stay in the store for good: only those still on their way count
const waiting_answers = path => {
    try {
        const { asks = [] } = JSON.parse( read( path ) )
        return JSON.stringify( asks.filter( ( { delivery } ) => [ `pending`, `queued` ].includes( delivery?.state ) ) )
    } catch {
        return ``
    }
}

/**
 * @param {Object} [options] - `{ threads_root, host_root, voice_root, asks_root }`
 * @returns {Set<string>} Short hashes of the files
 */
export const held_files = ( { threads_root = THREADS_DIR, host_root = WEB_HOST_DIR, voice_root = VOICE_DIR, asks_root = ASKS_DIR } = {} ) => {
    const documents = [
        ...names_in( threads_root ).map( thread_id => read( join( threads_root, thread_id, `queue.json` ) ) ),
        read( join( host_root, `launch_queue.json` ) ),
        read( join( voice_root, `index.json` ) ),
        ...names_in( asks_root ).filter( name => name.endsWith( `.json` ) ).map( name => waiting_answers( join( asks_root, name ) ) ),
    ]
    return new Set( documents.flatMap( text => [ ...text.matchAll( NAMED ) ].map( ( [ , hash ] ) => hash ) ) )
}
