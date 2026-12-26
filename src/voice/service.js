import { randomUUID } from 'crypto'
import { createWriteStream, existsSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { Transform } from 'stream'
import { pipeline } from 'stream/promises'

import { discard_uploads, take_upload } from '../threads/attachments.js'
import { FileError } from '../threads/files.js'
import { without_files } from '../threads/named_files.js'
import { thread_dir } from '../threads/journal.js'
import { ADMIN_ID } from '../users/store.js'
import { log } from '../utils/log.js'
import { THREADS_DIR, VOICE_DIR } from '../utils/paths.js'
import { VOICE_MARK, message_text, with_message_text } from '../web_bridge/protocol.js'
import { WEB_BRIDGE_DIR, web_bridge_paths } from '../web_bridge/paths.js'
import { VoiceError, create_engine } from './engine.js'
import { mutate_voice, publish_recording, published_path, read_voice, recording_path, remove_clip, with_transcript, without_mark } from './store.js'

/**
 * Voice messages on the host. A recording arrives with the requests it belongs to
 * (a queue item, a wake, an answer, a launch). It is stored first, then transcribed,
 * and only then do those requests run, each once, with the transcript in their text.
 * One recording at a time: they share a GPU with the person's own work.
 */

// Ten minutes of the best quality a browser records is about 20 MB
const MAX_BYTES = 32 * 1_024 ** 2
const ORPHAN_MS = 24 * 60 * 60_000
// A phone can stay offline for weeks and then offer a clip that was cancelled elsewhere
const FORGET_MS = 30 * ORPHAN_MS
// Per person, waiting or failed. Past this the browser keeps its copy
const MAX_UNSENT = 20

/**
 * @param {Object} options
 * @param {Function} options.submit - async ( request ) => { settled }; runs a host request once per request id. `settled` is its final receipt
 * @param {Object} [options.engine] - See create_engine
 * @param {string} [options.root] - Host store
 * @param {string} [options.bridge_dir] - Web bridge root
 * @param {string} [options.threads_root] - Thread store
 * @param {Function} [options.now=Date.now] - Clock seam
 */
export const create_voice = ( { submit, engine = create_engine(), root = VOICE_DIR, bridge_dir = WEB_BRIDGE_DIR, threads_root = THREADS_DIR, now = Date.now } ) => {

    const store = { root, bridge_dir, now }
    const clips = () => Object.entries( read_voice( store ).clips ).filter( ( [ , { state } ] ) => state !== `deleted` )
    const clip_of = id => clips().find( ( [ clip_id ] ) => clip_id === id )?.[ 1 ] || null
    // A deleted clip stays deleted: work that finishes later changes nothing
    const update_clip = ( id, fields ) => {
        mutate_voice( index => {
            if( index.clips[ id ] && index.clips[ id ].state !== `deleted` ) index.clips[ id ] = { ...index.clips[ id ], ...fields }
        }, store )
    }

    // ── Speech model ────────────────────────────────────────────────

    // Installed for this host's engine: a GPU that came or went needs the other model
    const installed = () => read_voice( store ).model === engine.model
    let installing = null
    let install_error = null

    const want_model = wanted => mutate_voice( index => {
        index.wanted = wanted
    }, store )

    const setup = () => {
        if( !engine.supported ) throw new VoiceError( `Voice messages need a Linux host with an x86-64 processor` )
        if( installed() || installing ) return
        install_error = null
        installing = { bytes: 0 }
        // Noted, so a restart goes on with it
        want_model( true )
        engine.setup( bytes => {
            installing = { bytes }
        } )
            .then( () => mutate_voice( index => {
                index.model = engine.model
            }, store ) )
            .catch( error => {
                log.warn( `Speech model not installed: ${ error.message }` )
                install_error = `The download failed. Try again; it goes on where it stopped`
            } )
            .finally( () => {
                installing = null
                want_model( false )
            } )
    }

    // ── Recordings ──────────────────────────────────────────────────

    /**
     * Store a recording with the requests it belongs to. Once this returns the
     * browser may forget its copy.
     * @param {Object} request - Validated `voice` request
     * @param {string[]} thread_ids - Threads it belongs to so far (a launch adds its own)
     * @param {Function} [with_files] - async ( request ) => `{ request, hand_over }`; stores its files and names them in the text (intake.js)
     */
    const take = async ( { clip, user = ADMIN_ID, ...request }, thread_ids = [], with_files = async given => ( { request: given } ) ) => {

        // The browser asked again after a lost answer (or another device cancelled it meanwhile)
        if( read_voice( store ).clips[ clip.id ] ) return discard_uploads( web_bridge_paths( bridge_dir ).uploads, [ clip.upload ] )
        if( !installed() && !installing && !read_voice( store ).wanted ) throw new VoiceError( `Voice messages are not set up on this server` )

        const unsent = clips().filter( ( [ , { owner, state } ] ) => owner === user && state !== `sent` )
        if( unsent.length >= MAX_UNSENT ) throw new VoiceError( `${ MAX_UNSENT } voice messages are still waiting or failed. Send or delete some first` )

        const { request: { sends }, hand_over } = await with_files( { ...request, user } )

        const path = recording_path( clip.id, store )
        mkdirSync( join( path, `..` ), { recursive: true, mode: 0o700 } )
        let size = 0
        const measure = new Transform( { transform( chunk, _, done ) {
            size += chunk.length
            done( size > MAX_BYTES ? new FileError( `The recording is too large` ) : null, chunk )
        } } )
        try {
            // Flushed: the browser deletes the only other copy
            await take_upload( web_bridge_paths( bridge_dir ).uploads, clip.upload, stream => pipeline( stream, measure, createWriteStream( path, { mode: 0o600, flush: true } ) ) )
        } catch ( error ) {
            rmSync( path, { force: true } )
            throw error
        }

        mutate_voice( index => {
            // Offered twice at once, and one of them is already known
            if( index.clips[ clip.id ] ) return
            index.clips[ clip.id ] = {
                owner: user, thread_ids, seconds: clip.seconds, state: `waiting`,
                created_at: new Date( now() ).toISOString(),
                sends: sends.map( send => ( { ...send, ...user !== ADMIN_ID && { user } } ) ),
            }
        }, store )
        hand_over?.()

    }

    // ── Transcribe, then send ───────────────────────────────────────

    // Its text, once: a retry or a restart sends the same words
    const transcribe = async id => {
        const { owner } = clip_of( id )
        const playable = `${ recording_path( id, store ) }.m4a`
        try {
            const { text } = await engine.transcribe( recording_path( id, store ), playable, { id, on_playable: () => clip_of( id ) && publish_recording( playable, id, owner, store ) } )
            return text
        } finally {
            rmSync( playable, { force: true, recursive: true } )
        }
    }

    // Clips this process has in hand, up to the end of a launch's start
    const in_hand = new Set()

    /** @returns {Promise<Function>} async () => void; settles the clip once its requests have an outcome */
    const process = async id => {

        const transcript = clip_of( id ).transcript ?? await transcribe( id )
        // Deleted meanwhile: that also takes back the message
        if( !clip_of( id ) ) return () => {}

        const { sends } = clip_of( id )
        // Silence alone is no message: nobody wants an agent started on it
        if( !transcript && !without_mark( without_files( message_text( sends[ 0 ] ) ) ) ) throw new VoiceError( `No speech heard` )

        // From here on it can't be cancelled any more
        update_clip( id, { state: `sending`, transcript } )
        const outcomes = []
        // One after the other: the first launch of a group makes the project the others join
        for( const send of sends ) {
            const request = with_message_text( send, with_transcript( message_text( send ), transcript ) )
            // Send now means as soon as it is transcribed, whatever the browser's clock says
            if( request.item?.busy === `now` ) request.item.at = new Date( now() ).toISOString()
            outcomes.push( await submit( request ) )
        }

        return async () => {
            const receipts = await Promise.all( outcomes.map( ( { settled } ) => settled ) )
            const failed = receipts.findIndex( ( { state } ) => state === `failed` )
            if( failed < 0 ) {
                update_clip( id, { state: `sent`, error: undefined, sends: undefined, transcript: undefined } )
                return rmSync( recording_path( id, store ), { force: true } )
            }
            // A new id: under the old one the refusal is the answer for good
            const unsent = sends.filter( ( _, index ) => receipts[ index ].state === `failed` ).map( send => ( { ...send, request_id: randomUUID() } ) )
            update_clip( id, { state: `failed`, error: receipts[ failed ].message, sends: unsent } )
        }

    }

    let working = null
    const settling = new Set()

    const fail = ( id, error ) => {
        log.warn( `Voice message ${ id } failed: ${ error.message }` )
        update_clip( id, { state: `failed`, error: error instanceof VoiceError ? error.message : `Something went wrong on the server` } )
    }

    return {

        setup,
        take,
        clip: clip_of,

        /** Transcribe a failed one again, and send what did not go out. */
        retry( id ) {
            if( clip_of( id )?.state !== `failed` ) throw new VoiceError( `That recording is not waiting for a retry` )
            update_clip( id, { state: `waiting`, error: undefined } )
        },

        remove( id ) {
            const clip = clip_of( id )
            if( !clip ) throw new VoiceError( `That recording is already deleted` )
            if( clip.state === `sending` ) throw new VoiceError( `It is being sent right now` )
            remove_clip( id, store )
        },

        /** This person's launch started with this text: its recording belongs to that thread too. */
        link( text, thread_id, user = ADMIN_ID ) {
            const [ , id ] = text?.match( VOICE_MARK ) || []
            const clip = id && clip_of( id )
            // Anyone can type a mark: never someone else's voice
            if( clip?.owner === user && !clip.thread_ids.includes( thread_id ) ) update_clip( id, { thread_ids: [ ...clip.thread_ids, thread_id ] } )
        },

        /** Start on the oldest recording that has not gone out, in the background. Cheap when there is none. */
        tick() {
            if( working ) return
            if( !installed() ) return !installing && read_voice( store ).wanted && engine.supported && setup()
            // `sending`: a restart cut it off; its receipts keep each request to once
            const [ next ] = clips()
                .filter( ( [ id, { state } ] ) => [ `waiting`, `sending` ].includes( state ) && !in_hand.has( id ) )
                .sort( ( [ , one ], [ , other ] ) => one.created_at.localeCompare( other.created_at ) )
            if( !next ) return
            const [ id ] = next
            in_hand.add( id )
            working = process( id )
                .then( settle => {
                    // A thread can take minutes to start: the next recording does not wait for it
                    const settled = Promise.resolve( settle() ).catch( error => fail( id, error ) ).finally( () => {
                        in_hand.delete( id )
                        settling.delete( settled )
                    } )
                    settling.add( settled )
                } )
                .catch( error => {
                    fail( id, error )
                    in_hand.delete( id )
                } )
                .finally( () => working = null )
        },

        /** What runs now (tests await it). */
        working: async () => {
            await working
            await Promise.all( settling )
        },

        /**
         * Delete recordings whose threads are all gone, and in time forget they existed.
         * A failed launch has no thread yet: it waits for its person.
         * @param {Function} [still_named] - ( id ) => a queued launch still holds it
         */
        sweep( still_named = () => false ) {
            const all = Object.entries( read_voice( store ).clips ).map( ( [ id, clip ] ) => ( { id, ...clip, age: now() - Date.parse( clip.created_at ) } ) )
            const orphaned = ( { id, state, thread_ids, age } ) => ( state === `sent` || state === `failed` && thread_ids.length )
                && age > ORPHAN_MS
                && !thread_ids.some( thread_id => existsSync( thread_dir( thread_id, threads_root ) ) )
                && !still_named( id )
            all.filter( orphaned ).forEach( ( { id } ) => remove_clip( id, store ) )
            all.filter( ( { state, deleted_at } ) => state === `deleted` && now() - Date.parse( deleted_at ) > FORGET_MS ).forEach( ( { id } ) => remove_clip( id, { ...store, forget: true } ) )
        },

        /** What the web shows: the model, and every message that has not gone out yet. */
        document: () => ( {
            supported: engine.supported,
            ready: installed(),
            installing: Boolean( installing ),
            done_bytes: installing?.bytes || 0,
            bytes: engine.bytes,
            error: install_error,
            clips: clips()
                .filter( ( [ , { state } ] ) => state !== `sent` )
                .map( ( [ id, { owner, thread_ids, seconds, state, error, created_at, sends, transcript } ] ) => {
                    const text = message_text( sends[ 0 ] )
                    return {
                        id, owner, thread_ids, seconds, state, error: error || null, created_at, kind: sends[ 0 ].kind,
                        text: transcript ? with_transcript( text, transcript ) : text,
                        playable: existsSync( published_path( id, owner, store ) ),
                    }
                } ),
        } ),

    }

}
