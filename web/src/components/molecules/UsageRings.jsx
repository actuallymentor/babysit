import { useState } from 'react'
import { Hourglass } from 'lucide-react'
import styled from 'styled-components'
import { Ring, RingFacts, Rings } from '../atoms/Rings.jsx'
import { resets_soon, use_up_list } from '../../modules/resets.js'
import { use_model } from '../../modules/triage.js'
import { time_left, usage_rings, usage_tone } from '../../modules/usage.js'
import { use_clock } from '../../hooks/use_clock.js'

// Two lines of room, so pointing at a ring never moves what is under it
const Key = styled( RingFacts )`min-height: 2.5rem;`

const Note = RingFacts

// When the week resets; tinted when it is worth using up before
const Reset = styled.em`
    align-items: center;
    border-radius: 999px;
    color: var(--muted);
    display: inline-flex;
    font-size: 0.8125rem;
    font-style: normal;
    gap: 0.2rem;
    line-height: 1.3;
    white-space: nowrap;

    &[data-soon] { padding: 0 0.4rem; background: var(--soft); color: var(--primary); font-weight: 700; }
    && svg { flex-shrink: 0; height: 0.8125rem; width: 0.8125rem; }
    i { font-style: normal; }

    /* Small phones: three labels side by side need the room */
    @media (max-width: 24rem) {
        font-size: 0.75rem;
        &[data-soon] { padding: 0 0.25rem; }
        i { display: none; }
    }
`

const arc = percent => percent === null ? null : { percent, color: usage_tone( percent ) }

/**
 * Account limits at a glance: outer ring the week, inner ring the 5 hours, and
 * below when the week resets, with an hourglass when much of it is left by then. Pointing at
 * a ring, or tapping it, says the exact numbers, reset times and credits.
 * @param {Object} props
 * @param {Object} props.usage - Snapshot usage
 * @param {boolean} [props.narrow=false] - Three in a row, for the sidebar's card
 */
export function UsageRings( { usage, narrow = false } ) {

    const now = use_clock( at => Math.floor( at / 60_000 ) ) * 60_000
    const { rings, notes } = usage_rings( usage )
    // The hourglass and the board's bar follow one rule
    const { fleet } = use_model()
    const usable = use_up_list( { fleet, usage, now } ).map( ( { key } ) => key )
    const [ pointed, set_pointed ] = useState( null )
    const [ picked, set_picked ] = useState( null )
    const shown = rings.find( ( { id } ) => id === ( pointed || picked ) )

    return <>
        { rings.length > 0 && <Rings $narrow={ narrow } data-usage-rings>
            { rings.map( ring => {
                const { id, name, sub, outer, inner, percent, resets_at, facts } = ring
                const left = resets_at && time_left( resets_at, now )
                const soon = ring.logins.some( login => usable.includes( login ) ) && resets_soon( ring, now )
                return <button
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
                    <Ring arcs={ [ arc( outer ), arc( inner ) ] } percent={ percent } />
                    <span><b>{ name }</b>{ sub && <small>{ sub }</small> }</span>
                    { left && <Reset data-soon={ soon || undefined }>{ soon && <Hourglass aria-hidden="true" strokeWidth={ 1.75 } /> }<span>resets <i>in </i>{ left }</span></Reset> }
                </button>
            } ) }
        </Rings> }
        { rings.length > 0 && <Key data-usage-key>
            { shown
                ? <><b>{ [ shown.name, shown.sub ].filter( Boolean ).join( ` ` ) }</b> { shown.facts }</>
                : `Outer ring: week. Inner ring: 5 hours. The number is the fuller one, the reset is the week’s.` }
        </Key> }
        { notes.map( note => <Note key={ note }>{ note }</Note> ) }
    </>

}
