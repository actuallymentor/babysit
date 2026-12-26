import { useEffect, useRef, useState } from 'react'
import { hold_updates } from '../modules/api.js'
import { discard_upload, find_stored, new_request_id, upload_file } from '../modules/data.js'
import { file_line, image_url, is_image_name } from '../modules/images.js'
import { select_prefs, toast, use_store } from '../modules/store.js'

// Files per message (protocol MAX_ATTACHMENTS), and stored ones offered under ▾
export const MAX_FILES = 20
const RECENT_FILES = 8
const NO_FILES = []
const IMAGE_TYPES = [ `image/png`, `image/jpeg`, `image/webp`, `image/gif` ]

// Names go into the request as typed text: no control or direction characters, 255 at most
const wire_name = name => name.replace( /[\p{Cc}\p{Cf}]/gu, `` ).trim().slice( -255 ) || `file`

// Uploaded, already on the host, or named by the message that is being edited
const is_ready = ( { id, sha256, line } ) => Boolean( id || sha256 || line )

/** What a request carries for each file. */
export const wire_files = items => items.filter( ( { line } ) => !line ).map( ( { id, sha256, name } ) => sha256 ? { sha256, name: wire_name( name ) } : { id, name: wire_name( name ) } )

/** How much the host adds to the text to name these files. */
export const files_bytes = items => new Blob( [ items.map( ( { line, name } ) => `${ line || file_line( name ) }\n` ).join( `` ) ] ).size

/**
 * The files of a message being written: picked, dropped, pasted or taken from recent
 * ones, uploaded at once, and freed again when they are not sent after all.
 * @param {Object} options
 * @param {Array} options.state - `[ items, set_items ]`; items are `{ key, name, preview, id?, sha256?, line? }`
 * @param {boolean} options.sending - A send is under way: it still needs its uploads
 * @param {number} [options.max=MAX_FILES] - Files per message
 * @param {boolean} [options.any=true] - Any file, also stored ones; false: a monitor that takes small images only
 * @returns {Object} `{ items, uploading, full, recent, any, max_mb, add, toggle, remove, sent }`
 */
export const use_attachments = ( { state: [ items, set_items ], sending, max = MAX_FILES, any = true } ) => {

    const stored = use_store( state => state.snapshot?.files ) || NO_FILES
    const file_limit = use_store( state => select_prefs( state ).files.max_mb )
    const max_mb = any ? file_limit : Math.min( file_limit, 5 )
    const max_bytes = max_mb * 1_024 ** 2

    // Cancels each running upload, by item key
    const uploads_ref = useRef( new Map() )

    const free = ( { key, id, preview } ) => {
        uploads_ref.current.get( key )?.abort()
        if( id ) discard_upload( id )
        if( preview?.startsWith( `blob:` ) ) URL.revokeObjectURL( preview )
    }

    // After a forced reload: an upload it cut off never finishes, so its tile goes, and a `blob:` preview died with the page
    const revive = item => item.preview?.startsWith( `blob:` ) ? { ...item, preview: null } : item
    useEffect( () => set_items( current => current.length ? current.filter( is_ready ).map( revive ) : current ), [] )

    // Leaving forgets the files: free their uploads too, or they block everyone's for an hour.
    // Never mid-send: that message still needs them
    const leaving_ref = useRef( null )
    leaving_ref.current = () => !sending && items.forEach( free )
    const here_ref = useRef( true )
    useEffect( () => {
        here_ref.current = true
        return () => {
            // A moment later: StrictMode unmounts and mounts again right away in dev
            here_ref.current = false
            const leave = leaving_ref.current
            setTimeout( () => !here_ref.current && leave() )
        }
    }, [] )

    const remove = item => {
        free( item )
        set_items( current => current.filter( ( { key } ) => key !== item.key ) )
    }

    const upload = async ( { file, key, preview } ) => {
        const { signal } = uploads_ref.current.get( key )
        if( signal.aborted ) return
        try {
            // Sent to any thread before: attach the host's copy, upload nothing
            const known = any ? await find_stored( file, stored ) : null
            const source = known ? { sha256: known.sha256 } : { id: await upload_file( file, signal ) }
            // Removed just as it finished
            if( signal.aborted ) return source.id && discard_upload( source.id )
            set_items( current => current.map( item => item.key === key ? { ...item, ...source } : item ) )
        } catch ( error ) {
            if( signal.aborted ) return
            if( preview ) URL.revokeObjectURL( preview )
            set_items( current => current.filter( item => item.key !== key ) )
            toast( `${ file.name }: ${ error.message }`, { error: true } )
        }
    }

    /** Files from the device, a drop or the clipboard. */
    const add = async picked => {
        // An older session takes small images only
        const wanted = [ ...picked ].filter( file => any || IMAGE_TYPES.includes( file.type ) )
        if( wanted.length < picked.length ) toast( `Restart this session to attach more than images.`, { error: true } )
        wanted.filter( file => file.size > max_bytes ).forEach( file => toast( `${ file.name }: larger than ${ max_mb } MB`, { error: true } ) )

        // Every tile takes its place before the first upload starts, so nothing can be added past the cap
        const fitting = wanted.filter( file => file.size <= max_bytes )
        const room = Math.max( 0, max - items.length )
        if( fitting.length > room ) toast( `Up to ${ max } files per message: ${ fitting.length - room } not added`, { error: true } )
        const jobs = fitting.slice( 0, room ).map( file => ( { file, key: new_request_id(), preview: IMAGE_TYPES.includes( file.type ) ? URL.createObjectURL( file ) : null } ) )
        jobs.forEach( ( { key } ) => uploads_ref.current.set( key, new AbortController() ) )
        const tiles = jobs.map( ( { file, key, preview } ) => ( { key, name: file.name, preview, id: null } ) )
        set_items( current => [ ...current, ...tiles ].slice( 0, max ) )

        // Held like any write: an update reload can't carry a half-done upload
        const release = hold_updates()
        for( const job of jobs ) {
            await upload( job )
            uploads_ref.current.delete( job.key )
        }
        release()
    }

    // Files sent to any thread before; a tick takes one along, another takes it off again
    const recent = any ? stored.filter( ( { size } ) => size <= max_bytes ).slice( 0, RECENT_FILES ).map( file => ( { ...file, item: items.find( ( { sha256 } ) => sha256 === file.sha256 ) } ) ) : NO_FILES
    const toggle = ( { item, name, sha256 } ) => item
        ? remove( item )
        : set_items( current => [ ...current, { key: new_request_id(), name, preview: is_image_name( name ) ? image_url( sha256 ) : null, sha256 } ].slice( 0, max ) )

    /**
     * These went out: their uploads are the host's now.
     * @param {Object[]} gone - The items as they were sent
     * @param {boolean} [previews=false] - The conversation still shows their previews
     */
    const sent = ( gone, previews = false ) => {
        if( !previews ) gone.forEach( ( { preview } ) => preview?.startsWith( `blob:` ) && URL.revokeObjectURL( preview ) )
        set_items( current => current.filter( item => !gone.includes( item ) ) )
    }

    return { items, uploading: !items.every( is_ready ), full: items.length >= max, recent, any, max_mb, add, toggle, remove, sent }

}

const has_files = event => event.dataTransfer?.types?.includes( `Files` )

// Beside the box the browser would open the file, and the app would be gone
const keep_page = event => has_files( event ) && event.preventDefault()

/**
 * Files dropped on a message box, or pasted into it.
 * @param {Object} options
 * @param {boolean} options.enabled - Whether the box takes files now
 * @param {Function} options.add - ( files ) => void
 * @returns {{ dragging: number, box: Object, paste: Function }} Files held over the box (0 = none), handlers for the box, and the text's onPaste
 */
export const use_drop = ( { enabled, add } ) => {

    const [ dragging, set_dragging ] = useState( 0 )
    useEffect( () => {
        window.addEventListener( `dragover`, keep_page )
        window.addEventListener( `drop`, keep_page )
        return () => {
            window.removeEventListener( `dragover`, keep_page )
            window.removeEventListener( `drop`, keep_page )
        }
    }, [] )

    const box = {
        onDragOver: event => {
            if( !enabled || !has_files( event ) ) return
            event.preventDefault()
            event.dataTransfer.dropEffect = `copy`
            // Safari counts them only once dropped
            set_dragging( event.dataTransfer.items?.length || 1 )
        },
        onDragLeave: event => !event.currentTarget.contains( event.relatedTarget ) && set_dragging( 0 ),
        onDrop: event => {
            set_dragging( 0 )
            if( !enabled || !has_files( event ) ) return
            event.preventDefault()
            // A folder comes along as a file without a size; there is nothing to send
            const files = [ ...event.dataTransfer.files ].filter( ( { size, type } ) => size || type )
            if( files.length ) add( files )
        },
    }

    const paste = event => {
        const files = [ ...event.clipboardData.files ]
        // Copied from a document, the picture of the text comes along: the text is what was meant
        if( !enabled || !files.length || event.clipboardData.getData( `text/plain` ) ) return
        event.preventDefault()
        add( files )
    }

    return { dragging, box, paste }

}
