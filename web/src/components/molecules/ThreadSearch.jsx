import { useMemo, useState } from 'react'
import { Bot, FileText, MessageCircleQuestion, Search, ServerCog, UserRound } from 'lucide-react'
import styled from 'styled-components'
import { Sheet } from '../atoms/Sheet.jsx'
import { SEARCH_LIMIT, index_flow, search_index } from '../../modules/search.js'
import { clock } from '../../modules/format.js'

const Field = styled.label`
    align-items: center;
    border: 1px solid var(--border);
    border-radius: 0.5rem;
    display: flex;
    gap: 0.5rem;
    padding: 0 0.75rem;

    &:focus-within { border-color: var(--accent); box-shadow: 0 0 0 3px var(--halo); }
    svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    input { background: none; border: 0; color: var(--text); flex: 1; font: inherit; min-width: 0; outline: none; padding: 0.625rem 0; }
    /* The field draws the ring: the input's own halo would double it */
    input:focus-visible { box-shadow: none; }
`

const Hits = styled.ol`
    display: grid;
    gap: 0.125rem;
    list-style: none;
    margin: 0.75rem 0 0;
    /* --visible: the viewport above the phone keyboard (Sheet measures it) */
    max-height: min(28rem, max(8rem, calc(var(--visible, 100dvh) - 14rem)));
    overflow-y: auto;
    overscroll-behavior-y: contain;
    padding: 0;

    button {
        align-items: start;
        background: none;
        border: 0;
        border-radius: 0.5rem;
        color: var(--text);
        cursor: pointer;
        display: grid;
        font: inherit;
        gap: 0.625rem;
        grid-template-columns: 1rem minmax(0, 1fr) auto;
        padding: 0.5rem 0.625rem;
        text-align: left;
        width: 100%;
    }
    button:hover, button:focus-visible { background: var(--hover); outline: none; }
    button > svg { color: var(--muted); height: 1rem; margin-top: 0.125rem; width: 1rem; }
    span { font-size: 0.875rem; line-height: 1.4; overflow-wrap: anywhere; }
    mark { background: var(--note); border-radius: 0.125rem; color: var(--note-text); padding: 0 0.0625rem; }
    time { color: var(--muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; margin-top: 0.125rem; white-space: nowrap; }
`

const Quiet = styled.p`
    color: var(--muted);
    font-size: 0.875rem;
    margin: 0.75rem 0 0;
`

const KIND_ICONS = { reply: Bot, prompt: UserRound, event: ServerCog, ask: MessageCircleQuestion, artifact: FileText }

/**
 * Search the whole thread; picking a hit closes the sheet and lands on it.
 * @param {Object} props
 * @param {Object[]} props.nodes - Flow nodes, then unanswered prompts, oldest first
 * @param {Function} props.key_of - Node → the key the timeline renders it under
 * @param {Function} props.pick - `( hit, query )`: open and scroll to that hit
 * @param {boolean} [props.truncated] - Older entries live only on the host: say what search covers
 * @param {boolean} [props.loading] - Older entries are still on their way: no hit yet says nothing
 * @param {Function} props.close - Closes the sheet
 */
export function ThreadSearch( { nodes, key_of, pick, close, truncated = false, loading = false } ) {

    const [ query, set_query ] = useState( `` )
    // Built once per stream change: a keystroke only scans
    const index = useMemo( () => index_flow( nodes, key_of ), [ nodes, key_of ] )
    const { hits, capped } = useMemo( () => search_index( index, query ), [ index, query ] )
    const typed = query.trim().length >= 2

    // Enter takes the newest hit
    const submit = event => {
        event.preventDefault()
        if( hits[ 0 ] ) pick( hits[ 0 ], query )
    }

    return <Sheet close={ close } title="Search thread" width="40rem">
        <form onSubmit={ submit } role="search">
            <Field>
                <Search aria-hidden="true" strokeWidth={ 1.5 } />
                <input aria-label="Search this thread" autoComplete="off" data-autofocus enterKeyHint="search" onChange={ event => set_query( event.target.value ) } placeholder="Replies, messages, events…" spellCheck={ false } type="text" value={ query } />
            </Field>
        </form>

        { typed && !hits.length && <Quiet role="status">{ loading ? `Searching older messages…` : truncated ? `Nothing in the loaded history matches.` : `Nothing in this thread matches.` }</Quiet> }
        { truncated && !loading && !typed && <Quiet>Searches the loaded history; older entries live on the host.</Quiet> }
        { capped && <Quiet>Newest { SEARCH_LIMIT } matches: type more to narrow.</Quiet> }

        { hits.length > 0 && <Hits aria-label="Search results">
            { hits.map( ( hit, index ) => {
                const Icon = KIND_ICONS[ hit.kind ] || Bot
                return <li key={ `${ hit.key }-${ index }` }>
                    <button onClick={ () => pick( hit, query ) } type="button">
                        <Icon aria-label={ hit.kind } strokeWidth={ 1.5 } />
                        <span>{ hit.snippet.before }<mark>{ hit.snippet.match }</mark>{ hit.snippet.after }</span>
                        <time>{ clock( hit.at ) }</time>
                    </button>
                </li>
            } ) }
        </Hits> }
    </Sheet>

}
