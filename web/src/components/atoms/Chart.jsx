import styled from 'styled-components'

/** SVG drawn in real pixels; text stays in the app's own type. */
export const ChartSvg = styled.svg`
    display: block;
    overflow: visible;

    text { fill: var(--muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
    line { stroke: var(--line); }
    [role='img'] { outline: none; }
    [role='img']:hover, [role='img']:focus-visible { box-shadow: none; }
    [data-hit]:hover, [data-hit]:focus-visible { fill: var(--halo); }
    [data-cell]:hover, [data-cell]:focus-visible { stroke: var(--text); stroke-width: 1.5; }
`

export const Swatch = styled.i`
    background: ${ ( { $color } ) => $color };
    border-radius: 3px;
    display: inline-block;
    flex-shrink: 0;
    height: 0.6875rem;
    width: 0.6875rem;
`

const LegendRow = styled.div`
    color: var(--muted);
    display: flex;
    flex-wrap: wrap;
    font-size: 0.8125rem;
    gap: 0.25rem 1rem;
    margin-bottom: 0.75rem;

    span { align-items: center; display: inline-flex; gap: 0.375rem; }
`

export const series_color = id => `var(--usage-${ id })`

/** Names beside their colors, in stacking order. */
export function Legend( { series } ) {
    return <LegendRow>{ series.map( ( { id, name } ) => <span key={ id }><Swatch $color={ series_color( id ) } />{ name }</span> ) }</LegendRow>
}

/** Shades from none to most. */
export function HeatLegend() {
    return <LegendRow><span>Less { [ 0, 1, 2, 3, 4, 5 ].map( level => <Swatch $color={ `var(--heat-${ level })` } key={ level } /> ) } More</span></LegendRow>
}

const Details = styled.details`
    font-size: 0.875rem;
    margin-top: 0.75rem;

    summary { color: var(--primary); cursor: pointer; min-height: 2rem; padding: 0.25rem 0; width: fit-content; }
    > div { max-height: 18rem; overflow: auto; }
    table { border-collapse: collapse; font-variant-numeric: tabular-nums; overflow-wrap: normal; }
    th, td { border-bottom: 1px solid var(--line); padding: 0.375rem 0.75rem 0.375rem 0; text-align: left; white-space: nowrap; }
    th { color: var(--muted); font-weight: 600; }
`

/** The chart's exact numbers, folded away. */
export function ChartTable( { head, rows } ) {
    return <Details>
        <summary>Show as table</summary>
        <div tabIndex={ 0 }><table>
            <thead><tr>{ head.map( cell => <th key={ cell }>{ cell }</th> ) }</tr></thead>
            <tbody>{ rows.map( ( [ name, ...cells ] ) => <tr key={ name }><th scope="row">{ name }</th>{ cells.map( ( cell, index ) => <td key={ index }>{ cell }</td> ) }</tr> ) }</tbody>
        </table></div>
    </Details>
}
