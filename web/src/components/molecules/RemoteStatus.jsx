import { useEffect, useRef, useState } from 'react'
import { RefreshCw } from 'lucide-react'
import styled, { keyframes } from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { sync_repo } from '../../modules/actions.js'
import { remote_label } from '../../modules/repos.js'

const spin = keyframes`
    to { transform: rotate(360deg); }
`

// One quiet line under the repo; only something to act on takes a colour
const Line = styled.div`
    align-items: center;
    color: var(--muted);
    display: flex;
    font-size: 0.8125rem;
    gap: 0.25rem;
    grid-column: 1 / -1;
    margin-top: 0.25rem;
    min-width: 0;

    /* The pair's own gap already does on phones */
    @media (max-width: 47.99rem) { margin-top: -0.375rem; }

    > span { min-width: 0; overflow-wrap: anywhere; }
    &[data-tone='warning'] > span { color: var(--warning-text); }

    button { color: var(--muted); flex-shrink: 0; }
    button:hover:not(:disabled) { color: var(--text); }
    button:disabled { cursor: progress; opacity: 1; }
    button svg { height: 1rem; width: 1rem; }
    button[aria-busy='true'] svg { animation: ${ spin } 900ms linear infinite; }
    @media (prefers-reduced-motion: reduce) { button[aria-busy='true'] svg { animation: none; opacity: 0.5; } }
`

/**
 * Whether the picked repo's default branch is up to date with its remote, and
 * a button that pulls it. The host only fast-forwards: anything else is
 * refused with the reason shown here. Give it a `key` per repo.
 * @param {Object} props
 * @param {Object} props.repo - Fleet repo
 */
export function RemoteStatus( { repo } ) {

    const [ { status, error, pulled, busy }, set_answer ] = useState( { status: null, error: null, busy: `check` } )
    // The last question asked: a slow check never overwrites the pull after it
    const asked_ref = useRef( 0 )

    const ask = pull => {
        const asked = ++asked_ref.current
        const answer = next => asked === asked_ref.current && set_answer( { status: null, error: null, busy: null, ...next } )
        set_answer( current => ( { ...current, busy: pull ? `pull` : `check` } ) )
        sync_repo( repo.key, pull ).then( found => answer( { status: found } ), problem => answer( { error: problem.message, pulled: pull } ) )
    }

    useEffect( () => {
        ask( false )
        return () => {
            asked_ref.current++
        }
    }, [] )

    const { text, tone } = remote_label( { status, error, pulled, busy } )

    return <Line data-remote-status data-tone={ tone }>
        <span role="status">{ text }</span>
        { /* Nothing to pull without a remote or a local copy of its branch */ }
        { status?.remote !== false && status?.ahead !== null && <Button
            $bare $icon
            aria-busy={ Boolean( busy ) }
            aria-label="Pull from the remote"
            disabled={ Boolean( busy ) }
            onClick={ () => ask( true ) }
            title="Pull from the remote; stops if that isn't clean"
            type="button"
        ><RefreshCw aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
    </Line>

}
