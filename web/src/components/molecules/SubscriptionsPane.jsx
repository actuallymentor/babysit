import { useEffect, useRef, useState } from 'react'
import { ArrowDown, ArrowUp, GripVertical, Plus, Trash2 } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { SignInSheet } from '../organisms/SignInSheet.jsx'
import { ask_host, confirm } from '../../modules/actions.js'
import { AGENT_NAMES } from '../../modules/format.js'
import { SUBSCRIPTION_AGENTS, launch_pick, left_of, reading_of, removal, reordered, subscription_label, subscription_line } from '../../modules/subscriptions.js'
import { use_model } from '../../modules/triage.js'

const Hint = styled.p`
    color: var(--muted);
    font-size: 0.875rem;
    margin: 0;
`

const Group = styled.section`
    display: grid;
    gap: 0.5rem;

    h4 { font-size: 0.875rem; font-weight: 600; margin: 0; }
    ol { display: grid; gap: 0.375rem; list-style: none; margin: 0; padding: 0; }
`

const Item = styled.li`
    align-items: center;
    background: ${ ( { $over } ) => $over ? `var(--soft)` : `transparent` };
    border: 1px solid var(--line);
    border-radius: 0.5rem;
    display: grid;
    gap: 0 0.5rem;
    grid-template-columns: auto minmax(0, 1fr) auto;
    padding: 0.25rem 0.75rem 0.25rem 0.375rem;

    > svg { color: var(--muted); cursor: grab; height: 1rem; width: 1rem; }
    > p { display: grid; margin: 0; padding: 0.25rem 0; }
    b { font-weight: 600; overflow-wrap: anywhere; }
    small { color: var(--muted); font-size: 0.8125rem; }
    ${ ( { $paused } ) => $paused && `b { color: var(--muted); }` }
`

const Tools = styled.div`
    align-items: center;
    display: flex;
    gap: 0.5rem;

    button { color: var(--muted); }
    /* Its own label is for screen readers: the row already says the name */
    label > span { clip-path: inset(50%); height: 1px; overflow: hidden; position: absolute; white-space: nowrap; width: 1px; }
`

const key_of = rows => JSON.stringify( rows.map( ( { agent, name, paused } ) => [ agent, name, paused ] ) )

/**
 * The host's list, with this page's own changes shown at once: they hold until
 * the host publishes its list again, and fall back when it refuses.
 * @param {Object[]} published - Fleet `subscriptions`
 * @param {Function} report - Told what went wrong, or null once a new change starts
 * @returns {[ Object[], Function ]} Shown rows, and `change( next, request, label )`
 */
const use_rows = ( published, report ) => {

    const [ local, set_local ] = useState( null )
    const open = useRef( 0 )
    const seen = useRef( null )
    const refused = useRef( false )
    const key = key_of( published )
    const latest = useRef( key )
    latest.current = key

    // A newer list from the host, and nothing of ours still on its way
    useEffect( () => {
        if( !open.current ) set_local( null )
    }, [ key ] )

    const change = async ( next, fields, label ) => {
        if( !open.current ) seen.current = latest.current
        open.current += 1
        set_local( next )
        report( null )
        try {
            await ask_host( `subscription`, fields, label )
        } catch ( failure ) {
            refused.current = true
            report( `${ label }: ${ failure.message }` )
        } finally {
            open.current -= 1
            // Done, but its list has not arrived yet: the effect above picks that up
            if( !open.current && ( refused.current || latest.current !== seen.current ) ) {
                refused.current = false
                set_local( null )
            }
        }
    }

    return [ local || published, change ]
}

/**
 * Settings › Subscriptions (admin): each agent's logins in rank order. The
 * first one that is on and has quota left gets the next new thread.
 */
export function SubscriptionsPane() {

    const { fleet, usage, all_sessions } = use_model()
    // Said in here: on a phone this window covers the toasts
    const [ problem, set_problem ] = useState( null )
    const [ rows, change ] = use_rows( fleet.subscriptions, set_problem )
    const said = useRef( null )
    useEffect( () => {
        if( problem ) said.current?.scrollIntoView( { block: `nearest` } )
    }, [ problem ] )
    const [ adding, set_adding ] = useState( false )
    const [ drag, set_drag ] = useState( null )
    const [ over, set_over ] = useState( null )
    const list = useRef( null )

    const of_agent = agent => rows.filter( row => row.agent === agent )

    const move = ( agent, from, to ) => {
        const group = of_agent( agent )
        const next = reordered( group, from, to )
        change( [ ...rows.filter( row => row.agent !== agent ), ...next ], { op: `order`, agent, names: next.map( ( { name } ) => name ) }, `Order ${ AGENT_NAMES[ agent ] }` )
    }

    // The arrow that was pressed can end up disabled at the edge: keep the focus on the row
    const step = ( agent, from, to ) => {
        move( agent, from, to )
        const { name } = of_agent( agent )[ from ]
        requestAnimationFrame( () => {
            const row = [ ...list.current?.querySelectorAll( `[data-subscription]` ) || [] ].find( node => node.dataset.subscription === `${ agent }/${ name }` )
            if( row && !row.contains( document.activeElement ) || document.activeElement?.disabled ) row?.querySelector( `button:not( :disabled )` )?.focus()
        } )
    }

    const drop = ( agent, to ) => {
        const from = drag?.agent === agent ? of_agent( agent ).findIndex( ( { name } ) => name === drag.name ) : -1
        if( from >= 0 && from !== to ) move( agent, from, to )
        set_drag( null )
        set_over( null )
    }

    const pause = ( { agent, name, paused } ) => change(
        rows.map( row => row.agent === agent && row.name === name ? { ...row, paused: !paused } : row ),
        { op: paused ? `unpause` : `pause`, agent, name },
        `${ paused ? `Resume` : `Pause` } ${ subscription_label( name ) }`,
    )

    const remove = async subscription => {
        const { agent, name } = subscription
        const label = `Remove ${ AGENT_NAMES[ agent ] } ${ subscription_label( name ) }`
        const { blocked, text } = removal( subscription, all_sessions )
        if( blocked ) return set_problem( `${ label }: ${ text }` )
        set_problem( null )
        if( !await confirm( { title: `${ label }?`, body: text, action: `Remove`, danger: true } ) ) return
        change( rows.filter( row => row.agent !== agent || row.name !== name ), { op: `remove`, agent, name }, label )
    }

    return <>
        <Hint>A new thread uses the first one that is on and has quota left.</Hint>
        { problem && <div ref={ said }><Notice $error role="alert">{ problem }</Notice></div> }

        <div ref={ list } style={ { display: `contents` } }>
            { SUBSCRIPTION_AGENTS.map( agent => [ agent, of_agent( agent ) ] ).filter( ( [ , group ] ) => group.length ).map( ( [ agent, group ] ) => {
                // Passed over only when known to be low
                const lefts = group.map( subscription => ( { subscription, left: left_of( reading_of( usage, subscription ) ) } ) )
                const first = launch_pick( lefts.filter( ( { subscription } ) => !subscription.paused ), true )?.subscription
                const many = group.length > 1
                return <Group aria-label={ AGENT_NAMES[ agent ] } key={ agent }>
                    <h4>{ AGENT_NAMES[ agent ] }</h4>
                    <ol>
                        { lefts.map( ( { subscription, left }, index ) => {
                            const { name, paused, removable } = subscription
                            const label = subscription_label( name )
                            const line = subscription_line( subscription, { first: many && subscription === first, left } )
                            return <Item
                                $over={ drag?.agent === agent && over === name }
                                $paused={ paused }
                                data-subscription={ `${ agent }/${ name }` }
                                draggable={ many }
                                key={ name }
                                onDragEnd={ () => {
                                    set_drag( null )
                                    set_over( null )
                                } }
                                onDragOver={ event => {
                                    if( drag?.agent !== agent ) return
                                    event.preventDefault()
                                    set_over( name )
                                } }
                                onDragStart={ () => set_drag( { agent, name } ) }
                                onDrop={ () => drop( agent, index ) }
                            >
                                { many ? <GripVertical aria-hidden="true" strokeWidth={ 1.5 } /> : <span /> }
                                <p><b>{ label }</b>{ line && <small>{ line }</small> }</p>
                                <Tools>
                                    { many && <>
                                        <Button $bare $icon aria-label={ `Move ${ label } up` } disabled={ index === 0 } onClick={ () => step( agent, index, index - 1 ) } type="button"><ArrowUp aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                                        <Button $bare $icon aria-label={ `Move ${ label } down` } disabled={ index === group.length - 1 } onClick={ () => step( agent, index, index + 1 ) } type="button"><ArrowDown aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                                    </> }
                                    { removable && <Button $bare $icon aria-label={ `Remove ${ label }` } onClick={ () => remove( subscription ) } type="button"><Trash2 aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
                                    <Switch change={ () => pause( subscription ) } checked={ !paused } label={ `Use ${ AGENT_NAMES[ agent ] } ${ label } for new threads` } />
                                </Tools>
                            </Item>
                        } ) }
                    </ol>
                </Group>
            } ) }
        </div>

        <div><Button onClick={ () => set_adding( true ) } type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } />Add subscription</Button></div>
        { adding && <SignInSheet can_sign_in={ fleet.host_kinds.includes( `signin` ) } close={ () => set_adding( false ) } /> }
    </>
}
