import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { Ellipsis } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'

const Anchor = styled.div`
    flex-shrink: 0;
    position: relative;
`

const Menu = styled.div`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    box-shadow: 0 8px 24px rgb(0 0 0 / 16%);
    display: grid;
    min-width: 13.5rem;
    padding: 0.25rem;
    position: fixed;
    z-index: 70;
`

// Gap between trigger and menu, and the minimum margin to the viewport edge (px)
const GAP = 4
const EDGE = 8

/**
 * Fixed position for the menu: right-aligned to the trigger, below it when it
 * fits, else above, else pinned inside the viewport. Never scrolls internally.
 * @param {DOMRect} trigger - Trigger bounds
 * @param {number} height - Menu height
 * @returns {{ top: number, right: number }} Style
 */
const place = ( trigger, height ) => {
    const right = Math.max( EDGE, window.innerWidth - trigger.right )
    const below = trigger.bottom + GAP
    const above = trigger.top - GAP - height
    if( below + height <= window.innerHeight - EDGE ) return { right, top: below }
    if( above >= EDGE ) return { right, top: above }
    return { right, top: Math.max( EDGE, window.innerHeight - EDGE - height ) }
}

/** Whole-row menu item, 44px tall for touch. */
export const MenuItem = styled.button`
    align-items: center;
    background: transparent;
    border: 0;
    border-radius: 0.5rem;
    color: ${ ( { $danger } ) => $danger ? `var(--danger)` : `var(--text)` };
    cursor: pointer;
    display: flex;
    font-size: 0.9375rem;
    gap: 0.625rem;
    min-height: 2.75rem;
    padding: 0 0.75rem;
    text-align: left;
    width: 100%;

    svg { color: ${ ( { $danger } ) => $danger ? `var(--danger)` : `var(--muted)` }; flex-shrink: 0; height: 1rem; width: 1rem; }
    small { color: var(--muted); display: block; font-size: 0.75rem; }
    &:hover:not(:disabled), &:focus-visible { background: var(--hover); outline: none; }
    &:disabled { cursor: not-allowed; opacity: 0.55; }
`

/**
 * Render menu items (from thread_menu) as buttons; shared by popovers and sheets.
 * @param {Object} props
 * @param {Object[]} props.items - `{ id, label, icon, run, danger?, disabled?, hint? }`
 * @param {Function} props.done - Called after an item runs (closes the container)
 */
export function MenuItems( { items, done } ) {
    return items.map( item => {
        const Icon = item.icon
        return <MenuItem $danger={ item.danger } data-item={ item.id } disabled={ item.disabled } key={ item.id } onClick={ () => {
            done()
            item.run()
        } } role="menuitem" type="button">
            <Icon aria-hidden="true" strokeWidth={ 1.5 } />
            <span>{ item.label }{ item.hint && <small>{ item.hint }</small> }</span>
        </MenuItem>
    } )
}

/**
 * ⋯ button with a dropdown menu: outside click and Escape close it, arrows walk it.
 * @param {Object} props
 * @param {string} props.label - Accessible name of the trigger and menu
 * @param {Object[]} props.items - Menu items
 */
export function Popover( { label, items, children } ) {
    const [ open, set_open ] = useState( false )
    const anchor_ref = useRef( null )
    const trigger_ref = useRef( null )
    const menu_ref = useRef( null )
    const [ position, set_position ] = useState( null )

    // Measure once rendered (hidden), then place; the menu lives in a portal so
    // scrolling containers like the sidebar cannot clip it
    useLayoutEffect( () => {
        if( !open ) return set_position( null )
        const update = () => trigger_ref.current && menu_ref.current && set_position( place( trigger_ref.current.getBoundingClientRect(), menu_ref.current.offsetHeight ) )
        update()
        const close = () => set_open( false )
        window.addEventListener( `resize`, update )
        window.addEventListener( `scroll`, close, true )
        return () => {
            window.removeEventListener( `resize`, update )
            window.removeEventListener( `scroll`, close, true )
        }
    }, [ open ] )

    useEffect( () => {
        if( !open ) return
        // Next frame: the menu is placed and visible by then
        const frame = requestAnimationFrame( () => menu_ref.current?.querySelector( `button:not(:disabled)` )?.focus( { preventScroll: true } ) )

        const outside = event => ![ anchor_ref.current, menu_ref.current ].some( node => node?.contains( event.target ) ) && set_open( false )
        const keys = event => {
            if( event.key === `Escape` ) {
                event.stopPropagation()
                set_open( false )
                return trigger_ref.current?.focus()
            }
            if( ![ `ArrowDown`, `ArrowUp` ].includes( event.key ) ) return
            event.preventDefault()
            const buttons = [ ...menu_ref.current?.querySelectorAll( `button:not(:disabled)` ) || [] ]
            const at = buttons.indexOf( document.activeElement )
            buttons[ ( at + ( event.key === `ArrowDown` ? 1 : -1 ) + buttons.length ) % buttons.length ]?.focus( { preventScroll: true } )
        }

        document.addEventListener( `pointerdown`, outside )
        document.addEventListener( `keydown`, keys, true )
        return () => {
            cancelAnimationFrame( frame )
            document.removeEventListener( `pointerdown`, outside )
            document.removeEventListener( `keydown`, keys, true )
        }
    }, [ open ] )

    return <Anchor ref={ anchor_ref }>
        <Button $bare $icon aria-expanded={ open } aria-haspopup="menu" aria-label={ label } onClick={ event => {
            event.stopPropagation()
            set_open( !open )
        } } ref={ trigger_ref } type="button">
            { children || <Ellipsis aria-hidden="true" strokeWidth={ 1.5 } /> }
        </Button>
        { open && createPortal( <Menu aria-label={ label } onClick={ event => event.stopPropagation() } ref={ menu_ref } role="menu" style={ position || { visibility: `hidden` } }>
            <MenuItems done={ () => set_open( false ) } items={ items } />
        </Menu>, document.body ) }
    </Anchor>
}
