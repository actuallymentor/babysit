import { useEffect, useReducer, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import styled, { keyframes } from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { action_op, can_act } from '../../modules/data.js'
import { refresh_detail, submit, toast } from '../../modules/store.js'
import { ago, clock } from '../../modules/format.js'

/**
 * Manual "where we're at" refresh: asks the monitor to rewrite the summary
 * now instead of at the next turn end. Spins until a new summary lands, the
 * monitor reports failure, or it times out.
 */

// Past this the button lets go; the summary still lands when the model answers
const TIMEOUT_MS = 150_000
// Results move no revision: poll the detail while waiting
const POLL_MS = 2_000
const SETTLED = [ `accepted`, `failed`, `rejected` ]
// The stamp's age re-renders on its own, also on closed threads
const TICK_MS = 30_000

/**
 * @param {Object|null} session - Merged live session
 * @param {string} stamp - Changes whenever a new summary lands (where.at + text)
 * @param {Object[]} [queued] - Detail `pending`: the server's view of unclaimed requests
 * @returns {{ available: boolean, busy: boolean, run: Function, at: number|null }}
 */
export const use_where_refresh = ( session, stamp, queued = [] ) => {

    // `{ request_id, stamp, at }` while a refresh is in flight
    const [ pending, set_pending ] = useState( null )

    // The monitor publishes only the outcome (never an ack), so any settled result is final
    const outcome = pending && ( session?.results || [] ).findLast( result => result.request_id === pending.request_id && SETTLED.includes( result.status ) )
    const landed = pending && stamp !== pending.stamp
    // No monitor picked it up in time (a dead or stuck monitor): no outcome will come
    const expired = pending && ( queued || [] ).some( entry => entry.request_id === pending.request_id && entry.status === `timed_out` )

    useEffect( () => {

        if( !pending ) return
        // Only this request's own outcome ends it: another summary landing meanwhile
        // (a turn end) says nothing about whether this refresh worked
        if( expired ) {
            toast( `The session did not pick up the refresh; restart it if this keeps happening`, { error: true } )
            set_pending( null )
            return
        }
        if( outcome ) {
            const ok = outcome.status === `accepted`
            if( !ok || !landed ) toast( outcome.message || ( ok ? `Summary refreshed` : `Could not refresh the summary` ), { error: !ok } )
            set_pending( null )
            return
        }

        const poll = setInterval( () => session?.session_id && refresh_detail( session.session_id ), POLL_MS )
        const give_up = setTimeout( () => {
            toast( `The summary is taking a while; it shows up when the model answers` )
            set_pending( null )
        }, Math.max( 0, pending.at + TIMEOUT_MS - Date.now() ) )

        return () => {
            clearInterval( poll )
            clearTimeout( give_up )
        }

    }, [ pending, outcome, landed, expired, session?.session_id ] )

    const run = () => {
        if( !session || pending ) return
        const operation = action_op( session, `summarize` )
        set_pending( { request_id: operation.body.request_id, stamp, at: Date.now() } )
        const { request_id } = operation.body
        submit( operation, { label: `Refresh summary` } ).catch( error => {
            toast( error.message, { error: true } )
            // A late failure never clears a newer refresh
            set_pending( current => current?.request_id === request_id ? null : current )
        } )
    }

    return { available: Boolean( can_act( session, `summarize` ) ), busy: Boolean( pending ), run }

}

const spin = keyframes`
    to { transform: rotate(360deg); }
`

const Face = styled( Button ).attrs( { $bare: true, $icon: true, type: `button` } )`
    color: var(--muted);

    &:hover:not(:disabled) { color: var(--text); }
    &:disabled { cursor: progress; opacity: 1; }

    svg { height: 1rem; width: 1rem; }
    &[aria-busy='true'] svg { animation: ${ spin } 900ms linear infinite; }
    @media (prefers-reduced-motion: reduce) { &[aria-busy='true'] svg { animation: none; opacity: 0.5; } }
`

/**
 * "Updated 14:32 · 6m ago": when the summary last landed, clock time plus age.
 * @param {Object} props
 * @param {number|null} props.at - Epoch ms
 * @param {string} [props.label=`Updated`] - Leading word
 * @param {boolean} [props.busy=false] - A refresh is running
 */
export function UpdatedAt( { at, label = `Updated`, busy = false } ) {
    const [ , tick ] = useReducer( count => count + 1, 0 )
    useEffect( () => {
        const timer = setInterval( tick, TICK_MS )
        return () => clearInterval( timer )
    }, [] )
    if( busy ) return <span aria-live="polite">Refreshing…</span>
    if( !at ) return null
    const age = ago( at )
    return <time dateTime={ new Date( at ).toISOString() } title={ new Date( at ).toLocaleString() }>
        { label } { clock( at ) } · { age === `now` ? `just now` : `${ age } ago` }
    </time>
}

/**
 * Icon button for a use_where_refresh result; renders nothing when unavailable.
 * @param {Object} props
 * @param {Object} props.refresh - use_where_refresh result
 * @param {number|null} [props.at] - When the summary last landed
 */
export function RefreshButton( { refresh, at = null } ) {

    if( !refresh?.available ) return null

    const age = ago( at )
    const title = refresh.busy ? `Refreshing…` : `Refresh now${ age ? ` · updated ${ age === `now` ? `just now` : `${ age } ago` }` : `` }`

    return <Face
        aria-busy={ refresh.busy }
        aria-label={ refresh.busy ? `Refreshing summary` : `Refresh summary` }
        disabled={ refresh.busy }
        onClick={ refresh.run }
        title={ title }
    ><RefreshCw aria-hidden="true" strokeWidth={ 1.5 } /></Face>

}
