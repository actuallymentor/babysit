import { copyFileSync, existsSync, mkdirSync, renameSync, rmSync } from 'fs'
import { join } from 'path'

import { ADMIN_ID } from '../users/store.js'
import { VOICE_DIR } from '../utils/paths.js'
import { MAX_TEXT_BYTES, UNSAFE_INPUT_TEXT, VOICE_MARK } from '../web_bridge/protocol.js'
import { WEB_BRIDGE_DIR, web_bridge_paths } from '../web_bridge/paths.js'
import { mutate_json_store, read_json_store } from '../web_host/json_store.js'

/**
 * Recordings of voice messages. Host-only, except the copy the web plays:
 *
 *   voice/index.json                    { model, clips: { <id>: clip } }
 *   voice/recordings/<id>               the upload, until its message went out
 *   web-bridge/state/voice/<owner>/<id>.m4a   what the web plays, a folder per person
 *
 * clip: { owner, thread_ids, seconds, created_at, state, error?, sends?, transcript? }
 *   waiting  to be transcribed (also after a restart)
 *   sending  its text is known and its requests are running: no way back
 *   sent     its requests ran; `sends` is gone
 *   failed   kept with what is left to send, for Retry
 *   deleted  only the id is left, so a browser that was offline can't bring it back
 *
 * `thread_ids` are the threads it belongs to: it lives as long as one of them does.
 */

const empty_index = () => ( { model: null, clips: {} } )
const index_path = root => join( root, `index.json` )

export const read_voice = ( { root = VOICE_DIR } = {} ) => read_json_store( index_path( root ), empty_index )

/** Change the index under its lock. */
export const mutate_voice = ( mutate, { root = VOICE_DIR } = {} ) => {
    mkdirSync( root, { recursive: true, mode: 0o700 } )
    return mutate_json_store( index_path( root ), mutate, { fallback: empty_index } )
}

export const recording_path = ( id, { root = VOICE_DIR } = {} ) => join( root, `recordings`, id )

/** Where the web finds a recording. Its own folder per person: that is the whole access rule. */
export const published_path = ( id, owner = ADMIN_ID, { bridge_dir = WEB_BRIDGE_DIR } = {} ) => join( web_bridge_paths( bridge_dir ).voice, owner, `${ id }.m4a` )

/** Offer a finished `.m4a` to the web, in one step. */
export const publish_recording = ( file, id, owner, options ) => {
    const target = published_path( id, owner, options )
    mkdirSync( join( target, `..` ), { recursive: true, mode: 0o755 } )
    copyFileSync( file, `${ target }.tmp` )
    renameSync( `${ target }.tmp`, target )
}

/**
 * Delete a recording everywhere. The message it was sent in keeps its text.
 * Its id stays marked until `forget`: a browser that was offline may still offer it again.
 */
export const remove_clip = ( id, { root = VOICE_DIR, bridge_dir = WEB_BRIDGE_DIR, forget = false, now = Date.now } = {} ) => {
    const { owner, created_at } = read_voice( { root } ).clips[ id ] || {}
    mutate_voice( index => {
        if( forget ) delete index.clips[ id ]
        else index.clips[ id ] = { owner, thread_ids: [], state: `deleted`, created_at, deleted_at: new Date( now() ).toISOString() }
    }, { root } )
    for( const path of [ recording_path( id, { root } ), published_path( id, owner, { bridge_dir } ) ] ) rmSync( path, { force: true } )
}

/**
 * The recording a message names, for an agent that can hear. Only one that belongs
 * to this thread: any text can hold a mark.
 * @param {string} text - Message
 * @param {string} thread_id - Thread it is for
 * @param {Object} [options] - `{ root, bridge_dir }`
 * @returns {{ id: string, path: string }|null}
 */
export const recording_in = ( text, thread_id, { root = VOICE_DIR, bridge_dir = WEB_BRIDGE_DIR } = {} ) => {
    const [ , id ] = text.match( VOICE_MARK ) || []
    const clip = id && read_voice( { root } ).clips[ id ]
    if( !clip?.thread_ids.includes( thread_id ) ) return null
    const path = published_path( id, clip.owner, { bridge_dir } )
    return existsSync( path ) ? { id, path } : null
}

/** A message's words alone, for titles. */
export const without_mark = text => text.replace( VOICE_MARK, `` ).trim()

const cut_to_bytes = ( text, max_bytes ) => {
    if( Buffer.byteLength( text ) <= max_bytes ) return text
    if( max_bytes < 4 ) return ``
    // A character cut in half decodes to U+FFFD: drop it
    return `${ Buffer.from( text ).subarray( 0, max_bytes - 4 ).toString( `utf8` ).replace( /\uFFFD+$/, `` ) }…`
}

/**
 * Put a transcript behind its mark: what the agent reads.
 * @param {string} text - Message holding the mark
 * @param {string} transcript - Recognised text, empty when nobody spoke
 * @returns {string}
 */
export const with_transcript = ( text, transcript ) => text.replace( VOICE_MARK, ( found, id, length ) => {
    const spoken = transcript.replace( new RegExp( UNSAFE_INPUT_TEXT, `gu` ), ` ` ).trim()
    if( !spoken ) return `[Voice message ${ id } ${ length }, no speech heard]`
    const mark = `[Voice message ${ id } ${ length }, transcribed]\n`
    return mark + cut_to_bytes( spoken, MAX_TEXT_BYTES - Buffer.byteLength( text ) + Buffer.byteLength( found ) - Buffer.byteLength( mark ) )
} )
