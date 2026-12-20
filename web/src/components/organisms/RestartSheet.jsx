import { useState } from 'react'
import { RotateCcw, SquarePen } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { LaunchOptions } from '../molecules/LaunchOptions.jsx'
import { launch_ref } from '../../modules/data.js'
import { AGENT_NAMES, shortcut_hint } from '../../modules/format.js'
import { mounts_of, options_of_session, request_fields, summary_of } from '../../modules/launch_options.js'
import { host, set_ui, toast } from '../../modules/store.js'
import { display_name, use_model } from '../../modules/triage.js'

// What a restart cannot change, as quiet tags
const Fixed = styled.div`
    display: grid;
    gap: 0.375rem;
    > span { font-size: 0.875rem; font-weight: 600; }
    > div { display: flex; flex-wrap: wrap; gap: 0.375rem; }
    > div span { background: var(--soft); border-radius: 0.375rem; color: var(--muted); font-size: 0.8125rem; padding: 0.125rem 0.5rem; }
`

// Restart stays in view however long the sheet gets
const Footer = styled.div`
    align-items: center;
    background: var(--surface);
    border-top: 1px solid var(--line);
    bottom: 0;
    display: flex;
    gap: 0.5rem 1rem;
    justify-content: space-between;
    margin: 0 -1.25rem -1.25rem;
    padding: 0.75rem 1.25rem;
    position: sticky;
    z-index: 1;

    > span { color: var(--muted); font-size: 0.875rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    kbd { font: inherit; font-size: 0.75rem; }

    /* Phones have no ⌘ */
    @media (max-width: 47.99rem) { kbd { display: none; } }
`

export const busy_session = session => session.activity !== `idle` || Boolean( session.status )

/**
 * Restart one thread on the current image, keeping the conversation, with its
 * switches open to change first. Prefilled from the session as it runs; agent,
 * clone and runtime are fixed. One `restart` request; Enter restarts.
 * @param {Object} props
 * @param {Object} props.session - Live, normalized session
 */
export function RestartSheet( { session } ) {

    const { fleet, usage } = use_model()
    const [ options, set_options ] = useState( () => options_of_session( session, fleet?.env_groups || [] ) )
    const [ resume_work, set_resume_work ] = useState( false )
    const [ sending, set_sending ] = useState( false )

    const close = () => set_ui( { restart: null } )
    const busy = busy_session( session )
    const accounts = ( usage?.agents || [] ).filter( entry => entry.agent === session.agent && entry.status !== `unauthenticated` )
    const host_runtime = session.modifiers.includes( `host` )
    const name = display_name( session.name, session.title )
    // Sandbox keeps no conversation: nothing to restart into
    const sandbox = session.modifiers.includes( `sandbox` )

    const submit = async event => {
        event.preventDefault()
        if( sending || sandbox || options.ports_invalid ) return
        set_sending( true )
        try {
            await host( `restart`, {
                ...launch_ref( session ),
                ...busy && { force: true },
                ...request_fields( options, { restart: true, offered: mounts_of( fleet ).map( mount => mount.name ) } ),
                ...resume_work && { continue: true },
            }, `Restart ${ name }` )
            toast( `Restarting ${ name }…` )
            close()
        } catch ( error ) {
            toast( `Restart: ${ error.message }`, { error: true } )
        } finally {
            set_sending( false )
        }
    }

    // ⌘/Ctrl+Enter restarts from any field
    const shortcut = event => {
        if( event.key !== `Enter` || !( event.metaKey || event.ctrlKey ) ) return
        event.preventDefault()
        event.currentTarget.requestSubmit()
    }

    if( sandbox ) return <Sheet close={ close } title={ `Restart · ${ name }` } width="32rem">
        <Notice>Sandbox threads keep no conversation, so there is nothing to restart into. Start a new thread in this repo instead.</Notice>
        <Footer>
            <span />
            <Button data-autofocus onClick={ () => set_ui( { restart: null, sheet: { repo_key: session.repo_key } } ) } type="button"><SquarePen aria-hidden="true" strokeWidth={ 1.5 } />New thread here</Button>
        </Footer>
    </Sheet>

    return <Sheet close={ close } title={ `Restart · ${ name }` } width="38rem">
        { /* data-unsaved: its picks live only here, so an update reload waits until it closes (pwa.js can_swap) */ }
        <form data-unsaved onKeyDown={ shortcut } onSubmit={ submit } style={ { display: `grid`, gap: `1.25rem`, gridTemplateColumns: `minmax(0, 1fr)` } }>

            { busy && <Notice $warning>It is { session.status || session.activity }; restarting cuts off the current turn.</Notice> }

            <Fixed>
                <span>Fixed for this conversation</span>
                <div>
                    { session.directory && <span>{ session.directory }</span> }
                    <span>{ AGENT_NAMES[ session.agent ] || session.agent }</span>
                    <span>{ options.clone ? `Clone · regular mode` : `In place` }</span>
                    <span>{ host_runtime ? `Host runtime` : `Container` }</span>
                </div>
            </Fixed>

            <LaunchOptions accounts={ accounts } agent={ session.agent } change={ set_options } env_groups={ fleet?.env_groups || [] } mounts={ mounts_of( fleet ) } options={ options } restart />

            <Switch change={ set_resume_work } checked={ resume_work } hint="Nudge it to finish unfinished work once it is back" label="Continue after restart" />

            <Footer>
                <span>{ summary_of( options, { restart: true } ) } <kbd>· { shortcut_hint( `Enter` ) }</kbd></span>
                <Button data-autofocus disabled={ sending || options.ports_invalid } type="submit"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } />{ sending ? `Restarting…` : busy ? `Restart anyway` : `Restart` }</Button>
            </Footer>
        </form>
    </Sheet>
}
