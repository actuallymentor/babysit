import { useState } from 'react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Surface } from '../atoms/Layout.jsx'
import { CopyField } from '../molecules/CopyField.jsx'
import { api } from '../../modules/api.js'
import { forget_invite, invite_token, take_invite } from '../../modules/users.js'

const Page = styled.main`
    align-items: center;
    display: flex;
    justify-content: center;
    min-height: 100dvh;
    padding: 1.5rem 1rem;
`

// Same card as the login page
const Card = styled( Surface ).attrs( { as: `form` } )`
    display: grid;
    gap: 1.25rem;
    max-width: 28rem;
    padding: clamp(1.25rem, 5vw, 2rem);
    width: 100%;

    header { display: grid; gap: 0.25rem; justify-items: start; }
    img { height: 2.5rem; margin-bottom: 0.5rem; width: 2.5rem; }
    h1 { font-size: 1.625rem; margin: 0; }
    p { color: var(--muted); margin: 0; }
    > label { align-items: center; cursor: pointer; display: flex; font-weight: 500; gap: 0.625rem; min-height: 2.75rem; }
    > label input { accent-color: var(--primary); height: 1.125rem; margin: 0; width: 1.125rem; }
    > button { justify-self: stretch; }
`

// Read once per page load, before React renders twice in development: the hash is wiped as it is read
// (this tab keeps it until accepted, so a refresh still works)
let taken = null
const invite_once = () => taken ??= { invite: take_invite() }

// The key survives a refresh beside the invite (see invite_token)
const token_once = () => invite_token()

/**
 * `/invite#<invite>`: a colleague's first visit. This browser makes their key
 * (never the server), shows it once, and only after "I saved it" sends it with
 * the invite. The server stores hashes only and signs the browser in.
 * @param {Object} props
 * @param {Function} props.done - Receives `/api/me` once signed in
 */
export function InvitePage( { done } ) {
    const [ { invite } ] = useState( invite_once )
    const [ token ] = useState( token_once )
    const [ saved, set_saved ] = useState( false )
    const [ error, set_error ] = useState( null )
    const [ sending, set_sending ] = useState( false )

    const accept = async event => {
        event.preventDefault()
        if( !saved || sending ) return
        set_error( null )
        set_sending( true )
        try {
            // The server waits for the host to take it (≤10 s), then sets the cookie
            // It answers like /api/me: `{ role, user }`
            const found = await api( `/api/invite`, { body: JSON.stringify( { invite, token } ), method: `POST`, signal: AbortSignal.timeout( 20_000 ) } )
            forget_invite()
            window.history.replaceState( null, ``, `/` )
            done( found?.role ? found : await api( `/api/me` ) )
        } catch ( failure ) {
            set_error( failure.message )
            set_sending( false )
        }
    }

    if( !invite ) return <Page>
        <Card as="div">
            <header>
                <img alt="" src="/icon.svg" />
                <h1>Babysit</h1>
            </header>
            <Notice $error role="alert">This invite link is incomplete or was already opened. Ask for a new one.</Notice>
            <Button as="a" href="/">Sign in instead</Button>
        </Card>
    </Page>

    return <Page>
        <Card onSubmit={ accept }>
            <header>
                <img alt="" src="/icon.svg" />
                <h1>Welcome to Babysit</h1>
                <p>This is your key. It was made in this browser.</p>
            </header>
            <CopyField autoComplete="new-password" label="Your Babysit key" name="access-key" value={ token } />
            <Notice $warning>Save this in your password manager. It's your key to Babysit; it won't be shown again.</Notice>
            <label><input checked={ saved } onChange={ event => set_saved( event.target.checked ) } type="checkbox" />I saved it</label>
            { error && <Notice $error role="alert">{ error }</Notice> }
            <Button disabled={ !saved || sending } type="submit">{ sending ? `Opening…` : `Open Babysit` }</Button>
        </Card>
    </Page>
}
