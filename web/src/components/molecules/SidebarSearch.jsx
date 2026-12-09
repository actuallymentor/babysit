import { useEffect, useRef } from 'react'
import { Search, X } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { set_ui, use_store } from '../../modules/store.js'

const Field = styled.label`
    align-items: center;
    background: var(--surface);
    border: 1px solid var(--accent);
    border-radius: 999px;
    box-shadow: 0 0 0 5px var(--halo);
    display: flex;
    flex: 1;
    gap: 0.5rem;
    min-height: 2.25rem;
    min-width: 0;
    padding: 0 0.25rem 0 0.75rem;

    > svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    /* The pill carries the focus ring; the bare input draws none of its own */
    input { appearance: none; background: transparent; border: 0; box-shadow: none; color: var(--text); flex: 1; min-width: 0; outline: none; padding: 0.375rem 0; }
    input:focus, input:focus-visible { box-shadow: none; outline: none; }
    input::-webkit-search-cancel-button { display: none; }
    button { height: 1.75rem; min-height: 0; width: 1.75rem; }
    button svg { height: 0.875rem; width: 0.875rem; }
`

/** Whether the search field shows: opened on purpose, or holding a query. */
export const use_search_open = () => use_store( state => Boolean( state.ui.search || state.ui.query ) )

/** Open the field and focus it (the `/` shortcut and the magnifier). */
export const open_search = () => {
    set_ui( { search: true } )
    setTimeout( () => document.querySelector( `[data-search]` )?.focus(), 30 )
}

/** The magnifier that opens the search field. */
export function SearchButton() {
    return <Button $bare $icon aria-label="Search threads (/)" onClick={ open_search } title="Search threads (/)" type="button">
        <Search aria-hidden="true" strokeWidth={ 1.5 } />
    </Button>
}

/**
 * The thread filter, shown only while open. Escape clears and closes it;
 * leaving it empty closes it; a query keeps it open so a filter is never
 * active out of sight. The query filters every section (archive and history too).
 */
export function SearchField() {

    const query = use_store( state => state.ui.query || `` )
    const input = useRef( null )

    // Opened by a click elsewhere: take focus once
    useEffect( () => input.current?.focus(), [] )

    const close = () => set_ui( { search: false, query: `` } )

    return <Field>
        <Search aria-hidden="true" strokeWidth={ 1.5 } />
        <input
            aria-label="Search threads"
            data-search
            onBlur={ () => !query && set_ui( { search: false } ) }
            onChange={ event => set_ui( { query: event.target.value } ) }
            onKeyDown={ event => {
                if( event.key !== `Escape` ) return
                event.stopPropagation()
                close()
            } }
            placeholder="Search · repo: agent: label: is:"
            title="Words match name, title, repo, preview. Tokens: repo:name agent:codex label:x is:pinned|loop|needs|running|waiting|idle|archived"
            ref={ input }
            type="search"
            value={ query }
        />
        <Button $bare $icon aria-label="Close search" onClick={ close } onMouseDown={ event => event.preventDefault() } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
    </Field>

}
