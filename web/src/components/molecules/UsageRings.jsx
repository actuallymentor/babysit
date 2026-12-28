import { useState } from 'react'
import styled from 'styled-components'
import { usage_rings, usage_tone } from '../../modules/usage.js'

const Rings = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 0.25rem;

    > button {
        background: none;
        border: 0;
        border-radius: 0.5rem;
        color: inherit;
        cursor: pointer;
        display: grid;
        flex: 1 0 ${ ( { $narrow } ) => $narrow ? `30%` : `5.75rem` };
        font: inherit;
        gap: 0.25rem;
        justify-items: center;
        min-width: 0;
        padding: 0.375rem 0.125rem;
        text-align: center;
        transition: background 160ms ease;
    }
    > button:hover, > button[aria-pressed='true'] { background: var(--hover); }
    > button:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }

    svg { height: 4rem; width: 4rem; }
    text { fill: var(--text); font: 700 14px 'Nunito Variable', system-ui, sans-serif; font-variant-numeric: tabular-nums; }
    button > span { display: grid; font-size: 0.8125rem; line-height: 1.3; max-width: 100%; overflow-wrap: anywhere; }
    b { font-weight: 600; }
    small { color: var(--muted); font-size: 0.8125rem; }

    @media (max-width: 47.99rem) { > button { flex-basis: 30%; } }
`

// Two lines of room, so pointing at a ring never moves what is under it
const Key = styled.p`
    color: var(--muted);
    font-size: 0.8125rem;
    margin: 0;
    min-height: 2.5rem;

    b { color: var(--text); font-weight: 600; }
`

const Note = styled.p`
    color: var(--muted);
    font-size: 0.8125rem;
    margin: 0;
    overflow-wrap: anywhere;
`

const Arc = ( { percent, radius } ) => {
    const around = 2 * Math.PI * radius
    const filled = around * Math.min( 100, percent ) / 100
    return <>
        <circle cx="32" cy="32" r={ radius } stroke="var(--line)" />
        { percent > 0 && <circle cx="32" cy="32" r={ radius } stroke={ usage_tone( percent ) } strokeDasharray={ `${ filled } ${ around }` } strokeLinecap="round" transform="rotate(-90 32 32)" /> }
    </>
}

/**
 * Account limits at a glance: outer ring the week, inner ring the 5 hours. Pointing at
 * a ring, or tapping it, says the exact numbers, reset times and credits.
 * @param {Object} props
 * @param {Object} props.usage - Snapshot usage
 * @param {boolean} [props.narrow=false] - Three in a row, for the sidebar's card
 */
export function UsageRings( { usage, narrow = false } ) {

    const { rings, notes } = usage_rings( usage )
    const [ pointed, set_pointed ] = useState( null )
    const [ picked, set_picked ] = useState( null )
    const shown = rings.find( ( { id } ) => id === ( pointed || picked ) )

    return <>
        { rings.length > 0 && <Rings $narrow={ narrow } data-usage-rings>
            { rings.map( ( { id, name, sub, outer, inner, percent, facts } ) => <button
                aria-label={ `${ [ name, sub ].filter( Boolean ).join( ` ` ) }: ${ facts }` }
                aria-pressed={ picked === id }
                key={ id }
                onBlur={ () => set_pointed( null ) }
                onClick={ () => set_picked( picked === id ? null : id ) }
                onFocus={ event => event.target.matches( `:focus-visible` ) && set_pointed( id ) }
                onPointerEnter={ event => event.pointerType !== `touch` && set_pointed( id ) }
                onPointerLeave={ () => set_pointed( null ) }
                type="button"
            >
                <svg aria-hidden="true" fill="none" strokeWidth="5" viewBox="0 0 64 64">
                    { outer !== null && <Arc percent={ outer } radius={ 28 } /> }
                    { inner !== null && <Arc percent={ inner } radius={ 20 } /> }
                    <text textAnchor="middle" x="32" y="36.5">{ Math.round( percent ) }%</text>
                </svg>
                <span><b>{ name }</b>{ sub && <small>{ sub }</small> }</span>
            </button> ) }
        </Rings> }
        { rings.length > 0 && <Key data-usage-key>
            { shown
                ? <><b>{ [ shown.name, shown.sub ].filter( Boolean ).join( ` ` ) }</b> { shown.facts }</>
                : `Outer ring: week. Inner ring: 5 hours. The number is the fuller one.` }
        </Key> }
        { notes.map( note => <Note key={ note }>{ note }</Note> ) }
    </>

}
