import { useEffect, useLayoutEffect, useRef } from 'react'
import styled from 'styled-components'

// Sits on top of the message box, as wide as it
const List = styled.ul`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    bottom: calc(100% + 0.375rem);
    box-shadow: 0 8px 24px rgb(0 0 0 / 16%);
    left: 0;
    list-style: none;
    margin: 0;
    /* --room: what is visible above the message box */
    max-height: min(20rem, var(--room, 40dvh));
    overflow-y: auto;
    overscroll-behavior-y: contain;
    padding: 0.25rem;
    position: absolute;
    right: 0;
    z-index: 5;

    li {
        align-items: center;
        border-radius: 0.5rem;
        cursor: pointer;
        display: grid;
        gap: 0.75rem;
        grid-template-columns: minmax(6.5rem, max-content) minmax(0, 1fr);
        min-height: 2.25rem;
        padding: 0 0.75rem;
    }
    li[aria-selected='true'] { background: var(--hover); }
    b, small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    b { font-weight: 600; max-width: 14rem; min-width: 9rem; }
    small { color: var(--muted); font-size: 0.875rem; }

    @media (max-width: 47.99rem) { b { max-width: 9rem; min-width: 7rem; } }
    @media (pointer: coarse) { li { min-height: 2.75rem; } }
    /* Forced colours drop the hover background */
    @media (forced-colors: active) { li[aria-selected='true'] { outline: 2px solid Highlight; outline-offset: -2px; } }
`

export const SLASH_MENU_ID = `slash-menu`

/** Element id of a row, for the textarea's aria-activedescendant. */
export const slash_option_id = index => `${ SLASH_MENU_ID }-${ index }`

/**
 * Skills to pick while a message starts with `/`. Focus stays in the textarea:
 * the composer owns the keys and the highlighted row.
 * @param {Object} props
 * @param {Object[]} props.skills - Matching skills `{ name, description, call }`
 * @param {number} props.active - Highlighted row
 * @param {Function} props.highlight - Receives the row under a moving pointer
 * @param {Function} props.pick - Receives the picked skill
 */
export function SlashMenu( { skills, active, highlight, pick } ) {

    const list_ref = useRef( null )

    // iOS slides its keyboard over the page without shrinking it: measure, so the first rows stay reachable
    useLayoutEffect( () => {
        const viewport = window.visualViewport
        const fit = () => {
            const box = list_ref.current?.parentElement
            // Heights only: iOS disagrees with itself on positions while the keyboard is up. The box sits at the
            // bottom of what is visible, so the rest is room (40px: the gaps around both)
            if( box ) list_ref.current.style.setProperty( `--room`, `${ Math.max( 88, ( viewport?.height || window.innerHeight ) - box.offsetHeight - 40 ) }px` )
        }
        fit()
        viewport?.addEventListener( `resize`, fit )
        return () => viewport?.removeEventListener( `resize`, fit )
    }, [] )

    useEffect( () => {
        list_ref.current?.children[ active ]?.scrollIntoView( { block: `nearest` } )
    }, [ active, skills ] )

    // preventDefault on press keeps the caret (and the phone's keyboard) where it is
    return <List aria-label="Skills" id={ SLASH_MENU_ID } onMouseDown={ event => event.preventDefault() } ref={ list_ref } role="listbox">
        { skills.map( ( skill, index ) => <li
            aria-selected={ index === active }
            data-skill={ skill.name }
            id={ slash_option_id( index ) }
            key={ skill.name }
            onClick={ () => pick( skill ) }
            // A moving pointer only: Chrome also fires this when a row appears under a resting one
            onMouseMove={ event => ( event.movementX || event.movementY ) && index !== active && highlight( index ) }
            role="option"
            title={ skill.description }
        ><b>{ skill.call }</b><small>{ skill.description }</small></li> ) }
    </List>
}
