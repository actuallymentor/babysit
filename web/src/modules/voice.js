import { useSyncExternalStore } from 'react'
import { api } from './api.js'
import { MAX_REQUEST_BYTES, host_op, new_request_id, send_op, upload_file } from './data.js'
import { forget_voice_launch, get_state, retryable, toast, wait_for_result } from './store.js'
import { normalize_me } from './users.js'

/**
 * Voice messages in the browser: record, keep, send.
 *
 * Every second of sound is written to IndexedDB as it is recorded, and read back
 * only to play or send it. So a killed tab, a locked phone, a dead network or a full
 * reload loses at most the last second. The browser's copy goes once the host says
 * it stored the recording.
 *
 *   recording → held (in the message box) → sending → gone
 *                                         ↘ failed (Retry / Delete)
 *
 * A clip belongs to a `place`: a thread id, or NEW_THREAD for the launch sheet.
 */

export const NEW_THREAD = `new-thread`
export const MAX_SECONDS = 10 * 60
const SLICE_MS = 1_000
const RETRY_MS = 15_000
// Half a request: the other half of a message is for what was said
const MAX_SENDS_BYTES = MAX_REQUEST_BYTES / 2
const ATTEMPT_MS = 10 * 60_000
const UPLOAD_MS = 3 * 60_000
// Speech needs no more, and ten minutes stay under 3 MB
const BITS_PER_SECOND = 32_000
const TYPES = [ `audio/webm;codecs=opus`, `audio/mp4`, `audio/ogg;codecs=opus` ]

// ── Marks ───────────────────────────────────────────────────────────

// Same as VOICE_MARK in the bridge protocol
const MARK = /\[Voice message (v[0-9a-f]{16}) (\d{1,2}:\d{2})(?:, (transcribed|no speech heard))?\]\n?/

export const clock_of = seconds => `${ Math.floor( seconds / 60 ) }:${ String( Math.floor( seconds % 60 ) ).padStart( 2, `0` ) }`
const mark_of = clip => `[Voice message ${ clip.id } ${ clock_of( clip.seconds ) }]`

/** A message's text with its clip's mark: the host puts the transcript behind it. */
export const with_mark = ( text, clip ) => [ text.trim(), mark_of( clip ) ].filter( Boolean ).join( `\n\n` )

/**
 * Take a message apart: `{ typed, id, length, silent, transcript }`, or null without a recording.
 * What Babysit adds for an agent that can hear (the recording's path) is left out.
 */
export const read_spoken = text => {
    const match = text?.match( MARK )
    if( !match ) return null
    const [ whole, id, length, state ] = match
    return {
        id, length,
        silent: state === `no speech heard`,
        typed: text.slice( 0, match.index ).trim(),
        transcript: text.slice( match.index + whole.length ).replace( /\n*\[Recording of the voice message: [^\]\n]+\]\s*$/, `` ).trim(),
    }
}

/** The words of a message without the mark, for previews and one-line titles. */
export const spoken_words = text => {
    const spoken = read_spoken( text )
    return spoken ? [ spoken.typed, spoken.transcript ].filter( Boolean ).join( `\n\n` ) || `Voice message ${ spoken.length }` : text
}

// ── Local copy ──────────────────────────────────────────────────────

let opening = null
const database = () => opening ||= new Promise( ( resolve, reject ) => {
    const request = indexedDB.open( `babysit-voice`, 1 )
    request.onupgradeneeded = () => {
        request.result.createObjectStore( `clips`, { keyPath: `id` } )
        request.result.createObjectStore( `chunks`, { autoIncrement: true } ).createIndex( `clip`, `clip` )
    }
    request.onsuccess = () => resolve( request.result )
    request.onerror = () => {
        opening = null
        reject( request.error )
    }
} )

/** Run one transaction; resolves with `work`'s request result once it is committed. */
const transact = async ( mode, work ) => {
    const db = await database()
    return new Promise( ( resolve, reject ) => {
        // strict: on disk, not in a buffer the phone may never flush
        const transaction = db.transaction( [ `clips`, `chunks` ], mode, { durability: `strict` } )
        const request = work( transaction.objectStore( `clips` ), transaction.objectStore( `chunks` ) )
        transaction.oncomplete = () => resolve( request?.result )
        transaction.onabort = () => reject( transaction.error || new Error( `Could not save the recording` ) )
    } )
}

const read_blob = async clip => {
    const chunks = await transact( `readonly`, ( _, store ) => store.index( `clip` ).getAll( clip.id ) )
    return new Blob( chunks.map( chunk => chunk.bytes ), { type: clip.type } )
}

// ── State ───────────────────────────────────────────────────────────

let state = { recording: null, clips: [] }
const listeners = new Set()
const set_voice = patch => {
    state = { ...state, ...patch }
    listeners.forEach( listener => listener() )
}
const subscribe = listener => {
    listeners.add( listener )
    return () => listeners.delete( listener )
}

const person = () => get_state().me?.id || `admin`

const save_clip = async clip => {
    await transact( `readwrite`, clips => clips.put( clip ) )
    set_voice( { clips: [ ...state.clips.filter( ( { id } ) => id !== clip.id ), clip ] } )
    return clip
}

/**
 * Change a clip, but only from the state this page believes it is in: another
 * tab may have sent or deleted it meanwhile.
 * @returns {Promise<Object|null>} The changed clip; null when it was in another state
 */
const change_clip = async ( id, from, fields ) => {
    let changed = null
    await transact( `readwrite`, clips => clips.get( id ).onsuccess = ( { target: { result: stored } } ) => {
        if( stored?.state !== from ) return
        changed = { ...stored, ...fields }
        clips.put( changed )
    } )
    if( changed ) set_voice( { clips: [ ...state.clips.filter( clip => clip.id !== id ), changed ] } )
    else await show_stored()
    return changed
}

const show_stored = async () => {
    const stored = await transact( `readonly`, clips => clips.getAll() )
    set_voice( { clips: stored.filter( clip => clip.state !== `recording` ) } )
}

/** Take a clip out of the message box, or out of the thread before it is offered to the server. */
export const remove_clip = clip => {
    forget_voice_launch( clip.id )
    return delete_clip( clip.id, stored => stored.state === clip.state && !stored.attempt )
}

/** Forget a clip and its sound. */
const delete_clip = async ( id, may = () => true ) => {
    await transact( `readwrite`, ( clips, chunks ) => clips.get( id ).onsuccess = ( { target: { result: stored } } ) => {
        if( stored && !may( stored ) ) return
        clips.delete( id )
        chunks.index( `clip` ).openKeyCursor( id ).onsuccess = ( { target: { result: cursor } } ) => {
            if( !cursor ) return
            chunks.delete( cursor.primaryKey )
            cursor.continue()
        }
    } )
    await show_stored()
}

/**
 * This browser's voice state for one place.
 * @param {string} place - Thread id or NEW_THREAD
 * @returns {{ recording: Object|null, elsewhere: boolean, held: Object|null, outgoing: Object[] }}
 */
export const use_voice = place => {
    const { recording, clips } = useSyncExternalStore( subscribe, () => state )
    const here = clips.filter( clip => clip.place === place && clip.user === person() )
    return {
        recording: recording?.place === place ? recording : null,
        elsewhere: Boolean( recording ) && recording.place !== place,
        held: here.find( clip => clip.state === `held` ) || null,
        outgoing: here.filter( clip => [ `sending`, `failed` ].includes( clip.state ) ),
    }
}

/** Whether this browser can record at all: a microphone needs https. */
export const can_record = () => Boolean( globalThis.MediaRecorder && navigator.mediaDevices?.getUserMedia && globalThis.indexedDB )

// ── Recording ───────────────────────────────────────────────────────

// While a tab records it holds the clip's lock: a clip marked `recording` without one was cut off
const lock_name = id => `babysit-voice:${ id }`
const hold_lock = id => new Promise( resolve => {
    if( !navigator.locks ) return resolve( () => {} )
    navigator.locks.request( lock_name( id ), () => new Promise( release => resolve( release ) ) )
} )

const new_clip_id = () => `v${ [ ...crypto.getRandomValues( new Uint8Array( 8 ) ) ].map( byte => byte.toString( 16 ).padStart( 2, `0` ) ).join( `` ) }`

const MICROPHONE_ERRORS = {
    NotAllowedError: `Babysit may not use the microphone. Allow it in your browser's settings for this site`,
    NotFoundError: `No microphone found`,
    NotReadableError: `Another app is using the microphone`,
}

/**
 * Start recording. Call it straight from a tap: phones only ask for the microphone then.
 * @param {string} place - Thread id or NEW_THREAD
 */
export const start_recording = async place => {

    if( state.recording ) return
    // Claimed before the first await: a double tap must not record twice
    set_voice( { recording: { place, starting: true } } )
    let stream
    let release = () => {}
    let wake_lock = null
    // Microphone, screen and lock back, whatever happened
    const free = () => {
        stream?.getTracks().forEach( track => track.stop() )
        wake_lock?.release().catch( () => {} )
        release()
        set_voice( { recording: null } )
    }
    try {

        stream = await navigator.mediaDevices.getUserMedia( { audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true, autoGainControl: true } } )
        // Asked once: without it a full phone may evict what was not sent yet
        navigator.storage?.persist?.().catch( () => {} )

        const type = TYPES.find( candidate => MediaRecorder.isTypeSupported( candidate ) )
        const recorder = new MediaRecorder( stream, { ...type && { mimeType: type }, audioBitsPerSecond: BITS_PER_SECOND } )
        const clip = { id: new_clip_id(), place, user: person(), type: recorder.mimeType || type || `audio/mp4`, created_at: Date.now(), seconds: 0, state: `recording` }
        // Lock first: a tab that opens now must not take it for one that was cut off
        release = await hold_lock( clip.id )
        await transact( `readwrite`, clips => clips.put( clip ) )
        // Keeps the screen on; a locked phone records on anyway
        wake_lock = await navigator.wakeLock?.request( `screen` ).catch( () => null )

        // Left while the phone asked for the microphone
        if( state.recording.abandoned ) {
            free()
            return await delete_clip( clip.id )
        }

        const started_at = Date.now()
        let seconds = 0
        let sound = false
        // In order, one after the other: the first chunk holds the file's header
        let writes = Promise.resolve()
        let write_error = null
        recorder.ondataavailable = ( { data } ) => {
            if( !data.size ) return
            const reached = Math.min( MAX_SECONDS, ( Date.now() - started_at ) / 1_000 )
            // Bytes, not the Blob: iPhones lose blobs stored in IndexedDB
            writes = writes
                .then( async () => {
                    const bytes = await data.arrayBuffer()
                    await transact( `readwrite`, ( clips, chunks ) => {
                        clips.put( { ...clip, seconds: reached } )
                        return chunks.add( { clip: clip.id, bytes } )
                    } )
                    // Only what is on disk counts
                    seconds = reached
                    sound = true
                } )
                .catch( error => {
                    // A full disk: stop, and keep what is saved
                    write_error ||= error
                    if( recorder.state !== `inactive` ) recorder.stop()
                } )
        }

        // Ends by our Stop, but also when a call or another app takes the microphone
        const finished = new Promise( resolve => recorder.onstop = async () => {
            clearTimeout( limit )
            await writes
            const { asked } = state.recording || {}
            const kept = sound && asked !== `discard`
            const held = { ...clip, seconds: Math.max( 1, Math.round( seconds ) ), state: `held` }
            try {
                if( kept ) await save_clip( held )
                else await delete_clip( clip.id )
            } catch ( error ) {
                // No room for even this: what is saved comes back as a recovered clip on the next load
                write_error ||= error
            } finally {
                free()
            }
            if( write_error ) toast( `This device is full: the recording stopped${ kept ? `, the first ${ clock_of( seconds ) } is kept` : `` }`, { error: true } )
            else if( kept && !asked ) toast( `Recording stopped at ${ clock_of( seconds ) } and kept in the message box` )
            // Cut short by a full disk: for the person to judge, never sent as it is
            resolve( kept && !write_error ? held : null )
        } )
        const limit = setTimeout( () => recorder.stop(), MAX_SECONDS * 1_000 )
        stream.getAudioTracks()[ 0 ].onended = () => recorder.state !== `inactive` && recorder.stop()

        recorder.start( SLICE_MS )
        set_voice( { recording: { id: clip.id, place, started_at, stream, recorder, finished } } )

    } catch ( error ) {
        free()
        toast( MICROPHONE_ERRORS[ error.name ] || `Could not record: ${ error.message }`, { error: true } )
    }

}

/**
 * End the recording. Every second is on disk when this resolves.
 * @param {'keep'|'discard'} [asked=keep]
 * @returns {Promise<Object|null>} The held clip
 */
export const stop_recording = async ( asked = `keep` ) => {
    const { recording } = state
    if( !recording?.recorder ) return null
    set_voice( { recording: { ...recording, asked } } )
    if( recording.recorder.state !== `inactive` ) recording.recorder.stop()
    return recording.finished
}

/** Leaving a place: its recording stops there and waits in its message box. */
export const leave_place = place => {
    if( state.recording?.place !== place ) return
    if( state.recording.starting ) set_voice( { recording: { ...state.recording, abandoned: true } } )
    else stop_recording()
}

/** A clip's sound as an object URL; revoke it when done. */
export const clip_url = async clip => URL.createObjectURL( await read_blob( clip ) )

// ── Sending ─────────────────────────────────────────────────────────

/**
 * Send a held clip along with the requests that carry its mark. Returns once that is
 * on disk; the upload follows, and is retried until the host has it.
 * @param {Object} clip - Held clip
 * @param {Object[]} sends - Host request bodies (`host_op( … ).body`)
 * @param {Object[]} [files] - What goes along with each of them (wire_files)
 */
export const send_clip = async ( clip, sends, files = [] ) => {
    // The transcript needs room in the message, and every agent of a group gets its own copy
    if( new Blob( [ JSON.stringify( sends ) ] ).size > MAX_SENDS_BYTES ) throw new Error( `too much text to go with a voice message. Shorten it, or send it separately` )
    const [ send ] = sends
    const text = send.item?.text ?? send.launch?.message ?? send.message ?? send.text
    if( !await change_clip( clip.id, `held`, { state: `sending`, sends, text, files } ) ) throw new Error( `this recording was already sent or removed in another tab` )
    flush_clips()
}

export const retry_clip = clip => change_clip( clip.id, `failed`, { state: `sending`, error: null } ).then( flush_clips )

const upload_clip = async clip => {

    // The same request again after a lost answer: the server runs it once, and nothing is uploaded twice
    let { attempt } = clip
    // Ten minutes without a word: the answer may have come and gone, or the upload expired. The server
    // knows the clip by its id, so offering it anew never sends it twice
    if( !attempt || Date.now() - attempt.at > ATTEMPT_MS ) {
        const blob = await read_blob( clip )
        const upload = await upload_file( new File( [ blob ], clip.id, { type: clip.type } ), AbortSignal.timeout( UPLOAD_MS ) )
        attempt = { request_id: new_request_id(), upload, at: Date.now() }
        // Cancelled during the upload
        if( !await change_clip( clip.id, `sending`, { attempt } ) ) return
    }
    const { request_id, upload } = attempt
    if( !await wait_for_result( request_id, 0 ) ) await send_op( host_op( `voice`, { request_id, signed_in_as: clip.user, clip: { id: clip.id, upload, seconds: clip.seconds }, sends: clip.sends, ...clip.files?.length && { files: clip.files } } ) )

    const result = await wait_for_result( request_id )
    if( result?.state === `done` ) return delete_clip( clip.id )
    // The upload expired in a long outage, or the server was restarting: offer it anew, next round
    if( result && /expired|Interrupted by a dispatcher restart/.test( result.message ) ) return change_clip( clip.id, `sending`, { attempt: null } )
    if( result ) await fail_clip( clip, result.message )

}

const fail_clip = async ( clip, message ) => {
    forget_voice_launch( clip.id )
    const failed = await change_clip( clip.id, `sending`, { state: `failed`, error: message || `The server refused it`, attempt: null } )
    // Not when it was cancelled meanwhile
    if( failed ) toast( `Voice message not sent: ${ message }`, { error: true } )
}

let flushing = false
let flush_again = false
/** Send what waits, once somebody is signed in. */
export async function flush_clips() {
    if( !get_state().confirmed ) return
    // Sent while an earlier one is still going out: straight after it
    if( flushing ) return flush_again = true
    flushing = true
    const work = async () => {
        // Read again: another tab may have sent some while this one waited
        const stored = await transact( `readonly`, clips => clips.getAll() )
        const sending = stored.filter( ( { state: at, user } ) => at === `sending` && user === person() )
        // Signed in as somebody else in another tab: nobody's voice goes out under the wrong name
        if( sending.length && normalize_me( await api( `/api/me` ) ).id !== person() ) return
        for( const clip of sending ) {
            try {
                await upload_clip( clip )
            } catch ( error ) {
                // Offline or a server hiccup: the clip stays, the next round tries again
                if( retryable( error ) || [ 401, 409 ].includes( error.status_code ) ) break
                await fail_clip( clip, error.message )
            }
        }
        await show_stored()
    }
    try {
        // One tab at a time, or each would upload its own copy
        await ( navigator.locks ? navigator.locks.request( `babysit-voice-send`, { ifAvailable: true }, lock => lock && work() ) : work() )
    } catch { /* The next round tries again */ } finally {
        flushing = false
        if( flush_again ) {
            flush_again = false
            flush_clips()
        }
    }
}

/** Pick up what an earlier page left behind, and keep trying to send. Call once at start. */
export const start_voice = async () => {
    if( !can_record() ) return
    try {
        const stored = await transact( `readonly`, clips => clips.getAll() )
        const { held: locks = [] } = await navigator.locks?.query() || {}
        const cut_off = stored.filter( ( { id, state: at } ) => at === `recording` && !locks.some( ( { name } ) => name === lock_name( id ) ) )
        set_voice( { clips: stored.filter( clip => clip.state !== `recording` ) } )
        for( const clip of cut_off ) {
            // Nothing was recorded yet, or the seconds up to the cut
            if( clip.seconds < 1 ) await delete_clip( clip.id, ( { state: at } ) => at === `recording` )
            else await change_clip( clip.id, `recording`, { seconds: Math.round( clip.seconds ), state: `held`, recovered: true } )
        }
    } catch { /* No storage: start_recording says so when it matters */ }
    setInterval( flush_clips, RETRY_MS )
    addEventListener( `online`, flush_clips )
    document.addEventListener( `visibilitychange`, () => document.visibilityState === `visible` && flush_clips() )
}
