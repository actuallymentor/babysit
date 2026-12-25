import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import styled from 'styled-components'

const Box = styled.div`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.625rem;
    box-shadow: 0 6px 20px rgb(0 0 0 / 18%);
    font-size: 0.8125rem;
    left: 0;
    max-width: calc(100vw - 1rem);
    min-width: 9rem;
    padding: 0.5rem 0.75rem;
    pointer-events: none;
    position: fixed;
    top: 0;
    z-index: 20;

    div { align-items: center; color: var(--muted); display: flex; gap: 0.5rem; }
    b { color: var(--text); font-variant-numeric: tabular-nums; margin-left: auto; padding-left: 1rem; }
    i { border-radius: 2px; flex-shrink: 0; height: 3px; width: 0.75rem; }
`

/** One floating readout: a title and `[ color | null, name, value ]` rows. */
export function ChartTip( { tip } ) {

    const box = useRef( null )

    // Placed before paint, inside the screen, above the pointer where it fits
    useLayoutEffect( () => {
        if( !tip ) return
        const { width, height } = box.current.getBoundingClientRect()
        const left = Math.max( 8, Math.min( tip.x + 12, window.innerWidth - width - 8 ) )
        const top = tip.y - height - 12 < 8 ? tip.y + 20 : tip.y - height - 12
        box.current.style.transform = `translate(${ left }px, ${ top }px)`
    }, [ tip ] )

    if( !tip ) return null
    return <Box aria-hidden="true" data-chart-tip ref={ box }>
        <strong>{ tip.title }</strong>
        { tip.rows.map( ( [ color, name, value ] ) => <div key={ name }>{ color && <i style={ { background: color } } /> }{ name }<b>{ value }</b></div> ) }
    </Box>

}

/**
 * Tooltip and keyboard for a chart's marks: hover, tap or focus shows a mark's
 * readout. The chart is one tab stop; arrow keys move between marks.
 * @param {*} data - What the chart draws; a readout never outlives its data
 * @param {number} count - Marks
 * @param {number} [row=0] - Marks per row, for up and down in a grid
 * @returns {{ tip: Object|null, mark: Function }} `mark( index, title, rows )` → props for the hit area
 */
export const use_chart_tip = ( data, count, row = 0 ) => {

    const [ shown, set_shown ] = useState( null )
    const set_tip = next => set_shown( next && { ...next, data } )
    // Touch leaves a readout up; a new range or split makes it stale
    const tip = shown?.data === data ? shown : null
    const [ current, set_current ] = useState( null )
    const nodes = useRef( [] )
    // A shorter range may have dropped the remembered mark; the newest one is the default
    const active = current !== null && current < count ? current : row ? 0 : count - 1

    // The readout is pinned to the screen: scrolling would tear it off its mark
    useEffect( () => {
        if( !tip ) return
        const hide = () => set_shown( null )
        window.addEventListener( `scroll`, hide, true )
        return () => window.removeEventListener( `scroll`, hide, true )
    }, [ tip ] )

    const move = ( event, index ) => {
        const step = { ArrowLeft: -1, ArrowRight: 1, ArrowUp: -row, ArrowDown: row }[ event.key ]
        if( event.key === `Escape` ) set_tip( null )
        if( !step ) return
        event.preventDefault()
        nodes.current[ index + step ]?.focus( { preventScroll: false } )
    }

    const mark = ( index, title, rows ) => ( {
        'aria-label': `${ title }: ${ rows.map( ( [ , name, value ] ) => `${ name } ${ value }` ).join( `, ` ) }`,
        ref: node => {
            nodes.current[ index ] = node
        },
        role: `img`,
        tabIndex: index === active ? 0 : -1,
        onBlur: () => set_tip( null ),
        onFocus: event => {
            const { left, top, width } = event.currentTarget.getBoundingClientRect()
            set_current( index )
            set_tip( { x: left + width / 2, y: top, title, rows } )
        },
        onKeyDown: event => move( event, index ),
        onPointerLeave: event => event.pointerType !== `touch` && set_tip( null ),
        onPointerMove: event => event.pointerType !== `touch` && set_tip( { x: event.clientX, y: event.clientY, title, rows } ),
    } )

    return { tip, mark }

}
