import { randomUUID } from 'crypto'
import { createWriteStream, existsSync, mkdirSync, rmSync } from 'fs'
import { join } from 'path'
import { Transform } from 'stream'
import { pipeline } from 'stream/promises'

import { take_upload } from '../threads/attachments.js'
import { FileError } from '../threads/files.js'
import { thread_dir } from '../threads/journal.js'
import { ADMIN_ID } from '../users/store.js'
import { log } from '../utils/log.js'
import { THREADS_DIR, VOICE_DIR } from '../utils/paths.js'
import { VOICE_MARK, voice_text, with_voice_text } from '../web_bridge/protocol.js'
import { WEB_BRIDGE_DIR, web_bridge_paths } from '../web_bridge/paths.js'
import { VoiceError, create_engine } from './engine.js'
import { mutate_voice, publish_recording, read_voice, recording_path, remove_clip, with_transcript } from './store.js'

/**
 * Voice messages on the host. A recording arrives with the requests it belongs to
 * (a queue item, a wake, an answer, a launch). It is stored first, then transcribed,
 * and only then do those requests run, each once, with the transcript in their text.
 * One recording at a time: they share a GPU with the person's own work.
 */

// Ten minutes of the best quality a browser records is about 20 MB
const MAX_BYTES = 32 * 1_024 ** 2
const ORPHAN_MS = 24 * 60 * 60_000

/**
 * @param {Object} options
 * @param {Function} options.submit - async ( request ) => receipt; runs a host request once per request id
 * @param {Object} [options.engine] - See create_engine
 * @param {string} [options.root] - Host store
 * @param {string} [options.bridge_dir] - Web bridge root
 * @param {string} [options.threads_root] - Thread store
 * @param {Function} [options.now=Date.now] - Clock seam
 */
export const create_voice = ( { submit, engine = create_engine(), root = VOICE_DIR, bridge_dir = WEB_BRIDGE_DIR, threads_root = THREADS_DIR, now = Date.now } ) => {

    const store = { root, bridge_dir }
    const clip_of = id => read_voice( store ).clips[ id ] || null
    // A deleted clip stays deleted: work that finishes later changes nothing
    const update_clip = ( id, fields ) => {
        mutate_voice( index => {
            if( index.clips[ id ] ) index.clips[ id ] = { ...index.clips[ id ], ...fields }
        }, store )
    }

    // ── Speech model ────────────────────────────────────────────────

    // Installed for this host's engine: a GPU that came or went needs the other model
    const installed = () => read_voice( store ).model === engine.model
    let installing = null
    let install_error = null

    const setup = () => {
        if( !engine.supported ) throw new VoiceError( `Voice messages need a Linux host with an x86-64 processor` )
        if( installed() || installing ) return
        install_error = null
        installing = { bytes: 0 }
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
            .finally( () => installing = null )
    }

    // ── Recordings ──────────────────────────────────────────────────

    /**
     * Store a recording with the requests it belongs to. Once this returns the
     * browser may forget its copy.
     * @param {Object} request - Validated `voice` request
     * @param {string[]} thread_ids - Threads it belongs to so far (a launch adds its own)
     */
    const take = async ( { clip, sends, user = ADMIN_ID }, thread_ids = [] ) => {

        // The browser asked again after a lost answer
        if( clip_of( clip.id ) ) return
        if( !installed() && !installing ) throw new VoiceError( `Voice messages are not set up on this server` )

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
            index.clips[ clip.id ] = {
                owner: user, thread_ids, seconds: clip.seconds, state: `waiting`,
                created_at: new Date( now() ).toISOString(),
                sends: sends.map( send => ( { ...send, ...user !== ADMIN_ID && { user } } ) ),
            }
        }, store )

    }

    const process = async id => {

        const { owner, sends } = clip_of( id )
        const recording = recording_path( id, store )
        const playable = `${ recording }.m4a`
        let transcript
        try {
            transcript = await engine.transcribe( recording, playable, { id, on_playable: () => clip_of( id ) && publish_recording( playable, id, owner, store ) } )
        } catch ( error ) {
            log.warn( `Recording ${ id } not transcribed: ${ error.message }` )
            return update_clip( id, { state: `failed`, error: error instanceof VoiceError ? error.message : `Could not transcribe it` } )
        } finally {
            rmSync( playable, { force: true } )
        }
        // Deleted meanwhile: that also takes back the message
        if( !clip_of( id ) ) return remove_clip( id, store )

        const failed = []
        for( const send of sends ) {
            const request = with_voice_text( send, with_transcript( voice_text( send ), transcript.text ) )
            // Send now means as soon as it is transcribed, whatever the browser's clock says
            if( request.item?.busy === `now` ) request.item.at = new Date( now() ).toISOString()
            const { state, message } = await submit( request )
            // A new id: under the old one the refusal is the answer for good
            if( state === `failed` ) failed.push( { message, send: { ...send, request_id: randomUUID() } } )
        }
        if( failed.length ) return update_clip( id, { state: `failed`, error: failed[ 0 ].message, sends: failed.map( ( { send } ) => send ) } )
        update_clip( id, { state: `sent`, error: undefined, sends: undefined } )
        rmSync( recording, { force: true } )

    }

    let working = null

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
            if( !clip_of( id ) ) throw new VoiceError( `That recording is already deleted` )
            remove_clip( id, store )
        },

        /** A launch started with this text: its recording belongs to that thread too. */
        link( text, thread_id ) {
            const [ , id ] = text?.match( VOICE_MARK ) || []
            const clip = id && clip_of( id )
            if( clip && !clip.thread_ids.includes( thread_id ) ) update_clip( id, { thread_ids: [ ...clip.thread_ids, thread_id ] } )
        },

        /** Start on the oldest waiting recording, in the background. Cheap when there is none. */
        tick() {
            if( working || !installed() ) return
            const [ next ] = Object.entries( read_voice( store ).clips ).filter( ( [ , { state } ] ) => state === `waiting` ).sort( ( [ , one ], [ , other ] ) => one.created_at.localeCompare( other.created_at ) )
            if( !next ) return
            working = process( next[ 0 ] )
                .catch( error => {
                    log.warn( `Voice message ${ next[ 0 ] } failed: ${ error.message }` )
                    update_clip( next[ 0 ], { state: `failed`, error: `Something went wrong on the server` } )
                } )
                .finally( () => working = null )
        },

        /** The transcription that runs now (tests await it). */
        working: () => working,

        /**
         * Delete recordings whose threads are all gone.
         * @param {Function} [still_named] - ( id ) => a queued launch still holds it
         */
        sweep( still_named = () => false ) {
            const gone = Object.entries( read_voice( store ).clips ).filter( ( [ id, { state, thread_ids, created_at } ] ) => state === `sent`
                && now() - Date.parse( created_at ) > ORPHAN_MS
                && !thread_ids.some( thread_id => existsSync( thread_dir( thread_id, threads_root ) ) )
                && !still_named( id ) )
            gone.forEach( ( [ id ] ) => remove_clip( id, store ) )
        },

        /** What the web shows: the model, and every message that has not gone out yet. */
        document: () => ( {
            supported: engine.supported,
            ready: installed(),
            installing: Boolean( installing ),
            done_bytes: installing?.bytes || 0,
            bytes: engine.bytes,
            error: install_error,
            clips: Object.entries( read_voice( store ).clips )
                .filter( ( [ , { state } ] ) => state !== `sent` )
                .map( ( [ id, { owner, thread_ids, seconds, state, error, created_at, sends } ] ) => ( { id, owner, thread_ids, seconds, state, error: error || null, created_at, text: voice_text( sends[ 0 ] ), kind: sends[ 0 ].kind } ) ),
        } ),

    }

}
