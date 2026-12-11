import { useRef } from 'react'
import { RotateCcw } from 'lucide-react'
import styled from 'styled-components'
import { READING_WIDTH } from '../../hooks/use_reading_width.js'

// Overlays the thread's scroll area at the reading width; only the edges take the pointer.
// Same width as the column's body, so the grips sit in the gutter, clear of the scrollbar
const Rail = styled.div`
    grid-area: 2 / 1;
    justify-self: center;
    pointer-events: none;
    position: relative;
    width: min(var(--reading-width), 100% - var(--reading-gutter));
    z-index: 1;
`

// An edge grip: invisible until hovered or dragged, then a thin accent line
const Edge = styled.div`
    bottom: 0;
    cursor: ew-resize;
    pointer-events: auto;
    position: absolute;
    top: 0;
    touch-action: none;
    width: 0.75rem;
    ${ ( { $side } ) => `${ $side }: -0.375rem;` }

    &::after {
        background: var(--accent);
        border-radius: 999px;
        bottom: 0.5rem;
        content: '';
        left: calc(50% - 1px);
        opacity: 0;
        position: absolute;
        top: 0.5rem;
        transition: opacity 160ms ease;
        width: 2px;
    }
    &:hover::after, &:focus-visible::after, &[data-dragging]::after { opacity: 0.6; }
    &:focus-visible { outline: none; }
`

// Back to the default width: in the left gutter (the right one may hold a scrollbar), quiet until pointed at
const Reset = styled.button`
    align-items: center;
    background: none;
    border: 0;
    border-radius: 999px;
    color: var(--muted);
    cursor: pointer;
    display: inline-flex;
    height: 1rem;
    justify-content: center;
    right: calc(100% + 0.5rem);
    opacity: 0.45;
    padding: 0;
    pointer-events: auto;
    position: absolute;
    top: 0.75rem;
    transition: opacity 160ms ease;
    width: 1rem;

    svg { height: 0.75rem; width: 0.75rem; }
    &:hover, &:focus-visible { background: var(--hover); color: var(--primary); opacity: 1; }
    &:focus-visible { outline: 2px solid var(--accent); outline-offset: 1px; }
`

/**
 * Drag either edge of the thread's reading column to resize it; the column stays
 * centred, so both edges move. Arrow keys nudge, double-click resets. Must sit in
 * ThreadView's column grid beside the scroll area; the column sets `--reading-width`
 * and `--reading-gutter`.
 * @param {Object} props
 * @param {number} props.width - Current width in rem
 * @param {boolean} props.custom - Whether it differs from the default (shows the reset icon)
 * @param {( rem: number|null ) => number|null} props.set_width - Store a width; null resets
 */
export function ReadingResize( { width, custom, set_width } ) {

    const rail = useRef( null )

    // The width a drag has reached; stored once, on release
    const dragged = useRef( null )

    const root_px = () => parseFloat( getComputedStyle( document.documentElement ).fontSize ) || 16

    // The widest the column can show in this window, in whole rem
    const fits = () => {
        const column = rail.current?.parentElement
        if( !column ) return 0
        const gutter = parseFloat( getComputedStyle( column ).getPropertyValue( `--reading-gutter` ) ) || 0
        return Math.floor( Math.min( READING_WIDTH.max, column.getBoundingClientRect().width / root_px() - gutter ) )
    }

    // What a resize to `rem` should store: null when the screen can't show the difference. Too narrow
    // for even the minimum, or pushed against what fits while the saved width is wider still: a wider
    // window later should get the saved preference back, not this window's limit
    const worth_storing = ( rem, widest ) => widest >= READING_WIDTH.min && !( rem >= widest && width >= widest ) ? rem : null

    // Mid-drag the column's CSS variable moves directly: no React render, no storage write per pointermove
    const drag = event => {
        const column = rail.current?.parentElement
        const widest = fits()
        if( !column || widest < READING_WIDTH.min ) return

        // Distance from the centre on the grip's own side: pulling past the middle bottoms out, never re-widens
        const box = column.getBoundingClientRect()
        const centre = box.left + box.width / 2
        const reach = event.currentTarget.dataset.side === `left` ? centre - event.clientX : event.clientX - centre
        const rem = Math.max( READING_WIDTH.min, Math.min( widest, Math.round( 2 * reach / root_px() ) ) )
        dragged.current = worth_storing( rem, widest )
        column.style.setProperty( `--reading-width`, `${ rem }rem` )
    }

    const start = event => {
        if( event.button !== 0 ) return
        event.preventDefault()
        event.currentTarget.setPointerCapture( event.pointerId )
        event.currentTarget.dataset.dragging = ``
        dragged.current = null
    }
    const move = event => event.currentTarget.hasPointerCapture( event.pointerId ) && drag( event )
    const end = event => {
        delete event.currentTarget.dataset.dragging
        // Nothing worth storing: show the stored width again
        if( dragged.current === null ) return rail.current?.parentElement?.style.setProperty( `--reading-width`, `${ width }rem` )
        // Store it, then show what was stored: a drag that snapped to the default must not keep its raw value
        const stored = set_width( dragged.current )
        rail.current?.parentElement?.style.setProperty( `--reading-width`, `${ stored ?? READING_WIDTH.initial }rem` )
        dragged.current = null
    }

    const nudge = event => {
        const step = { ArrowLeft: -2, ArrowRight: 2 }[ event.key ]
        if( !step ) return
        event.preventDefault()
        // From the width on screen (a stored one may not fit this window), within what fits; the left edge grows it leftwards
        const widest = fits()
        const shown = Math.min( widest, width )
        const next = Math.max( READING_WIDTH.min, Math.min( widest, shown + ( event.currentTarget.dataset.side === `left` ? -step : step ) ) )
        // Nothing would change on screen: keep the stored preference as it is
        if( next !== shown && worth_storing( next, widest ) !== null ) set_width( next )
    }

    const edge = side => <Edge
        $side={ side }
        aria-label="Resize reading width"
        aria-orientation="vertical"
        aria-valuemax={ READING_WIDTH.max }
        aria-valuemin={ READING_WIDTH.min }
        aria-valuenow={ width }
        data-side={ side }
        onDoubleClick={ () => set_width( null ) }
        onKeyDown={ nudge }
        onLostPointerCapture={ end }
        onPointerDown={ start }
        onPointerMove={ move }
        role="separator"
        tabIndex={ 0 }
        title="Drag to resize · double-click to reset"
    />

    return <Rail ref={ rail }>
        { edge( `left` ) }
        { edge( `right` ) }
        { custom && <Reset aria-label="Reset reading width" onClick={ () => set_width( null ) } title="Reset reading width" type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } /></Reset> }
    </Rail>

}
