import { Fragment, useEffect, useLayoutEffect, useRef, useState } from 'react'
import { createPortal } from 'react-dom'
import { ChevronRight, Ellipsis, FolderCog, Server, Wrench } from 'lucide-react'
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
    grid-template-columns: minmax(0, 1fr);
    max-width: calc(100vw - 1rem);
    min-width: min(13.5rem, 100vw - 1rem);
    /* Vertical only: an x-axis contain blocks pinch-zoom panning and swipe-back over this box */
    overscroll-behavior-y: contain;
    padding: 0.25rem;
    position: fixed;
    z-index: 70;

    /* Focusable (tabIndex -1) so a click on its padding keeps focus inside; no ring for that */
    &:focus { outline: none; }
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
 * @param {number} [width=0] - Menu width: keeps a wide menu off the left edge
 * @returns {{ top: number, right: number, maxHeight?: number, overflowY?: string }} Style
 */
export const place = ( trigger, height, width = 0 ) => {
    // Right edge under the trigger's, pulled in so the left edge stays EDGE from the window's
    const right = Math.max( EDGE, Math.min( window.innerWidth - trigger.right, window.innerWidth - width - EDGE ) )
    // The part of the page that shows: above an iPhone's keyboard, wherever that pushed it
    const view = window.visualViewport
    const whole = !view || view.scale > 1.01
    const top_edge = ( whole ? 0 : Math.max( 0, view.offsetTop ) ) + EDGE
    const bottom_edge = ( whole ? window.innerHeight : Math.max( 0, view.offsetTop ) + view.height ) - EDGE
    const below = trigger.bottom + GAP
    const above = trigger.top - GAP - height
    if( below + height <= bottom_edge ) return { right, top: below }
    if( above >= top_edge ) return { right, top: above }
    const room = bottom_edge - top_edge
    if( height > room ) return { right, top: top_edge, maxHeight: room, overflowY: `auto` }
    return { right, top: Math.max( top_edge, bottom_edge - height ) }
}

/** Whole-row menu item, 44px tall for touch. */
export const MenuItem = styled.button`
    align-items: center;
    background: transparent;
    border: 0;
    border-radius: 0.5rem;
    color: ${ ( { $danger, $tone } ) => $tone || ( $danger ? `var(--danger)` : `var(--text)` ) };
    cursor: pointer;
    display: flex;
    font-size: 0.9375rem;
    gap: 0.625rem;
    min-height: 2.75rem;
    padding: 0 0.75rem;
    text-align: left;
    width: 100%;

    svg { color: ${ ( { $danger, $tone } ) => $tone || ( $danger ? `var(--danger)` : `var(--muted)` ) }; flex-shrink: 0; height: 1rem; width: 1rem; }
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

// Collapsible group row: its items open underneath, one group at a time
const GroupToggle = styled( MenuItem )`
    > span { flex: 1; }
    > svg:last-child { transition: transform 160ms ease; }
    &[aria-expanded='true'] > svg:last-child { transform: rotate(90deg); }
    @media (prefers-reduced-motion: reduce) { > svg:last-child { transition: none; } }
`

const Nested = styled.div`
    border-left: 1px solid var(--line);
    display: grid;
    margin: 0 0 0.25rem 1.25rem;
    padding-left: 0.25rem;
`

const GROUP_ICONS = { Organise: FolderCog, Session: Server, Advanced: Wrench }

// Right-aligned detail on an item (a preset's resolved time)
const Aside = styled.span`
    color: var(--muted);
    font-size: 0.8125rem;
    margin-left: auto;
    padding-left: 1rem;
    white-space: nowrap;
`

// A row with a second action at its end: two buttons with a hairline between them, so each is a clear target
const Row = styled.div`
    display: flex;

    > button:first-child { border-radius: 0.5rem 0 0 0.5rem; flex: 1; min-width: 0; overflow-wrap: anywhere; padding-block: 0.25rem; }
    > [data-side] {
        border-left: 1px solid var(--line);
        border-radius: 0 0.5rem 0.5rem 0;
        justify-content: center;
        padding: 0;
        width: 3rem;
    }
`

// Keys: → steps onto the second action, ← back; ↑/↓ keep walking the rows
const SideRow = ( { side, done, children } ) => {
    const side_ref = useRef( null )
    const { icon: Icon } = side
    const step = event => {
        const target = { ArrowRight: side_ref.current, ArrowLeft: side_ref.current?.previousElementSibling }[ event.key ]
        if( !target || target.disabled || event.altKey || event.ctrlKey || event.metaKey ) return
        event.preventDefault()
        event.stopPropagation()
        target.focus()
    }

    return <Row onKeyDown={ step } role="none">
        { children }
        <MenuItem $tone="var(--primary)" aria-label={ side.label } data-side disabled={ side.disabled } onClick={ () => {
            done()
            side.run()
        } } ref={ side_ref } role="menuitem" title={ side.label } type="button"
        >
            <Icon aria-hidden="true" strokeWidth={ 1.5 } />
        </MenuItem>
    </Row>
}

const Item = ( { item, done } ) => {
    if( item.items ) return <Submenu done={ done } item={ item } />
    if( item.side ) return <SideRow done={ done } side={ item.side }><Item done={ done } item={ { ...item, side: null, description: item.side.disabled ? undefined : `Right arrow: ${ item.side.label }` } } /></SideRow>
    const Icon = item.icon
    return <MenuItem $danger={ item.danger } $tone={ item.tone } aria-description={ item.description } data-item={ item.id } data-tone={ item.tone_name } disabled={ item.disabled } onClick={ () => {
        done()
        item.run()
    } } role="menuitem" type="button"
    >
        { Icon && <Icon aria-hidden="true" strokeWidth={ 1.5 } /> }
        <span>{ item.label }{ item.hint && <small>{ item.hint }</small> }</span>
        { item.aside && <Aside>{ item.aside }</Aside> }
    </MenuItem>
}

// An item with `items`: a row that opens its choices underneath, like a
// collapsible group, so it works the same with a mouse, keys and touch
const Submenu = ( { item, done } ) => {
    const [ open, set_open ] = useState( false )
    const toggle_ref = useRef( null )
    const nested_ref = useRef( null )
    const Icon = item.icon

    // Keys: → opens and steps into the first choice, ← from a choice steps back out
    const step_in = () => {
        set_open( true )
        requestAnimationFrame( () => nested_ref.current?.querySelector( `button:not(:disabled)` )?.focus() )
    }
    const step_out = () => {
        set_open( false )
        toggle_ref.current?.focus()
    }

    return <>
        <GroupToggle aria-expanded={ open } data-item={ item.id } disabled={ item.disabled } onClick={ () => set_open( !open ) } onKeyDown={ event => {
            if( event.key === `ArrowRight` ) step_in()
            if( event.key === `ArrowLeft` && open ) set_open( false )
        } } ref={ toggle_ref } role="menuitem" type="button"
        >
            { Icon && <Icon aria-hidden="true" strokeWidth={ 1.5 } /> }
            <span>{ item.label }{ item.hint && <small>{ item.hint }</small> }</span>
            <ChevronRight aria-hidden="true" strokeWidth={ 1.5 } />
        </GroupToggle>
        { open && <Nested aria-label={ item.label } onKeyDown={ event => event.key === `ArrowLeft` && step_out() } ref={ nested_ref } role="group">
            { item.items.map( child => <Item done={ done } item={ child } key={ child.id } /> ) }
        </Nested> }
    </>
}

/**
 * Render menu items (from thread_menu) as buttons; shared by popovers and sheets.
 * Flat: a heading opens each `group`. Nested: each group of two or more is a
 * collapsible row, so only the `end` group (archive, close) shows up front.
 * The `end` group is always set apart by a rule.
 * @param {Object} props
 * @param {Object[]} props.items - `{ id, label, icon?, run, group?, danger?, tone?, tone_name?, disabled?, hint?, aside?, side?, items? }` (`tone` = a CSS color overriding danger); `side` = a second action at the row's end, `{ label, icon, run, disabled? }`; `items` makes a submenu
 * @param {Function} props.done - Called after an item runs (closes the container)
 * @param {boolean} [props.nested=false] - Groups collapse behind their name
 */
export function MenuItems( { items, done, nested = false } ) {
    const [ open_group, set_open_group ] = useState( null )

    if( !nested ) return items.map( ( item, index ) => {
        const starts = item.group && item.group !== items[ index - 1 ]?.group
        return <Fragment key={ item.id }>
            { starts && ( item.group === `end` ? <Rule /> : <Group aria-hidden="true">{ item.group }</Group> ) }
            <Item done={ done } item={ item } />
        </Fragment>
    } )

    const groups = [ ...new Set( items.map( item => item.group || `` ) ) ]
    return groups.map( group => {
        const members = items.filter( item => ( item.group || `` ) === group )
        if( group === `end` ) return <Fragment key="end"><Rule />{ members.map( item => <Item done={ done } item={ item } key={ item.id } /> ) }</Fragment>
        // Ungrouped items stay up front; a lone item needs no group to hide in
        if( !group || members.length < 2 ) return members.map( item => <Item done={ done } item={ item } key={ item.id } /> )

        const open = open_group === group
        const Icon = GROUP_ICONS[ group ] || FolderCog
        return <Fragment key={ group }>
            <GroupToggle aria-expanded={ open } data-group={ group } onClick={ () => set_open_group( open ? null : group ) } role="menuitem" type="button">
                <Icon aria-hidden="true" strokeWidth={ 1.5 } />
                <span>{ group }</span>
                <ChevronRight aria-hidden="true" strokeWidth={ 1.5 } />
            </GroupToggle>
            { open && <Nested role="group" aria-label={ group }>{ members.map( item => <Item done={ done } item={ item } key={ item.id } /> ) }</Nested> }
        </Fragment>
    } )
}

/**
 * Keyboard and outside-click behaviour for an open ▾ menu: focus lands on the
 * checked item (else the first), ↑/↓ wrap, Tab leaves and Escape closes (both
 * hand focus back to the trigger), pointer-down or focus outside closes. Listeners
 * live only while open, so Escape otherwise still reaches sheets and dialogs.
 * @param {Object} options
 * @param {boolean} options.open
 * @param {Function} options.close
 * @param {Object} options.trigger_ref - The ▾ button
 * @param {Object} options.menu_ref - The list
 * @param {Object} [options.anchor_ref] - Wrapper whose clicks count as inside
 * @param {boolean} [options.scroll=false] - Scroll the first focused item into view (inline lists)
 */
export const use_menu_keys = ( { open, close, trigger_ref, menu_ref, anchor_ref, scroll = false } ) => {

    // Latest close in a ref: the listeners live across renders
    const close_ref = useRef( close )
    close_ref.current = close

    useEffect( () => {
        if( !open ) return
        // One stop per row: a second action at its end is reached with →
        const buttons = () => [ ...menu_ref.current?.querySelectorAll( `button:not(:disabled):not([data-side])` ) || [] ]

        // Next frame: the menu is placed and visible by then
        const frame = requestAnimationFrame( () => {
            const first = menu_ref.current?.querySelector( `button[aria-checked="true"]:not(:disabled)` ) || buttons()[ 0 ]
            first?.focus( { preventScroll: true } )
            // An inline list can sit below the fold of its scrolling sheet
            if( scroll ) first?.scrollIntoView?.( { block: `nearest` } )
        } )

        const inside = node => [ anchor_ref?.current, trigger_ref.current, menu_ref.current ].some( part => part?.contains( node ) )
        const outside = event => !inside( event.target ) && close_ref.current()
        const keys = event => {
            // Escape closes the menu only: a surrounding <dialog> must not cancel too
            if( event.key === `Escape` ) {
                event.preventDefault()
                event.stopPropagation()
                close_ref.current()
                return trigger_ref.current?.focus()
            }
            // Enter held down: the key that sent something must not go on to press what opens next
            if( event.key === `Enter` && event.repeat ) return event.preventDefault()
            // Tab leaves the menu: close it and carry on from the trigger
            if( event.key === `Tab` ) {
                close_ref.current()
                return trigger_ref.current?.focus()
            }
            if( ![ `ArrowDown`, `ArrowUp` ].includes( event.key ) ) return
            // The menu owns the arrows: the thread list's cursor must not move underneath
            event.preventDefault()
            event.stopPropagation()
            const list = buttons()
            const down = event.key === `ArrowDown`
            const focused = document.activeElement
            const at = list.indexOf( focused?.matches( `[data-side]` ) ? focused.previousElementSibling : focused )
            // Focus outside the list (a click on its padding): ↓ starts at the top, ↑ at the bottom
            const edge = down ? 0 : list.length - 1
            const step = down ? 1 : -1
            list[ at < 0 ? edge : ( at + step + list.length ) % list.length ]?.focus()
        }

        document.addEventListener( `pointerdown`, outside )
        // Focus moving elsewhere (a shortcut opened a sheet on top) closes it, so its keys go free
        document.addEventListener( `focusin`, outside )
        document.addEventListener( `keydown`, keys, true )
        return () => {
            cancelAnimationFrame( frame )
            document.removeEventListener( `pointerdown`, outside )
            document.removeEventListener( `focusin`, outside )
            document.removeEventListener( `keydown`, keys, true )
        }
    }, [ open ] )

}

/**
 * ⋯ button with a dropdown menu: outside click and Escape close it, arrows walk it.
 * @param {Object} props
 * @param {string} props.label - Accessible name of the trigger and menu
 * @param {Object[]} props.items - Menu items
 * @param {Object} [props.button] - Extra props for the trigger (e.g. `$bare: false`, `disabled`)
 * @param {Object} [props.children] - Trigger icon, ⋯ by default
 * @param {boolean} [props.nested=false] - Groups collapse (thread menus)
 * @param {Object} [props.trigger=Button] - Trigger component (a chip instead of the round button)
 */
export function Popover( { label, items, children, button = {}, nested = false, trigger: Trigger = Button } ) {
    const [ open, set_open ] = useState( false )
    const anchor_ref = useRef( null )
    const trigger_ref = useRef( null )
    const menu_ref = useRef( null )
    const [ position, set_position ] = useState( null )

    // Measure once rendered (hidden), then place; the menu lives in a portal so
    // scrolling containers like the sidebar cannot clip it
    useLayoutEffect( () => {
        if( !open ) return set_position( null )
        const update = () => trigger_ref.current && menu_ref.current && set_position( place( trigger_ref.current.getBoundingClientRect(), menu_ref.current.scrollHeight, menu_ref.current.offsetWidth ) )
        update()
        // Only a scroll that moves the trigger closes it: a pane auto-following
        // new messages elsewhere must not shut the menu under the cursor
        const close = event => {
            // The page itself: an iPhone sliding back as its keyboard leaves. Follow it
            if( event.target === document ) return update()
            if( event.target.contains?.( trigger_ref.current ) ) set_open( false )
        }
        window.addEventListener( `resize`, update )
        // An iPhone's keyboard coming or going moves the trigger without a window resize
        window.visualViewport?.addEventListener( `resize`, update )
        window.visualViewport?.addEventListener( `scroll`, update )
        window.addEventListener( `scroll`, close, true )
        // Opening a group grows the menu: place it again so it stays on screen
        const observer = new ResizeObserver( update )
        if( menu_ref.current ) observer.observe( menu_ref.current )
        return () => {
            observer.disconnect()
            window.removeEventListener( `resize`, update )
            window.visualViewport?.removeEventListener( `resize`, update )
            window.visualViewport?.removeEventListener( `scroll`, update )
            window.removeEventListener( `scroll`, close, true )
        }
    }, [ open ] )

    use_menu_keys( { open, close: () => set_open( false ), trigger_ref, menu_ref, anchor_ref } )

    return <Anchor ref={ anchor_ref }>
        <Trigger $bare $icon { ...button } aria-expanded={ open } aria-haspopup="menu" aria-label={ label } onClick={ event => {
            event.preventDefault()
            event.stopPropagation()
            set_open( !open )
        } } ref={ trigger_ref } type="button"
        >
            { children || <Ellipsis aria-hidden="true" strokeWidth={ 1.5 } /> }
        </Trigger>
        { open && createPortal( <Menu aria-label={ label } onClick={ event => event.stopPropagation() } ref={ menu_ref } role="menu" tabIndex={ -1 } style={ position || { visibility: `hidden` } }>
            { /* Focus back on the trigger before an item runs: the item unmounts, and a sheet it opens returns focus there */ }
            <MenuItems done={ () => {
                trigger_ref.current?.focus()
                set_open( false )
            } } items={ typeof items === `function` ? items() : items } nested={ nested }
            />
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
 * Icon button with a small panel (facts, or a little form): outside click and
 * Escape close it. Same placement as the menu popover.
 * @param {Object} props
 * @param {string} props.label - Accessible name of the trigger and panel
 * @param {Object} props.icon - Trigger content (an icon, or a chip's text)
 * @param {Object|Function} props.children - Panel content, or ( close ) => content
 * @param {Object} [props.trigger=Button] - Trigger component (a badge instead of the round button)
 * @param {Object} [props.button] - Trigger props, `{ $bare, $icon }` by default
 */
export function PanelPopover( { label, icon, children, trigger: Trigger = Button, button = { $bare: true, $icon: true } } ) {
    const [ open, set_open ] = useState( false )
    const trigger_ref = useRef( null )
    const panel_ref = useRef( null )
    const [ position, set_position ] = useState( null )

    useLayoutEffect( () => {
        if( !open ) return set_position( null )
        const update = () => trigger_ref.current && panel_ref.current && set_position( place( trigger_ref.current.getBoundingClientRect(), panel_ref.current.scrollHeight, panel_ref.current.offsetWidth ) )
        update()
        // As the menu: a scroll that moves the trigger closes it; a panel that grows is placed again
        const close = event => {
            // The page itself: an iPhone sliding back as its keyboard leaves. Follow it
            if( event.target === document ) return update()
            if( event.target.contains?.( trigger_ref.current ) ) set_open( false )
        }
        window.addEventListener( `resize`, update )
        // An iPhone's keyboard coming or going moves the trigger without a window resize
        window.visualViewport?.addEventListener( `resize`, update )
        window.visualViewport?.addEventListener( `scroll`, update )
        window.addEventListener( `scroll`, close, true )
        const observer = new ResizeObserver( update )
        if( panel_ref.current ) observer.observe( panel_ref.current )
        return () => {
            observer.disconnect()
            window.removeEventListener( `resize`, update )
            window.visualViewport?.removeEventListener( `resize`, update )
            window.visualViewport?.removeEventListener( `scroll`, update )
            window.removeEventListener( `scroll`, close, true )
        }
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

    // Placed means visible: only now can a field marked data-autofocus take focus
    const placed = Boolean( position )
    useEffect( () => {
        if( placed ) panel_ref.current?.querySelector( `[data-autofocus]` )?.focus()
    }, [ placed ] )

    const close = () => {
        set_open( false )
        trigger_ref.current?.focus()
    }

    return <Anchor>
        <Trigger { ...button } aria-expanded={ open } aria-haspopup="dialog" aria-label={ label } onClick={ () => set_open( !open ) } ref={ trigger_ref } title={ label } type="button">{ icon }</Trigger>
        { open && createPortal( <Panel aria-label={ label } ref={ panel_ref } role="dialog" style={ position || { visibility: `hidden` } }>{ typeof children === `function` ? children( close ) : children }</Panel>, document.body ) }
    </Anchor>
}
