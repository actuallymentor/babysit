import { useState } from 'react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { host, toast } from '../../modules/store.js'

const Setting = styled.form`
    display: grid;
    gap: 0.5rem;

    label { display: grid; font-size: 0.875rem; font-weight: 600; gap: 0.375rem; }
    input {
        border: 1px solid var(--border);
        border-radius: 0.5rem;
        font: inherit;
        font-weight: 400;
        min-height: 2.5rem;
        padding: 0 0.75rem;
        transition: border-color 160ms ease, box-shadow 160ms ease;
        width: 100%;
    }
    input:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); outline: 2px solid transparent; }
`

const Row = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
`

const Hint = styled.p`
    color: var(--muted);
    font-size: 0.875rem;
    margin: 0;
`

// Where the value a new session gets comes from
const status_of = ( { set, on_host } ) => set ? `Set here` : on_host ? `Not set here; the host has its own (~/.babysitrc or its environment)` : `Not set`

/**
 * One setting: write-only. The host never publishes a value, only whether it
 * is set; a new value goes to the host once, never through the offline outbox.
 */
function SettingField( { setting } ) {
    const [ value, set_value ] = useState( `` )
    // `Save` or `Clear` while one is in flight
    const [ sending, set_sending ] = useState( null )

    const send = async ( next, what ) => {
        set_sending( what )
        try {
            await host( `setting`, { name: setting.name, ...next && { value: next } }, `${ what } ${ setting.label }`, { queue: false } )
            set_value( `` )
        } catch ( failure ) {
            toast( `${ what } ${ setting.label }: ${ failure.message }`, { error: true } )
        } finally {
            set_sending( null )
        }
    }

    const save = event => {
        event.preventDefault()
        if( value.trim() && !sending ) send( value.trim(), `Save` )
    }

    return <Setting data-unsaved={ value ? true : undefined } onSubmit={ save }>
        <label>{ setting.label }
            <input autoComplete="new-password" onChange={ event => set_value( event.target.value ) } placeholder={ setting.set ? `•••••••• (enter a new one to replace it)` : `Paste the key` } spellCheck={ false } type="password" value={ value } />
        </label>
        <Hint>{ setting.hint ? `${ setting.hint }. ` : `` }{ status_of( setting ) }.</Hint>
        <Row>
            <Button disabled={ !value.trim() || Boolean( sending ) } type="submit">{ sending === `Save` ? `Saving…` : `Save` }</Button>
            { setting.set && <Button $quiet disabled={ Boolean( sending ) } onClick={ () => send( null, `Clear` ) } type="button">{ sending === `Clear` ? `Clearing…` : `Clear` }</Button> }
        </Row>
    </Setting>
}

/**
 * Settings › Babysit (admin): values Babysit itself depends on. They win over
 * the host's ~/.babysitrc and reach every new session, colleagues' included.
 * @param {Object} props
 * @param {Object[]} props.settings - Fleet `settings`: `{ name, label, hint, set, on_host }`
 */
export function BabysitSettingsPane( { settings } ) {
    return <>
        <Hint>Babysit needs these. Saved here, they win over the host's ~/.babysitrc and reach every new session, colleagues' too.</Hint>
        { settings.map( setting => <SettingField key={ setting.name } setting={ setting } /> ) }
    </>
}
