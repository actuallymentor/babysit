import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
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
    overscroll-behavior: contain;
    padding: 0.25rem;
    position: fixed;
    z-index: 70;
`

// Gap between trigger and menu, and the minimum margin to the viewport edge (px)
const GAP = 4
const EDGE = 8

/**
 * Fixed position for the menu: right-aligned to the trigger, below it when it
 * fits, else above, else pinned inside the viewport. Scrolls internally only
 * as a last resort, when the window is shorter than the menu.
 * @param {DOMRect} trigger - Trigger bounds
 * @param {number} height - Menu height
 * @returns {{ top: number, right: number, maxHeight?: number, overflowY?: string }} Style
 */
export const place = ( trigger, height ) => {
    const right = Math.max( EDGE, window.innerWidth - trigger.right )
    const below = trigger.bottom + GAP
    const above = trigger.top - GAP - height
    if( below + height <= window.innerHeight - EDGE ) return { right, top: below }
    if( above >= EDGE ) return { right, top: above }
    const room = window.innerHeight - EDGE * 2
    if( height > room ) return { right, top: EDGE, maxHeight: room, overflowY: `auto` }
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

// Group heading: small and muted so the actions stay the thing you read
const Group = styled.div`
    color: var(--muted);
    font-size: 0.6875rem;
    font-weight: 700;
    letter-spacing: 0.04em;
    padding: 0.5rem 0.75rem 0.125rem;
    text-transform: uppercase;
`

// The destructive group gets a hairline instead of a heading
const Rule = styled.hr`
    border: 0;
    border-top: 1px solid var(--line);
    margin: 0.25rem 0.5rem;
`

/**
 * Render menu items (from thread_menu) as buttons; shared by popovers and sheets.
 * A heading opens each `group`; the `end` group is set apart by a rule.
 * @param {Object} props
 * @param {Object[]} props.items - `{ id, label, icon, run, group?, danger?, disabled?, hint? }`
 * @param {Function} props.done - Called after an item runs (closes the container)
 */
export function MenuItems( { items, done } ) {
    return items.map( ( item, index ) => {
        const Icon = item.icon
        const starts = item.group && item.group !== items[ index - 1 ]?.group
        return <Fragment key={ item.id }>
            { starts && ( item.group === `end` ? <Rule /> : <Group aria-hidden="true">{ item.group }</Group> ) }
            <MenuItem $danger={ item.danger } data-item={ item.id } disabled={ item.disabled } onClick={ () => {
                done()
                item.run()
            } } role="menuitem" type="button"
            >
                <Icon aria-hidden="true" strokeWidth={ 1.5 } />
                <span>{ item.label }{ item.hint && <small>{ item.hint }</small> }</span>
            </MenuItem>
        </Fragment>
    } )
}

/**
 * ⋯ button with a dropdown menu: outside click and Escape close it, arrows walk it.
 * @param {Object} props
 * @param {string} props.label - Accessible name of the trigger and menu
 * @param {Object[]} props.items - Menu items
 * @param {Object} [props.button] - Extra props for the trigger (e.g. `$bare: false`, `disabled`)
 * @param {Object} [props.children] - Trigger icon, ⋯ by default
 */
export function Popover( { label, items, children, button = {} } ) {
    const [ open, set_open ] = useState( false )
    const anchor_ref = useRef( null )
    const trigger_ref = useRef( null )
    const menu_ref = useRef( null )
    const [ position, set_position ] = useState( null )

    // Measure once rendered (hidden), then place; the menu lives in a portal so
    // scrolling containers like the sidebar cannot clip it
    useLayoutEffect( () => {
        if( !open ) return set_position( null )
        const update = () => trigger_ref.current && menu_ref.current && set_position( place( trigger_ref.current.getBoundingClientRect(), menu_ref.current.scrollHeight ) )
        update()
        // Only a scroll that moves the trigger closes it: a pane auto-following
        // new messages elsewhere must not shut the menu under the cursor
        const close = event => {
            const target = event.target === document ? document.documentElement : event.target
            if( target.contains?.( trigger_ref.current ) ) set_open( false )
        }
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
            // Tab leaves the menu: close it and carry on from the trigger
            if( event.key === `Tab` ) {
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
            cancelAnimationFrame( frame )
            document.removeEventListener( `pointerdown`, outside )
            document.removeEventListener( `keydown`, keys, true )
        }
    }, [ open ] )

    return <Anchor ref={ anchor_ref }>
        <Button $bare $icon { ...button } aria-expanded={ open } aria-haspopup="menu" aria-label={ label } onClick={ event => {
            event.stopPropagation()
            set_open( !open )
        } } ref={ trigger_ref } type="button"
        >
            { children || <Ellipsis aria-hidden="true" strokeWidth={ 1.5 } /> }
        </Button>
        { open && createPortal( <Menu aria-label={ label } onClick={ event => event.stopPropagation() } ref={ menu_ref } role="menu" style={ position || { visibility: `hidden` } }>
            <MenuItems done={ () => set_open( false ) } items={ items } />
        </Menu>, document.body ) }
    </Anchor>
}

const Panel = styled( Menu )`
    gap: 0.5rem;
    max-width: calc(100vw - 1rem);
    padding: 0.75rem 0.875rem;
    width: 18rem;
`

/**
 * Icon button with a small read-only panel (facts, not actions): outside
 * click and Escape close it. Same placement as the menu popover.
 * @param {Object} props
 * @param {string} props.label - Accessible name of the trigger and panel
 * @param {Object} props.icon - Trigger icon element
 * @param {Object} props.children - Panel content
 */
export function PanelPopover( { label, icon, children } ) {
    const [ open, set_open ] = useState( false )
    const trigger_ref = useRef( null )
    const panel_ref = useRef( null )
    const [ position, set_position ] = useState( null )

    useLayoutEffect( () => {
        if( !open ) return set_position( null )
        const update = () => trigger_ref.current && panel_ref.current && set_position( place( trigger_ref.current.getBoundingClientRect(), panel_ref.current.scrollHeight ) )
        update()
        window.addEventListener( `resize`, update )
        return () => window.removeEventListener( `resize`, update )
    }, [ open ] )

    useEffect( () => {
        if( !open ) return
        const outside = event => ![ trigger_ref.current, panel_ref.current ].some( node => node?.contains( event.target ) ) && set_open( false )
        const escape = event => {
            if( event.key !== `Escape` ) return
            event.stopPropagation()
            set_open( false )
            trigger_ref.current?.focus()
        }
        document.addEventListener( `pointerdown`, outside )
        document.addEventListener( `keydown`, escape, true )
        return () => {
            document.removeEventListener( `pointerdown`, outside )
            document.removeEventListener( `keydown`, escape, true )
        }
    }, [ open ] )

    return <Anchor>
        <Button $bare $icon aria-expanded={ open } aria-haspopup="dialog" aria-label={ label } onClick={ () => set_open( !open ) } ref={ trigger_ref } title={ label } type="button">{ icon }</Button>
        { open && createPortal( <Panel aria-label={ label } ref={ panel_ref } role="dialog" style={ position || { visibility: `hidden` } }>{ children }</Panel>, document.body ) }
    </Anchor>
}
