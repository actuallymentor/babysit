import { useEffect, useRef } from 'react'
import { useNavigate } from 'react-router-dom'
import { read_draft } from '../modules/drafts.js'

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
        // Closed by someone else mid-message: what is being written stays in front of you
        const closed_elsewhere = ended && was_live_ref.current && !read_draft( thread_id )

        // Replaced: Back goes to where you came from, not to the closed thread
        if( closed_here || closed_elsewhere ) navigate( `/`, { replace: true } )
    }, [ thread_id, live, leaving, ended ] )

}
