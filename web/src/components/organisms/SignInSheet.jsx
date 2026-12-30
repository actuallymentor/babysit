import { useEffect, useRef, useState } from 'react'
import { ExternalLink } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { CopyField } from '../molecules/CopyField.jsx'
import { ask_host } from '../../modules/actions.js'
import { AGENT_NAMES } from '../../modules/format.js'
import { host, toast } from '../../modules/store.js'
import { SUBSCRIPTION_AGENTS, name_problem } from '../../modules/subscriptions.js'

// The host starts a container before it has a link
const START_MS = 5 * 60_000
const CODE_MS = 2 * 60_000
// The host answers once it is over, or after some 25 s
const CHECK_MS = 60_000
const CHECK_EVERY_MS = 1_000

const Form = styled.form`
    display: grid;
    gap: 1rem;

    label, fieldset { display: grid; font-size: 0.875rem; font-weight: 600; gap: 0.375rem; }
    fieldset { border: 0; justify-items: start; margin: 0; min-width: 0; padding: 0; }
    legend { margin-bottom: 0.375rem; padding: 0; }
    label > input {
        border: 1px solid var(--border);
        border-radius: 0.5rem;
        font: inherit;
        font-size: 1rem;
        font-weight: 400;
        min-height: 2.5rem;
        padding: 0 0.75rem;
        transition: border-color 160ms ease, box-shadow 160ms ease;
        width: 100%;
    }
    label > input:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); outline: 2px solid transparent; }
    label > input[aria-invalid='true'] { border-color: var(--danger); }
    p { color: var(--muted); font-size: 0.875rem; margin: 0; }
`

const Actions = styled.div`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
`

// What each provider's page asks for
const STEPS = {
    codex: `Open the page, sign in, and enter this code. Device code login must be on in your ChatGPT security settings.`,
    claude: `Open the page and sign in. It then shows a code; paste it here.`,
    antigravity: `Open the page and sign in with Google. It then shows a code; paste it here.`,
}

const Link = ( { url } ) => /^https:\/\//.test( url || `` )
    ? <Actions><Button as="a" href={ url } rel="noreferrer" target="_blank"><ExternalLink aria-hidden="true" strokeWidth={ 1.5 } />Open sign-in page</Button></Actions>
    : <Notice $error>The host sent no usable link. Close this and try again.</Notice>

/**
 * Add a subscription: pick agent and name, then sign in on the provider's own
 * page. The host runs the agent's sign-in; links, codes and tokens live in this
 * sheet only and go straight to the host, never through the offline outbox.
 * @param {Object} props
 * @param {Function} props.close - Close the sheet
 * @param {boolean} props.can_sign_in - The host can run a sign-in (`signin` kind); else Claude tokens only
 */
export function SignInSheet( { close, can_sign_in } ) {

    const [ agent, set_agent ] = useState( `claude` )
    const [ name, set_name ] = useState( `` )
    const [ pasting, set_pasting ] = useState( !can_sign_in )
    const [ token, set_token ] = useState( `` )
    const [ code, set_code ] = useState( `` )
    // The running sign-in: `{ id, url, code, needs_code }`
    const [ signin, set_signin ] = useState( null )
    // The host took the pasted code and is still working on it
    const [ sent, set_sent ] = useState( false )
    // `start`, `code` or `token` while the host works on it
    const [ busy, set_busy ] = useState( null )
    const [ error, set_error ] = useState( null )

    // The sign-in to cancel when the sheet goes; `gone` also catches a link that arrives later
    const running = useRef( { id: null, gone: false } )
    const cancel = id => host( `signin`, { op: `cancel`, id }, `Cancel sign-in`, { queue: false, follow: false } ).catch( () => {} )
    useEffect( () => {
        const here = running.current
        here.gone = false
        return () => {
            here.gone = true
            if( here.id ) cancel( here.id )
            here.id = null
        }
    }, [] )

    const wanted = name.trim()
    const problem = wanted ? name_problem( wanted, agent ) : null
    const label = `${ AGENT_NAMES[ agent ] } ${ wanted }`

    const finish = message => {
        running.current.id = null
        toast( message || `Added ${ label }` )
        close()
    }

    // Back to the form: the host dropped this sign-in, or never started it
    const fail = message => {
        running.current.id = null
        set_signin( null )
        set_code( `` )
        set_sent( false )
        set_error( message )
    }

    // What the host says about the running sign-in: over, failed, or still waiting
    const settle = ( { ref, message } ) => {
        if( running.current.gone ) return
        if( ref?.state === `done` ) finish( ref.message || message )
        if( ref?.state === `failed` ) fail( ref.message || message || `The sign-in failed` )
    }

    const run = async ( what, work ) => {
        set_busy( what )
        set_error( null )
        try {
            await work()
        } catch ( failure ) {
            if( !running.current.gone ) set_error( failure.message )
        } finally {
            if( !running.current.gone ) set_busy( null )
        }
    }

    const start = () => run( `start`, async () => {
        const { ref } = await ask_host( `signin`, { op: `start`, agent, name: wanted }, `Sign in ${ label }`, START_MS )
        // Closed while the container came up
        if( running.current.gone ) return ref?.id && cancel( ref.id )
        running.current.id = ref.id
        set_signin( ref )
    } )

    const send_code = () => run( `code`, async () => {
        try {
            const result = await ask_host( `signin`, { op: `code`, id: signin.id, code: code.trim() }, `Sign in ${ label }`, CODE_MS )
            if( result.ref?.state === `waiting` && !running.current.gone ) set_sent( true )
            settle( result )
        } catch ( failure ) {
            if( running.current.gone ) return
            // No answer yet: the host may have the code, so ask how it ended
            if( failure.refused ) fail( failure.message )
            else set_sent( true )
        }
    } )

    const save_token = () => run( `token`, async () => {
        const { message } = await ask_host( `login_add`, { name: wanted, token: token.trim() }, `Add ${ label }` )
        if( !running.current.gone ) finish( message )
    } )

    // Nothing left to type (Codex, or the code is in): ask the host until it is over
    const waiting_for = signin && ( sent || !signin.needs_code ) && !busy ? signin.id : null
    useEffect( () => {
        if( !waiting_for ) return
        let timer = null
        let live = true
        const check = async () => {
            try {
                const result = await ask_host( `signin`, { op: `check`, id: waiting_for }, `Sign in ${ label }`, CHECK_MS )
                if( live ) settle( result )
            } catch ( failure ) {
                // Offline or slow: ask again. A refusal means the host no longer has it
                if( live && failure.refused ) fail( failure.message )
            }
            if( live ) timer = setTimeout( check, CHECK_EVERY_MS )
        }
        timer = setTimeout( check, CHECK_EVERY_MS )
        return () => {
            live = false
            clearTimeout( timer )
        }
    }, [ waiting_for ] )

    const token_form = agent === `claude` && pasting
    const ready = wanted && !problem && !busy && ( token_form ? token.trim() : can_sign_in )

    const submit = event => {
        event.preventDefault()
        if( signin ) return code.trim() && !busy && !sent && send_code()
        if( ready ) token_form ? save_token() : start()
    }

    const pick_agent = value => {
        set_agent( value )
        set_error( null )
    }

    return <Sheet close={ close } title={ signin ? `Sign in to ${ AGENT_NAMES[ agent ] }` : `Add subscription` } width="28rem">
        { /* data-unsaved: an update reload would lose the sign-in */ }
        <Form data-unsaved={ busy || signin || token ? true : undefined } onSubmit={ submit }>

            { !signin && <>
                { can_sign_in && <fieldset disabled={ Boolean( busy ) }>
                    <legend>Agent</legend>
                    <Segmented change={ pick_agent } label="Agent" options={ SUBSCRIPTION_AGENTS.map( key => [ key, AGENT_NAMES[ key ] ] ) } value={ agent } />
                </fieldset> }
                <label>Name
                    <input aria-invalid={ Boolean( problem ) } autoCapitalize="none" autoComplete="off" data-autofocus disabled={ Boolean( busy ) } maxLength={ 32 } onChange={ event => set_name( event.target.value ) } placeholder="work" spellCheck={ false } type="text" value={ name } />
                </label>
                { problem
                    ? <Notice $error role="alert">{ problem }</Notice>
                    : <p>The name of one you already have signs that one in again.</p> }
                { token_form && <label><span>Token from <code>claude setup-token</code></span>
                    <input autoComplete="off" disabled={ Boolean( busy ) } onChange={ event => set_token( event.target.value ) } placeholder="sk-ant-oat01-…" spellCheck={ false } type="password" value={ token } />
                </label> }
                { busy === `start` && <p role="status">Starting the sign-in on the host. This can take a minute.</p> }
            </> }

            { signin && <>
                <p>{ STEPS[ agent ] }</p>
                <Link url={ signin.url } />
                { signin.code && <CopyField label="Code" value={ signin.code } /> }
                { signin.needs_code
                    ? <label>Code from the page
                        <input autoCapitalize="none" autoComplete="off" disabled={ Boolean( busy ) || sent } onChange={ event => set_code( event.target.value ) } spellCheck={ false } type="text" value={ code } />
                    </label>
                    : <p role="status">Waiting for you to finish there…</p> }
            </> }

            { error && <Notice $error role="alert">{ error }</Notice> }

            <Actions>
                { !signin && <Button disabled={ !ready } type="submit">{ token_form ? busy ? `Adding…` : `Add` : busy ? `Starting…` : `Sign in` }</Button> }
                { signin?.needs_code && <Button disabled={ !code.trim() || Boolean( busy ) || sent } type="submit">{ busy || sent ? `Checking…` : `Finish` }</Button> }
                <Button $quiet onClick={ close } type="button">Cancel</Button>
                { !signin && can_sign_in && agent === `claude` && <Button $bare disabled={ Boolean( busy ) } onClick={ () => set_pasting( !pasting ) } type="button">{ pasting ? `Sign in instead` : `Paste a token instead` }</Button> }
            </Actions>

        </Form>
    </Sheet>

}
