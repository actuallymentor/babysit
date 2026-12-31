import styled from 'styled-components'

/** A row of ring buttons, each a drawing with its name under it. `$narrow`: three in a row, `$columns`: that many. */
export const Rings = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 0.25rem;

    > button {
        /* What follows the name sits at the foot, level across the row */
        align-items: start;
        background: none;
        border: 0;
        border-radius: 0.5rem;
        color: inherit;
        cursor: pointer;
        display: grid;
        flex: 1 0 ${ ( { $narrow, $columns } ) => $columns ? `calc(${ 100 / $columns }% - 0.25rem)` : $narrow ? `30%` : `5.75rem` };
        font: inherit;
        gap: 0.25rem;
        grid-template-rows: auto 1fr;
        justify-items: center;
        min-width: 0;
        padding: 0.375rem 0.125rem;
        text-align: center;
        transition: background 160ms ease;
    }
    > button:hover, > button[aria-pressed='true'], > button[aria-expanded='true'] { background: var(--hover); }
    > button:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }

    svg { aspect-ratio: 1; max-width: 100%; width: 4rem; }
    text { fill: var(--text); font: 700 14px 'Nunito Variable', system-ui, sans-serif; font-variant-numeric: tabular-nums; }
    button > span { display: grid; font-size: 0.8125rem; line-height: 1.3; max-width: 100%; overflow-wrap: anywhere; }
    b { font-weight: 600; }
    small { color: var(--muted); font-size: 0.8125rem; }

    ${ ( { $columns } ) => !$columns && `@media (max-width: 47.99rem) { > button { flex-basis: 30%; } }` }
`

/** The words of the ring pointed at or picked. */
export const RingFacts = styled.p`
    color: var(--muted);
    font-size: 0.8125rem;
    margin: 0;
    overflow-wrap: anywhere;

    b { color: var(--text); font-weight: 600; }
`

const Arc = ( { percent, radius, color } ) => {
    const around = 2 * Math.PI * radius
    const filled = around * Math.min( 100, percent ) / 100
    return <>
        <circle cx="32" cy="32" r={ radius } stroke="var(--line)" />
        { percent > 0 && <circle cx="32" cy="32" r={ radius } stroke={ color } strokeDasharray={ `${ filled } ${ around }` } strokeLinecap="round" transform="rotate(-90 32 32)" /> }
    </>
}

/**
 * One ring, or two inside each other, around a percentage. A drawing only: its button says it in words.
 * @param {Object} props
 * @param {Array<{ percent: number, color: string }|null>} props.arcs - Outer first; null leaves that ring out
 * @param {number|null} props.percent - The number in the middle; null reads as unknown
 */
export const Ring = ( { arcs, percent } ) => <svg aria-hidden="true" fill="none" strokeWidth="5" viewBox="0 0 64 64">
    { arcs.map( ( arc, index ) => arc && <Arc color={ arc.color } key={ index } percent={ arc.percent } radius={ 28 - index * 8 } /> ) }
    <text textAnchor="middle" x="32" y="36.5">{ percent === null ? `–` : `${ Math.round( percent ) }%` }</text>
</svg>
