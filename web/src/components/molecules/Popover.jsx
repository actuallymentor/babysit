import { useEffect, useRef, useState } from 'react'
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
    max-height: min(32rem, 70vh);
    min-width: 13.5rem;
    overflow-y: auto;
    padding: 0.25rem;
    position: absolute;
    right: 0;
    top: calc(100% + 0.25rem);
    z-index: 20;
`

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

    useEffect( () => {
        if( !open ) return
        menu_ref.current?.querySelector( `button:not(:disabled)` )?.focus()

        const outside = event => !anchor_ref.current?.contains( event.target ) && set_open( false )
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
            buttons[ ( at + ( event.key === `ArrowDown` ? 1 : -1 ) + buttons.length ) % buttons.length ]?.focus()
        }

        document.addEventListener( `pointerdown`, outside )
        document.addEventListener( `keydown`, keys, true )
        return () => {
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
        { open && <Menu aria-label={ label } ref={ menu_ref } role="menu">
            <MenuItems done={ () => set_open( false ) } items={ items } />
        </Menu> }
    </Anchor>
}
