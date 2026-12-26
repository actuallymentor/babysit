import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { read_draft } from '../modules/drafts.js'
import { use_voice } from '../modules/voice.js'
import { kept } from './use_draft.js'

/**
 * Go to the board when the open thread closes. Your own Close or Archive goes
 * at once, before the host answers (refused, the card un-dims there and a toast
 * says why); a close from elsewhere goes once the host says it is final.
 *
 * Only for a thread that was live on this page: closed ones opened from
 * History, the archive or a link stay open to read and resume.
 * @param {string} thread_id - The open thread
 * @param {Object|null} session - Its live session
 * @param {Object|false|undefined} closed - Its history entry, once it has no session
 */
export const use_leave_closed = ( thread_id, session, closed ) => {

    const navigate = useNavigate()
    const { recording, held } = use_voice( thread_id )
    const leaving = Boolean( session?.leaving )
    const live = Boolean( session )
    const ended = Boolean( closed && closed.closed )
    // What this page has shown of it. Opened from its dimmed card, a thread is live but was
    // never open here: you get a look at it until it is gone
    const was_live_ref = useRef( false )
    const was_open_ref = useRef( false )

    useEffect( () => {
        if( live ) was_live_ref.current = true
        if( live && !leaving ) was_open_ref.current = true

        const closed_here = leaving && was_open_ref.current
        // Closed by someone else mid-message: words, files or a recording stay in front of you
        // (leaving drops the files). Read as it closes: emptying the box later doesn't move you
        const composing = read_draft( thread_id ) || kept( `attachments:${ thread_id }` )?.length || recording || held
        const closed_elsewhere = ended && was_live_ref.current && !composing

        // This page stays mounted for a moment after you moved on: never pull you off the next one
        if( window.location.pathname !== `/t/${ thread_id }` ) return

        // Replaced: Back goes to where you came from, not to the closed thread
        if( closed_here || closed_elsewhere ) navigate( `/`, { replace: true } )
    }, [ thread_id, live, leaving, ended ] )

}
