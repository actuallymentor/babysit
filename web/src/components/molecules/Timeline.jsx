import { useState } from 'react'
import { ChevronDown, CircleDot, MessageCircleQuestion, ServerCog, UserRound } from 'lucide-react'
import styled from 'styled-components'
import { MarkdownMessage } from './MarkdownMessage.jsx'
import { clock } from '../../modules/format.js'

const List = styled.ol`
    display: grid;
    gap: 0;
    list-style: none;
    margin: 0;
    padding: 0;
`

// A thin rail connects the entries, newest at the top
const Entry = styled.li`
    border-left: 1px solid var(--line);
    margin-left: 0.5rem;
    padding: 0 0 0.875rem 1rem;
    position: relative;

    &::before {
        background: ${ ( { $kind } ) => $kind === `tldr` || $kind === `reply` ? `var(--accent)` : `var(--line)` };
        border: 2px solid var(--background);
        border-radius: 999px;
        content: '';
        height: 0.625rem;
        left: -0.375rem;
        position: absolute;
        top: 0.4rem;
        width: 0.625rem;
    }
    &:last-child { border-left-color: transparent; }

    time { color: var(--muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; margin-right: 0.5rem; }
`

const Toggle = styled.button`
    align-items: flex-start;
    background: none;
    border: 0;
    border-radius: 0.5rem;
    color: var(--text);
    cursor: pointer;
    display: flex;
    gap: 0.5rem;
    margin: -0.25rem -0.5rem;
    padding: 0.25rem 0.5rem;
    text-align: left;
    width: calc(100% + 1rem);

    &:hover { background: var(--hover); }
    > span { flex: 1; min-width: 0; }
    > svg { color: var(--muted); flex-shrink: 0; height: 1rem; margin-top: 0.2rem; transform: rotate(-90deg); transition: transform 160ms ease; width: 1rem; }
    &[aria-expanded='true'] > svg { transform: none; }
`

const System = styled.p`
    align-items: center;
    color: var(--muted);
    display: flex;
    font-size: 0.8125rem;
    gap: 0.375rem;
    margin: 0;

    svg { flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
`

const Expanded = styled.div`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.5rem;
    margin-top: 0.5rem;
    padding: 0.75rem 1rem;
`

const More = styled.p`
    color: var(--muted);
    font-size: 0.8125rem;
    margin: 0;
    padding-left: 1.5rem;
`

/**
 * Pair each TL;DR with the reply it summarises: same turn when the host says
 * so, else the newest reply at or before it. Replies no TL;DR covers become
 * entries of their own, so nothing the agent said is lost.
 * @param {Object[]} entries - Thread entries, oldest first
 * @returns {Object[]} Timeline items, newest first
 */
export const timeline_items = entries => {

    const replies = entries.filter( entry => entry.kind === `reply` )
    const claimed = new Set()

    const items = entries.flatMap( entry => {
        if( entry.kind === `tldr` ) {
            const reply = replies.find( candidate => entry.meta.turn_id && candidate.meta.turn_id === entry.meta.turn_id )
                || [ ...replies ].reverse().find( candidate => ( candidate.at || 0 ) <= ( entry.at || 0 ) && !claimed.has( candidate.id ) )
            if( reply ) claimed.add( reply.id )
            return [ { ...entry, reply } ]
        }
        if( [ `event`, `user`, `ask` ].includes( entry.kind ) ) return [ entry ]
        return []
    } )

    const orphans = replies.filter( reply => !claimed.has( reply.id ) ).map( reply => ( { ...reply, reply } ) )

    return [ ...items, ...orphans ].sort( ( first, second ) => ( second.at || 0 ) - ( first.at || 0 ) )

}

const first_line = text => text.split( `\n` ).map( line => line.replace( /^[#>*\-\s`]+/, `` ).trim() ).find( Boolean ) || text

/**
 * TL;DR timeline, newest first. TL;DRs expand to their full reply; lifecycle
 * events, your messages and asks sit inline as small system lines.
 * @param {Object} props
 * @param {Object[]} props.entries - Thread entries
 * @param {boolean} props.truncated - Older entries live only on the host
 */
export function Timeline( { entries, truncated } ) {

    const [ open, set_open ] = useState( {} )
    const [ limit, set_limit ] = useState( 30 )
    const items = timeline_items( entries )

    if( !items.length ) return <More>No timeline yet: TL;DRs appear as turns finish.</More>

    return <>
        <List aria-label="Timeline">
            { items.slice( 0, limit ).map( item => {
                const key = item.id || `${ item.kind }-${ item.at }`
                if( item.kind === `event` ) return <Entry $kind="event" key={ key }><System><ServerCog aria-hidden="true" strokeWidth={ 1.5 } /><time>{ clock( item.at ) }</time>{ item.text }</System></Entry>
                if( item.kind === `user` ) return <Entry $kind="user" key={ key }><System><UserRound aria-hidden="true" strokeWidth={ 1.5 } /><time>{ clock( item.at ) }</time>You: { first_line( item.text ).slice( 0, 160 ) }</System></Entry>
                if( item.kind === `ask` ) return <Entry $kind="ask" key={ key }><System><MessageCircleQuestion aria-hidden="true" strokeWidth={ 1.5 } /><time>{ clock( item.at ) }</time>Asked: { item.text }</System></Entry>

                const expanded = Boolean( open[ key ] )
                const headline = item.kind === `tldr` ? item.text : first_line( item.text )
                return <Entry $kind={ item.kind } key={ key }>
                    { item.reply
                        ? <Toggle aria-expanded={ expanded } onClick={ () => set_open( { ...open, [ key ]: !expanded } ) } type="button">
                            <span><time>{ clock( item.at ) }</time>{ headline }</span>
                            <ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                        </Toggle>
                        : <System><CircleDot aria-hidden="true" strokeWidth={ 1.5 } /><time>{ clock( item.at ) }</time>{ headline }</System> }
                    { expanded && item.reply && <Expanded><MarkdownMessage>{ item.reply.text }</MarkdownMessage></Expanded> }
                </Entry>
            } ) }
        </List>
        { items.length > limit && <More><button onClick={ () => set_limit( limit + 30 ) } style={ { background: `none`, border: 0, color: `var(--primary)`, cursor: `pointer`, padding: 0, textDecoration: `underline` } } type="button">Show older entries</button></More> }
        { truncated && items.length <= limit && <More>More history lives on the host (<code>babysit</code> transcript archive).</More> }
    </>

}
