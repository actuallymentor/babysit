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
    font-size: 0.8125rem;
    line-height: 1.45;
    max-width: 18rem;
    padding: 0.5rem 0.75rem;
    pointer-events: none;
    position: fixed;
    z-index: 40;

    > b { align-items: center; display: flex; font-size: 0.6875rem; gap: 0.375rem; letter-spacing: 0.04em; margin-bottom: 0.125rem; text-transform: uppercase; }
    > b svg { flex-shrink: 0; height: 0.75rem; width: 0.75rem; }
    > p { display: -webkit-box; margin: 0; overflow: hidden; overflow-wrap: anywhere; white-space: pre-wrap; -webkit-box-orient: vertical; -webkit-line-clamp: 12; }

    @media (prefers-reduced-motion: no-preference) {
        animation: peek-in 140ms ease-out;
        @keyframes peek-in { from { opacity: 0; transform: translateX(-4px); } }
    }
`

/**
 * Hover/focus preview of a row's note to self, for pointer devices. Spread
 * `bind` on the row's wrapper and render `peek` beside it.
 * @param {string} note - Note text; empty turns the preview off
 * @returns {{ bind: Object, peek: JSX.Element|null }}
 */
export function use_note_peek( note ) {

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

    // Touch has no hover: only a mouse or pen shows the peek; the long-press
    // sheet shows the note on touch
    const bind = note ? {
        onPointerEnter: event => event.pointerType !== `touch` && show_for( event.currentTarget, HOVER_DELAY_MS ),
        onPointerLeave: hide,
        onPointerDown: hide,
        onFocus: event => event.target.matches?.( `:focus-visible` ) && show_for( event.currentTarget, 0 ),
        onBlur: hide,
    } : {}

    // Right of the row, kept inside the viewport
    const place = anchor && {
        left: Math.min( anchor.right + 8, window.innerWidth - 296 ),
        top: Math.max( 8, Math.min( anchor.top, window.innerHeight - 160 ) ),
    }
    const peek = place && note ? createPortal( <Peek aria-hidden="true" data-note-peek style={ place }>
        <b><StickyNote strokeWidth={ 1.75 } />Note to self</b>
        <p>{ note }</p>
    </Peek>, document.body ) : null

    return { bind, peek }

}
