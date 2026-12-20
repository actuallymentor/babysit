import { useState } from 'react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { host, use_store } from '../../modules/store.js'

const Form = styled.form`
    display: grid;
    gap: 1rem;

    label { display: grid; font-size: 0.875rem; font-weight: 600; gap: 0.375rem; }
    input[type='text'], input[type='password'] {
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
    > button { justify-self: start; }
`

const Hint = styled.p`
    color: var(--muted);
    font-size: 0.875rem;
    margin: 0;

    code { background: var(--soft); border-radius: 0.25rem; color: var(--text); font-size: 0.875em; padding: 0.1em 0.3em; }
`

/**
 * Settings › Logins: paste a Claude `setup-token` under a name. A colleague's
 * becomes their own login; the admin may add it to the host's instead. The
 * token goes to the host once and is never shown again.
 */
export function LoginsPane() {
    const admin = use_store( state => state.me?.admin !== false )
    const [ name, set_name ] = useState( `` )
    const [ token, set_token ] = useState( `` )
    const [ for_host, set_for_host ] = useState( false )
    const [ sending, set_sending ] = useState( false )

    const ready = name.trim() && token.trim() && !sending

    const add = async event => {
        event.preventDefault()
        if( !ready ) return
        set_sending( true )
        try {
            await host( `login_add`, { name: name.trim(), token: token.trim(), ...admin && for_host && { host: true } }, `Add login ${ name.trim() }` )
            set_name( `` )
            set_token( `` )
        } catch {
            // The host() follow-up toasts refusals; the fields stay for a retry
        } finally {
            set_sending( false )
        }
    }

    return <>
        <Hint>Run <code>claude setup-token</code> on your own computer, then paste the token here. Threads you start can then sign in with it.</Hint>
        { !admin && <Notice>Babysit gives you no GitHub credentials. You can push only if the repo's own local .env files hold a GitHub token.</Notice> }
        { /* data-unsaved: a pasted token lives only here, so an update reload waits for it */ }
        <Form data-unsaved={ token ? true : undefined } onSubmit={ add }>
            <label>Name<input autoComplete="off" maxLength={ 40 } onChange={ event => set_name( event.target.value ) } placeholder="work" type="text" value={ name } /></label>
            <label>Token<input autoComplete="off" onChange={ event => set_token( event.target.value ) } placeholder="sk-ant-oat01-…" spellCheck={ false } type="password" value={ token } /></label>
            { admin && <Switch change={ set_for_host } checked={ for_host } hint="Add it to the host's logins, not only yours" label="For the host" /> }
            <Button disabled={ !ready } type="submit">{ sending ? `Adding…` : `Add login` }</Button>
        </Form>
    </>
}
