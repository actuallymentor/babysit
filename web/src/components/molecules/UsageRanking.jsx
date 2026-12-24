import { useState } from 'react'
import styled from 'styled-components'
import { series_color, Swatch } from '../atoms/Chart.jsx'
import { Button } from '../atoms/Button.jsx'
import { share_label } from '../../modules/usage_stats.js'

const FOLDED = 8

// The table answers to its panel, not the window: a tablet's sidebar takes a third of that
const Fit = styled.div`container: usage-ranking / inline-size;`

const Table = styled.table`
    border-collapse: collapse;
    font-size: 0.9375rem;
    table-layout: fixed;
    width: 100%;

    th { color: var(--muted); font-size: 0.8125rem; font-weight: 600; text-align: left; }
    th, td { border-bottom: 1px solid var(--line); padding: 0.5rem 0.75rem 0.5rem 0; }
    td:last-child, th:last-child { font-variant-numeric: tabular-nums; padding-right: 0; text-align: right; width: 5rem; }
    .trend { width: 10rem; }
    .name { align-items: center; display: flex; gap: 0.5rem; }
    .name span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .share { align-items: center; display: flex; font-variant-numeric: tabular-nums; gap: 0.5rem; }
    .share i { border-radius: 0 3px 3px 0; flex-shrink: 0; height: 0.625rem; min-width: 2px; }

    /* Narrow: the bar goes, the numbers stay, and long names wrap */
    @container usage-ranking (max-width: 36rem) {
        .trend { width: 4.5rem; }
        th:nth-child(3) { width: 3.5rem; }
        td:last-child, th:last-child { width: 4rem; }
        .name span { overflow-wrap: anywhere; white-space: normal; }
        .share i { display: none; }
    }
    /* Narrower still: the trend goes, then the name gets a line above share and total */
    @container usage-ranking (max-width: 18rem) { .trend { display: none; } }
    @container usage-ranking (max-width: 14rem) {
        tr { border-bottom: 1px solid var(--line); column-gap: 0.75rem; display: grid; grid-template-columns: minmax(0, 1fr) auto; padding: 0.5rem 0; }
        th, td { border: 0; padding: 0; }
        th:first-child, td:first-child { grid-column: 1 / -1; }
        th:nth-child(3), td:last-child, th:last-child { width: auto; }
    }
`

const TREND = { width: 128, height: 28 }

// Each line fills its own height: it shows the shape, the last column shows the size
function Trend( { values, color } ) {
    const max = Math.max( ...values ) || 1
    const points = values.map( ( value, index ) => `${ 1 + index / ( values.length - 1 ) * ( TREND.width - 2 ) },${ TREND.height - 2 - value / max * ( TREND.height - 4 ) }` )
    return <svg aria-hidden="true" preserveAspectRatio="none" style={ { display: `block`, height: TREND.height, maxWidth: TREND.width, width: `100%` } } viewBox={ `0 0 ${ TREND.width } ${ TREND.height }` }>
        <polyline fill="none" points={ points.join( ` ` ) } stroke={ color } strokeLinejoin="round" strokeWidth={ 2 } vectorEffect="non-scaling-stroke" />
    </svg>
}

/** Every name of the range, biggest first, with its last 30 days and its share. `text` from MEASURE_TEXT. */
export function UsageRanking( { ranking, text } ) {

    const [ open, set_open ] = useState( false )
    const rows = open ? ranking : ranking.slice( 0, FOLDED )
    const top = Math.max( ...ranking.map( ( { share } ) => share ) ) || 1

    return <>
        { /* Roles spelled out: rows laid out as a grid lose them */ }
        <Fit><Table role="table">
            <thead role="rowgroup"><tr role="row"><th role="columnheader">Name</th><th className="trend" role="columnheader">Last 30 days</th><th role="columnheader">Share</th><th role="columnheader">{ text.column }</th></tr></thead>
            <tbody role="rowgroup">{ rows.map( ( { name, id, total, share, trend } ) => <tr role="row" key={ `${ id }-${ name }` }>
                <td role="cell"><div className="name"><Swatch $color={ series_color( id ) } /><span title={ name }>{ name }</span></div></td>
                <td className="trend" role="cell"><Trend color={ series_color( id ) } values={ trend } /></td>
                <td role="cell"><div className="share"><i style={ { background: series_color( id ), width: `${ share / top * 60 }%` } } />{ share_label( share ) }</div></td>
                <td role="cell">{ text.format( total ) }</td>
            </tr> ) }</tbody>
        </Table></Fit>
        { ranking.length > FOLDED && <Button $quiet aria-expanded={ open } onClick={ () => set_open( !open ) } style={ { marginTop: `0.75rem` } } type="button">{ open ? `Show less` : `Show all ${ ranking.length }` }</Button> }
    </>

}
