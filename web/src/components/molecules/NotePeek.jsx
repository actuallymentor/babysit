import { useEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { StickyNote } from 'lucide-react'
import styled from 'styled-components'

// How long the pointer rests on a row before its note shows
const HOVER_DELAY_MS = 300

// A floating post-it beside the row; never takes the pointer
const Peek = styled.div`
    background: var(--note);
    border-radius: 0.5rem;
    box-shadow: 0 10px 28px rgb(0 0 0 / 16%);
    color: var(--note-text);
    display: grid;
    font-size: 0.8125rem;
    gap: 0.125rem;
    line-height: 1.45;
    max-width: 18rem;
    padding: 0.5rem 0.75rem;
    pointer-events: none;
    position: fixed;
    z-index: 40;

    > strong { font-weight: 700; overflow-wrap: anywhere; }
    > small { font-size: 0.75rem; opacity: 0.8; }
    > b { align-items: center; display: flex; font-size: 0.6875rem; gap: 0.375rem; letter-spacing: 0.04em; margin-top: 0.25rem; text-transform: uppercase; }
    > b svg { flex-shrink: 0; height: 0.75rem; width: 0.75rem; }
    > p { display: -webkit-box; margin: 0; overflow: hidden; overflow-wrap: anywhere; white-space: pre-wrap; -webkit-box-orient: vertical; -webkit-line-clamp: 12; }

    @media (prefers-reduced-motion: no-preference) {
        animation: peek-in 140ms ease-out;
        @keyframes peek-in { from { opacity: 0; } }
    }
`

/**
 * Hover/focus preview of a row's note to self, for mouse and keyboard. It
 * stands in for the row's tooltip, so it carries the title and facts too.
 * Spread `bind` on the row's wrapper and render `peek` anywhere inside it.
 * Shows after a short hover or when the row link (`[data-row-link]`) gets
 * keyboard focus; hides on leave, press, scroll, resize and Escape, and stays
 * hidden until the pointer comes back. Touch never shows it: the long-press
 * sheet carries the note there.
 * @param {string} note - Note text; empty turns the preview off
 * @param {Object} [details]
 * @param {string} [details.title] - Full row title
 * @param {string[]} [details.facts] - State, agent, labels, … (muted line)
 * @returns {{ bind: Object, peek: JSX.Element|null }}
 */
export function use_note_peek( note, { title = ``, facts = [] } = {} ) {

    const [ anchor, set_anchor ] = useState( null )
    const timer = useRef( null )

    const hide = () => {
        clearTimeout( timer.current )
        set_anchor( null )
    }
    const show_for = ( element, delay ) => {
        clearTimeout( timer.current )
        timer.current = setTimeout( () => set_anchor( element.getBoundingClientRect() ), delay )
    }

    useEffect( () => hide, [] )
    useEffect( () => {
        if( !note ) hide()
    }, [ note ] )

    // While shown: any scroll or resize moves the row away from the peek
    useEffect( () => {
        if( !anchor ) return
        const escape = event => event.key === `Escape` && hide()
        window.addEventListener( `scroll`, hide, { capture: true, passive: true } )
        window.addEventListener( `resize`, hide )
        document.addEventListener( `keydown`, escape )
        return () => {
            window.removeEventListener( `scroll`, hide, { capture: true } )
            window.removeEventListener( `resize`, hide )
            document.removeEventListener( `keydown`, escape )
        }
    }, [ anchor ] )

    const bind = note ? {
        onPointerEnter: event => event.pointerType !== `touch` && show_for( event.currentTarget, HOVER_DELAY_MS ),
        onPointerLeave: hide,
        onPointerDown: hide,
        // Only the row link itself: focus bubbling up from ⋯, checkboxes or menu portals stays quiet
        onFocus: event => event.target.matches?.( `[data-row-link]:focus-visible` ) && show_for( event.currentTarget, 0 ),
        onBlur: hide,
    } : {}

    // Right of the row; rows in the lower half grow the peek upward
    const place = anchor && {
        left: Math.min( anchor.right + 8, window.innerWidth - 296 ),
        ...anchor.top > window.innerHeight / 2
            ? { bottom: Math.max( 8, window.innerHeight - anchor.bottom ) }
            : { top: Math.max( 8, anchor.top ) },
    }
    const peek = place && note ? createPortal( <Peek aria-hidden="true" data-note-peek style={ place }>
        { title && <strong>{ title }</strong> }
        { facts.length > 0 && <small>{ facts.join( ` · ` ) }</small> }
        <b><StickyNote strokeWidth={ 1.75 } />Note to self</b>
        <p>{ note }</p>
    </Peek>, document.body ) : null

    return { bind, peek }

}
