/**
 * Server documents this browser already has. A read lists their chunks, so the
 * answer carries only what changed (server/delta.js). Kept in memory, and on disk
 * for the next visit: a thread read before shows at once.
 */
import { chunks_of, decode, have_of } from '../../server/delta.js'
import { request } from './api.js'

const MAX_IN_MEMORY = 40
const DISK_MS = 250
const MAX_ON_DISK = 40
const SAVE_MS = 30_000
// Live state goes stale in seconds: not worth a disk write
const KEPT = /^\/api\/(?!status|sessions\/)/

/** path → `{ document, chunks }`, least recently used first */
const memory = new Map()
const unsaved = new Set()
/** path → `{ now, next }`: the read on its way, and the one after it */
const running = new Map()
// Moves on sign-out: what was still on its way for the last person is dropped
let generation = 0

// ── On disk ─────────────────────────────────────────────────────────

let opening = null
const database = () => opening ||= new Promise( ( resolve, reject ) => {
    const opened = indexedDB.open( `babysit-documents`, 1 )
    opened.onupgradeneeded = () => opened.result.createObjectStore( `documents`, { keyPath: `path` } ).createIndex( `at`, `at` )
    opened.onsuccess = () => resolve( opened.result )
    opened.onerror = () => {
        opening = null
        reject( opened.error )
    }
} )

/** One transaction; without a disk (private mode, tests) every read just finds nothing. */
const on_disk = async ( mode, work ) => {
    if( !globalThis.indexedDB ) return undefined
    try {
        const db = await database()
        return await new Promise( ( resolve, reject ) => {
            const transaction = db.transaction( `documents`, mode )
            const found = work( transaction.objectStore( `documents` ) )
            transaction.oncomplete = () => resolve( found?.result )
            transaction.onabort = () => reject( transaction.error )
        } )
    } catch {
        return undefined
    }
}

const save = async () => {
    const paths = [ ...unsaved ].filter( path => memory.has( path ) )
    unsaved.clear()
    if( !paths.length ) return
    await on_disk( `readwrite`, store => {
        paths.forEach( path => store.put( { path, at: Date.now(), document: memory.get( path ).document } ) )
        // The oldest make room
        store.count().onsuccess = ( { target: { result: count } } ) => {
            let extra = count - MAX_ON_DISK
            if( extra > 0 ) store.index( `at` ).openCursor().onsuccess = ( { target: { result: cursor } } ) => {
                if( !cursor || extra-- <= 0 ) return
                cursor.delete()
                cursor.continue()
            }
        }
    } )
}

if( typeof document !== `undefined` ) {
    // Node, in tests, would wait for it
    setInterval( save, SAVE_MS ).unref?.()
    document.addEventListener( `visibilitychange`, () => document.visibilityState === `hidden` && save() )
}

// ── In memory ───────────────────────────────────────────────────────

const hold = ( path, held, { changed = true } = {} ) => {
    memory.delete( path )
    memory.set( path, held )
    if( memory.size > MAX_IN_MEMORY ) memory.delete( memory.keys().next().value )
    if( changed && KEPT.test( path ) ) unsaved.add( path )
    return held
}

const held_for = async path => {
    if( memory.has( path ) ) return memory.get( path )
    if( !KEPT.test( path ) ) return null
    const started = generation
    // Busy storage (the offline copy being installed on a phone) can take seconds: the server is quicker then
    const saved = await Promise.race( [ on_disk( `readonly`, store => store.get( path ) ), new Promise( resolve => setTimeout( resolve, DISK_MS ) ) ] )
    if( !saved || started !== generation ) return null
    return memory.get( path ) || hold( path, { document: saved.document, chunks: chunks_of( saved.document ) }, { changed: false } )
}

/** The copy this browser has of a document, or null. May be old: read it too. */
export const held_document = async path => ( await held_for( path ) )?.document || null

/** One document that is gone from the server. */
export const forget_document = path => {
    memory.delete( path )
    unsaved.delete( path )
    return on_disk( `readwrite`, store => store.delete( path ) )
}

/** Nothing of theirs stays in this page, or reaches the disk from it. */
export const drop_documents = () => {
    generation++
    memory.clear()
    unsaved.clear()
    // Nor does the next person wait behind a read of theirs
    running.clear()
}

/** Signed out: nor on disk. */
export const forget_documents = () => {
    drop_documents()
    return on_disk( `readwrite`, store => store.clear() )
}

// ── Reading ─────────────────────────────────────────────────────────

// What every read on its way hangs on
let line = new AbortController()

/** The connection died under them: every read on its way starts over. */
export const renew_reads = () => {
    line.abort()
    line = new AbortController()
}

const fetch_once = async ( path, query_for, signal ) => {

    const started = generation
    const held = await held_for( path )
    const query = query_for( held?.document )
    const ask = headers => request( `${ path }${ query }`, { headers, stop: signal } )

    let { body, response } = await ask( held ? { 'X-Have': have_of( held.chunks ) } : {} )
    const check = response.headers.get( `X-Delta` )
    let next = check ? decode( body, check, held?.chunks || [] ) : { document: body, chunks: chunks_of( body ) }
    // It doesn't add up (two chunks with one short hash): the whole document, then
    if( !next ) {
        ( { body } = await ask( {} ) )
        next = { document: body, chunks: chunks_of( body ) }
    }
    // Asked for by somebody who signed out since: nobody gets to see it
    if( started !== generation ) throw new Error( `Signed out meanwhile` )
    hold( path, next )
    return next.document

}

// Whoever waits for a read never hears that its connection was replaced
const fetch_document = async ( path, query_for ) => {
    const started = generation
    const { signal } = line
    try {
        return await fetch_once( path, query_for, signal )
    } catch ( error ) {
        if( !signal.aborted || started !== generation ) throw error
        return fetch_document( path, query_for )
    }
}

/**
 * Read one JSON document. Never twice at once: whoever asks while a read is on its
 * way shares the one after it, so a busy document can't pile up on a slow line.
 * @param {string} path - API path
 * @param {Function} [query_for] - `held document => query string`, asked when the request goes out
 * @returns {Promise<Object>}
 */
export const read_document = ( path, query_for = () => `` ) => {

    const started = generation
    const ahead = running.get( path )
    if( ahead ) return ahead.next ||= ahead.now.catch( () => {} ).then( () => {
        if( started !== generation ) throw new Error( `Signed out meanwhile` )
        return read_document( path, query_for )
    } )

    const now = fetch_document( path, query_for ).finally( () => running.get( path )?.now === now && running.delete( path ) )
    running.set( path, { now, next: null } )
    return now

}
