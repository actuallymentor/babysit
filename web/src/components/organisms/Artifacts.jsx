import { useEffect, useRef, useState } from 'react'
import { AppWindow, Copy, Download, ExternalLink, Globe, KeyRound, Maximize2, Minimize2, RefreshCw, Send, Trash2 } from 'lucide-react'
import styled from 'styled-components'
import { Badge } from '../atoms/Badge.jsx'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { ArtifactIcon, ArtifactStatus } from '../molecules/ArtifactCard.jsx'
import { EXPIRY, artifact_url, copy_link, delete_artifact, download_url, expires_at, file_url, kind_size, link_with_password, passwords_on, protect_link, public_of, public_url, publicize, remember_wants_password, revoke_link, submit_answers, tab_url, wants_password } from '../../modules/artifacts.js'
import { AGENT_NAMES, ago, day_time, disk_size, duration } from '../../modules/format.js'
import { PASSWORD_LENGTH, make_password } from '../../modules/link_password.js'
import { force_update } from '../../modules/pwa.js'
import { new_request_id } from '../../modules/data.js'
import { retryable, set_ui, toast, use_store, wait_for_result } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'

// The host's MAX_ARTIFACT_ANSWER_BYTES: bigger saves are ignored
const MAX_ANSWER_BYTES = 16 * 1024

// File entries a browser shows inline; anything else is a download
const PREVIEWS = /\.(csv|txt|json|md|png|jpe?g|gif|webp|svg|mp4|webm|mp3)$/i

const since = at => {
    const age = ago( at )
    return age === `now` ? `just now` : age ? `${ age } ago` : ``
}

const until = at => at > Date.now() ? `in ${ duration( at - Date.now() ) }` : `expired`

// ── Shared pieces ───────────────────────────────────────────────────

// One artifact (or link) per row: icon, title over facts, chip, actions
const Rows = styled.ul`
    display: grid;
    gap: 0.5rem;
    list-style: none;
    margin: 0;
    padding: 0;

    > li {
        align-items: center;
        border: 1px solid var(--line);
        border-radius: 0.75rem;
        display: flex;
        flex-wrap: wrap;
        gap: 0.5rem 0.75rem;
        padding: 0.625rem 0.75rem;
    }
    > li > span:first-child { color: var(--primary); display: grid; flex-shrink: 0; place-items: center; }
    > li > span:first-child svg { height: 1.125rem; width: 1.125rem; }
    > li > div:nth-child(2) { display: grid; flex: 1 1 12rem; gap: 0.125rem; min-width: 0; }
    h3 { font-family: 'Nunito Variable', system-ui, sans-serif; font-size: 0.9375rem; font-weight: 600; margin: 0; overflow-wrap: anywhere; }
    small { color: var(--muted); font-size: 0.75rem; }
    > li > div:last-child { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem; justify-content: flex-end; margin-left: auto; }
`

const Empty = styled.p`
    color: var(--muted);
    margin: 0;
`

const IconLink = ( { label, icon: Icon, ...props } ) => <Button $bare $icon aria-label={ label } as="a" title={ label } { ...props }><Icon aria-hidden="true" strokeWidth={ 1.5 } /></Button>

const DangerIcon = styled( Button )`
    color: var(--danger);
`

// ── Artifacts of one thread ─────────────────────────────────────────

/**
 * Everything a thread published, newest first: open in a new tab or the
 * in-app viewer, download, delete.
 * @param {Object} props
 * @param {string} props.thread_id
 */
export function ArtifactsSheet( { thread_id } ) {
    const model = use_model()
    const write = use_store( state => state.role ) === `write`
    const list = model.artifacts
        .filter( artifact => artifact.thread_id === thread_id )
        .sort( ( first, second ) => ( second.created_at || 0 ) - ( first.created_at || 0 ) )

    return <Sheet close={ () => set_ui( { artifacts: null } ) } title="Artifacts" width="40rem">
        { list.length === 0 && <Empty>Nothing published in this thread yet.</Empty> }
        { list.length > 0 && <Rows aria-label="Artifacts">
            { list.map( artifact => <li data-artifact={ artifact.id } key={ artifact.id }>
                <span><ArtifactIcon kind={ artifact.kind } /></span>
                <div>
                    <h3>{ artifact.title }</h3>
                    <small>{ [ kind_size( artifact ), since( artifact.created_at ), !artifact.serving && `thread closed — resume to view` ].filter( Boolean ).join( ` · ` ) }</small>
                </div>
                <ArtifactStatus artifact={ artifact } />
                <div>
                    { artifact.serving && <>
                        { /* Same pair as the stream card: Open is a new tab, Open here the in-app viewer */ }
                        <Button $quiet as="a" href={ tab_url( artifact ) } rel="noopener" target="_blank" title="Open in a new tab">Open</Button>
                        <Button $bare $icon aria-label="Open here" onClick={ () => set_ui( { artifact: artifact.id } ) } title="Open here" type="button"><AppWindow aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                        <IconLink download href={ download_url( artifact ) } icon={ Download } label="Download" />
                    </> }
                    { write && <DangerIcon $bare $icon aria-label="Delete" onClick={ () => delete_artifact( artifact ) } title="Delete" type="button"><Trash2 aria-hidden="true" strokeWidth={ 1.5 } /></DangerIcon> }
                </div>
            </li> ) }
        </Rows> }
    </Sheet>
}

// ── Viewer ──────────────────────────────────────────────────────────

// Chrome + page in one box: full screen takes both, so the label and Submit stay
const Frame = styled.div`
    background: var(--surface);
    display: flex;
    flex: 1;
    flex-direction: column;
    gap: 0.625rem;
    min-height: 0;

    /* Full screen or a tab of its own: no sheet around it, so it brings its own edges */
    &:fullscreen, &[data-own-tab] { padding: 0.75rem; }
    iframe { background: #fff; border: 1px solid var(--line); border-radius: 0.5rem; flex: 1; min-height: 0; width: 100%; }
`

const Bar = styled.div`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 0.75rem;

    > div:first-child { display: grid; flex: 1 1 14rem; min-width: 0; }
    > div:first-child b { display: none; font-size: 1rem; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    ${ Frame }:fullscreen & > div:first-child b, ${ Frame }[data-own-tab] & > div:first-child b { display: block; }
    > div:first-child small { color: var(--muted); font-size: 0.8125rem; }
    > div:last-child { display: flex; flex-wrap: wrap; gap: 0.5rem; }

    /* Phones: icons only, the names stay as tooltips and accessible names */
    @media (max-width: 47.99rem) { button > span, a > span { display: none; } button, a { padding: 0; width: 2rem; } }
`

// The page saved answers: say so and offer Submit, right under the page
const Answers = styled.div`
    align-items: center;
    background: color-mix(in srgb, var(--accent) 10%, var(--surface));
    border: 1px solid color-mix(in srgb, var(--accent) 45%, var(--line));
    border-radius: 0.75rem;
    display: flex;
    gap: 0.75rem;
    justify-content: space-between;
    padding: 0.5rem 0.5rem 0.5rem 1rem;

    > span { font-weight: 600; }
`

const Missing = styled.div`
    align-content: center;
    border: 1px dashed var(--line);
    border-radius: 0.5rem;
    display: grid;
    flex: 1;
    gap: 0.75rem;
    justify-items: center;
    padding: 2rem 1rem;
    text-align: center;

    p { color: var(--muted); margin: 0; }
`

const Tool = ( { label, icon: Icon, ...props } ) => <Button $quiet aria-label={ label } title={ label } { ...props }><Icon aria-hidden="true" strokeWidth={ 1.5 } /><span>{ label }</span></Button>

/**
 * Plain JSON copy of a page's saved state, or null when it is not a small
 * object (the host takes objects up to 16 KiB).
 */
const saved_state = state => {
    if( !state || typeof state !== `object` || Array.isArray( state ) ) return null
    try {
        const json = JSON.stringify( state )
        if( new TextEncoder().encode( json ).length > MAX_ANSWER_BYTES ) return null
        return JSON.parse( json )
    } catch {
        return null
    }
}

/**
 * The trusted frame around an agent's page: who made it, full screen, new
 * tab, download, make public, delete, and Submit once the page saved answers.
 * The page runs sandboxed at an opaque origin (no allow-same-origin): it can
 * only talk to us through `babysit:save` messages from its own window.
 * @param {Object} props
 * @param {Object} props.artifact
 * @param {boolean} [props.own_tab=false] - Fills a tab of its own instead of a sheet
 * @param {Function} [props.on_deleted] - Called once its delete is on the way
 */
function ArtifactFrame( { artifact, own_tab = false, on_deleted } ) {
    const { id: artifact_id } = artifact
    const model = use_model()
    const write = use_store( state => state.role ) === `write`
    const frame_ref = useRef( null )
    const wrap_ref = useRef( null )
    const [ saved, set_saved ] = useState( null )
    const [ full, set_full ] = useState( false )
    const [ stale, set_stale ] = useState( false )
    const serving = Boolean( artifact.serving )

    // Only this frame's own window, only saves, latest wins
    useEffect( () => {
        const receive = event => {
            if( !frame_ref.current || event.source !== frame_ref.current.contentWindow ) return
            if( event.data?.type !== `babysit:save` ) return
            const state = saved_state( event.data.state )
            if( state ) set_saved( state )
            else toast( `The page saved answers Babysit can't send (an object up to 16 KB)`, { error: true } )
        }
        window.addEventListener( `message`, receive )
        return () => window.removeEventListener( `message`, receive )
    }, [] )

    useEffect( () => {
        const follow = () => set_full( Boolean( wrap_ref.current ) && document.fullscreenElement === wrap_ref.current )
        document.addEventListener( `fullscreenchange`, follow )
        return () => document.removeEventListener( `fullscreenchange`, follow )
    }, [] )

    // A service worker from before artifacts would answer /a/ with the app
    // shell. The server's answer is a redirect; an unsandboxed HTML page is the shell
    useEffect( () => {
        if( !serving ) return
        let gone = false
        fetch( `/a/${ artifact_id }/`, { credentials: `same-origin`, redirect: `manual` } )
            .then( response => {
                if( gone || response.type === `opaqueredirect` ) return
                const html = ( response.headers.get( `content-type` ) || `` ).includes( `text/html` )
                const sandboxed = ( response.headers.get( `content-security-policy` ) || `` ).includes( `sandbox` )
                if( response.ok && html && !sandboxed ) set_stale( true )
            } )
            .catch( () => { /* Offline: the frame says so itself */ } )
        return () => {
            gone = true
        }
    }, [ artifact_id, serving ] )

    const toggle_full = () => document.fullscreenElement ? document.exitFullscreen() : wrap_ref.current?.requestFullscreen()
    const remove = async () => {
        if( await delete_artifact( artifact ) ) on_deleted?.()
    }
    // Sent: the bar waits for the page's next save. Cancelled or refused: kept for a retry
    const submit = async () => {
        // A newer save that arrived during the confirm stays
        if( await submit_answers( artifact, saved ) ) set_saved( current => current === saved ? null : current )
    }

    const { link, outdated } = public_of( artifact, model.public_links )
    const preview = artifact.kind !== `file` || PREVIEWS.test( artifact.entry )
    const submitted = artifact.answers === `submitted`
    // A folder without index.html: every file gets its own download
    const many = artifact.kind === `file` && artifact.files.length > 1

    return <>
        { /* data-unsaved: an --ask page not yet submitted, or holding a new save, keeps its answers in its sandboxed frame, which no
             reload can bring back: an update waits until it is submitted or closed (pwa.js can_swap) */ }
        <Frame data-own-tab={ own_tab || undefined } data-unsaved={ write && artifact.ask_id && ( saved || serving && !submitted ) ? true : undefined } ref={ wrap_ref }>
            <Bar>
                <div>
                    <b>{ artifact.title }</b>
                    <small>Made by an AI agent · not reviewed by Babysit</small>
                </div>
                <div>
                    { document.fullscreenEnabled && serving && <Tool icon={ full ? Minimize2 : Maximize2 } label={ full ? `Exit full screen` : `Full screen` } onClick={ toggle_full } type="button" /> }
                    { serving && !own_tab && <Tool as="a" href={ tab_url( artifact ) } icon={ ExternalLink } label="New tab" rel="noopener" target="_blank" /> }
                    { serving && <Tool as="a" download href={ download_url( artifact ) } icon={ Download } label="Download" /> }
                    { write && <Tool icon={ Globe } label={ link && !outdated ? `Public` : `Make public` } onClick={ () => set_ui( { publicize: artifact.id } ) } type="button" /> }
                    { write && <Tool icon={ Trash2 } label="Delete" onClick={ remove } type="button" /> }
                </div>
            </Bar>

            { stale && <Notice $warning>An older Babysit is cached in this browser and shows itself instead of the page. <Button $quiet onClick={ force_update } style={ { marginLeft: `0.5rem` } } type="button"><RefreshCw aria-hidden="true" strokeWidth={ 1.5 } />Reload to update Babysit</Button></Notice> }
            { outdated && write && <Notice>Public copy is older · <Button $quiet onClick={ () => set_ui( { publicize: artifact.id } ) } style={ { marginLeft: `0.25rem` } } type="button">Update public copy</Button></Notice> }

            { !serving && <Missing><p>This thread is closed. Resume it to view.</p></Missing> }
            { serving && preview && <iframe
                ref={ frame_ref }
                referrerPolicy="no-referrer"
                sandbox="allow-scripts allow-forms allow-popups allow-modals allow-downloads"
                src={ artifact_url( artifact ) }
                title={ artifact.title }
            /> }
            { serving && !preview && <Missing>
                <p>{ artifact.entry } · { disk_size( artifact.bytes ) } has no preview.</p>
                <Button as="a" download href={ download_url( artifact ) }><Download aria-hidden="true" strokeWidth={ 1.5 } />Download</Button>
            </Missing> }

            { serving && many && <Files aria-label="Files">
                { artifact.files.map( file => <li key={ file.path }>
                    <code>{ file.path }</code>
                    <span>{ disk_size( file.size ) }</span>
                    <a download href={ file_url( artifact, file.path ) }>Download</a>
                </li> ) }
            </Files> }

            { /* New saves since opening (or since the last submit) offer Submit, or Update once submitted */ }
            { saved && write && artifact.ask_id && <Answers aria-label="Answers ready" role="status">
                <span>{ submitted ? `New answers ready` : `Answers ready` }</span>
                <Button data-submit onClick={ submit } type="button"><Send aria-hidden="true" strokeWidth={ 1.5 } />{ submitted ? `Update answers` : `Submit` }</Button>
            </Answers> }
            { submitted && !( saved && write ) && <Answers aria-label="Answers submitted" role="status"><span>Answers submitted</span></Answers> }
        </Frame>
    </>
}

const Gone = ( { children } ) => <Missing><p>This artifact was deleted, or isn't published yet.</p>{ children }</Missing>

/**
 * The viewer as a sheet over the app.
 * @param {Object} props
 * @param {string} props.artifact_id
 */
export function ArtifactViewer( { artifact_id } ) {
    const model = use_model()
    const artifact = model.artifacts.find( candidate => candidate.id === artifact_id )
    const close = () => set_ui( { artifact: null } )

    return <Sheet close={ close } full title={ artifact?.title || `Artifact` }>
        { artifact ? <ArtifactFrame artifact={ artifact } on_deleted={ close } /> : <Gone /> }
    </Sheet>
}

/**
 * The viewer as a whole browser tab (`/artifact/<id>`): same frame, same
 * Submit, none of the app around it.
 * @param {Object} props
 * @param {string} props.artifact_id
 */
export function ArtifactTab( { artifact_id } ) {
    const model = use_model()
    const fresh = use_store( state => state.artifacts_fresh )
    const artifact = model.artifacts.find( candidate => candidate.id === artifact_id )

    if( artifact ) return <ArtifactFrame artifact={ artifact } own_tab />
    // Not deleted until the host's own list says so (a cached one can predate it)
    // The installed app has no address bar: leave a way out
    return fresh ? <Gone><Button $quiet as="a" href="/">Open Babysit</Button></Gone> : <Missing role="status"><p>Opening…</p></Missing>
}

// ── Make public ─────────────────────────────────────────────────────

const Files = styled.ul`
    border: 1px solid var(--line);
    border-radius: 0.5rem;
    list-style: none;
    margin: 0;
    max-height: 11rem;
    overflow: auto;
    padding: 0.25rem 0;

    li { display: flex; font-size: 0.8125rem; gap: 0.75rem; justify-content: space-between; padding: 0.25rem 0.75rem; }
    li code { flex: 1; overflow-wrap: anywhere; }
    li span { color: var(--muted); flex-shrink: 0; font-variant-numeric: tabular-nums; }
    li a { color: var(--primary); flex-shrink: 0; }
`

const Field = styled.div`
    display: grid;
    gap: 0.375rem;

    > span:first-child { color: var(--muted); font-size: 0.8125rem; font-weight: 600; }
    > small { color: var(--muted); font-size: 0.8125rem; }
    > div { align-items: center; display: flex; flex-wrap: wrap; font-size: 0.9375rem; gap: 0.5rem; }
    > input { background: var(--surface); border: 1px solid var(--line); border-radius: 0.5rem; color: var(--text); font: inherit; font-family: var(--mono, ui-monospace, monospace); min-height: 2.75rem; min-width: 0; padding: 0 0.75rem; width: 100%; }
    > input:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 3px var(--halo); outline: none; }
    > input[aria-invalid='true'] { border-color: var(--danger); }
`

const LinkBox = styled.div`
    align-items: center;
    background: var(--background);
    border: 1px solid var(--line);
    border-radius: 0.5rem;
    display: flex;
    gap: 0.5rem;
    padding: 0.25rem 0.25rem 0.25rem 0.75rem;

    code { flex: 1; font-size: 0.8125rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* A password is read aloud and retyped: all of it, spaces included */
    code[data-shown-password] { overflow-wrap: anywhere; user-select: all; white-space: pre-wrap; }
`

const Actions = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    justify-content: flex-end;
`

// The server's own rule (link_lock.js clean_password)
const good_password = password => {
    const clean = password.normalize( `NFC` ).trim()
    return clean.length >= PASSWORD_LENGTH.min && clean.length <= PASSWORD_LENGTH.max && !/[\u0000-\u001f\u007f]/.test( clean )
}

// Plain text on purpose: you are about to share it, and see it only now
const PasswordInput = ( { change, value, ...props } ) => <input aria-invalid={ !good_password( value ) } aria-label="Password for visitors" autoCapitalize="none" autoComplete="off" data-link-password maxLength={ PASSWORD_LENGTH.max } onChange={ event => change( event.target.value ) } spellCheck={ false } type="text" value={ value } { ...props } />

const RULE = `${ PASSWORD_LENGTH.min } to ${ PASSWORD_LENGTH.max } characters`

/**
 * A live link to hand out, with its password while we still know it.
 * @param {Object} props
 * @param {Object} props.link
 * @param {string} [props.password] - Just set here; never readable again
 */
const ShareLink = ( { link, password } ) => <>
    <LinkBox>
        <code data-public-link>{ public_url( link.public_id ) }</code>
        <Button $quiet onClick={ () => copy_link( public_url( link.public_id ) ) } type="button"><Copy aria-hidden="true" strokeWidth={ 1.5 } />Copy</Button>
    </LinkBox>
    { password && <Field>
        <span>Password</span>
        <LinkBox>
            <code data-shown-password>{ password }</code>
            <Button $quiet onClick={ () => copy_link( password, `Password copied`, { secret: true } ) } type="button"><Copy aria-hidden="true" strokeWidth={ 1.5 } />Copy</Button>
        </LinkBox>
        <small>Shown only now. You can set a new one later.</small>
    </Field> }
</>

/**
 * Put a live link behind a password, or behind a new one.
 * @param {Object} props
 * @param {string} props.public_id
 */
export function LinkPasswordDialog( { public_id } ) {
    const model = use_model()
    const listed = model.public_links.find( candidate => candidate.public_id === public_id )
    const [ password, set_password ] = useState( make_password )
    // idle → sending → done, or back to idle with a problem
    const [ step, set_step ] = useState( `idle` )
    const [ problem, set_problem ] = useState( null )
    // Not while it is on its way: closing would lose a password that still takes effect
    const close = () => step !== `sending` && set_ui( { protect: null } )

    // Mid-change the link can be off the list for a moment: keep the password on screen
    const [ opened ] = useState( listed )
    const link = listed || ( step !== `idle` || problem ? opened : null )

    if( !link ) return <Sheet close={ () => set_ui( { protect: null } ) } title="Link password" width="32rem"><Empty>This public link is gone.</Empty></Sheet>

    const save = async () => {
        if( step === `sending` || !good_password( password ) ) return
        set_step( `sending` )
        set_problem( null )
        try {
            const { request_id } = await protect_link( link, password.trim() )
            const receipt = await wait_for_result( request_id )
            if( receipt?.state === `done` ) return set_step( `done` )
            // The host may still apply it later: keep the password in sight
            set_problem( receipt?.message || `The host has not answered yet. This password may still take effect.` )
        } catch ( error ) {
            set_problem( error.message )
        }
        set_step( `idle` )
    }

    const copy_both = <Button data-copy-both onClick={ () => copy_link( link_with_password( public_id, password.trim() ), `Link and password copied`, { secret: true } ) } type="button"><Copy aria-hidden="true" strokeWidth={ 1.5 } />Copy link + password</Button>

    if( step === `done` ) return <Sheet close={ close } title="Password set" width="32rem">
        <p style={ { margin: 0 } }><b>{ link.title }</b> now needs this password. Earlier visitors do too.</p>
        <ShareLink link={ link } password={ password.trim() } />
        <Actions data-unsaved><Button $quiet onClick={ close } type="button">Done</Button>{ copy_both }</Actions>
    </Sheet>

    return <Sheet close={ close } title={ link.locked ? `Set new password` : `Add password` } width="32rem">
        <p style={ { margin: 0 } }><b>{ link.title }</b></p>
        <Notice>{ link.locked ? `The old password stops working at once, also for people who already opened the page.` : `The link stays the same. People who already opened the page need the password too.` }</Notice>
        <Field>
            <span>Password</span>
            <PasswordInput change={ set_password } data-autofocus disabled={ step === `sending` } onKeyDown={ event => event.key === `Enter` && save() } value={ password } />
            { !good_password( password ) && <small>{ RULE }</small> }
        </Field>
        { problem && <Notice $warning role="alert">{ problem }</Notice> }
        <Actions data-unsaved>
            <Button $quiet disabled={ step === `sending` } onClick={ close } type="button">Cancel</Button>
            <Button data-set-password disabled={ step === `sending` || !good_password( password ) } onClick={ save } type="button"><KeyRound aria-hidden="true" strokeWidth={ 1.5 } />{ step === `sending` ? `Setting…` : `Set password` }</Button>
        </Actions>
    </Sheet>
}

/**
 * Make an artifact public, or refresh its public copy: what gets shared
 * (every file), who made it, for how long. The host freezes exactly the
 * version on screen. Once live, the dialog shows the link.
 * @param {Object} props
 * @param {string} props.artifact_id
 */
export function PublicDialog( { artifact_id } ) {
    const model = use_model()
    const write = use_store( state => state.role ) === `write`
    const artifact = model.artifacts.find( candidate => candidate.id === artifact_id )
    const [ expiry, set_expiry ] = useState( `7d` )
    const [ request_id, set_request_id ] = useState( null )
    // Busy from the click: a second publish would revoke the link the first one made
    const [ sending, set_sending ] = useState( false )
    const [ with_password, set_with_password ] = useState( wants_password )
    const [ password, set_password ] = useState( make_password )
    // The password this dialog sent, and with which request
    const [ sent, set_sent ] = useState( null )
    // Its receipt, kept here: the snapshot only lists recent ones. `late` after a minute without one
    const [ settled, set_settled ] = useState( null )
    const close = () => set_ui( { publicize: null } )

    if( !artifact ) return <Sheet close={ close } title="Make public" width="32rem"><Empty>This artifact was deleted.</Empty></Sheet>

    const { link, outdated } = public_of( artifact, model.public_links )
    // Sent and not refused: wait for the host's copy (the link appears by itself)
    const listed = request_id && model.results.find( result => result.request_id === request_id )
    const receipt = settled?.request_id === request_id && settled.state !== `late` ? settled : listed
    const late = settled?.request_id === request_id && settled.state === `late`
    const failed = receipt?.state === `failed`
    // The receipt, however late, says which link got our password; a link someone else made has another one
    const waiting = Boolean( sent ) && sent.request_id === request_id && ![ `done`, `failed` ].includes( receipt?.state )
    const made = sent && sent.request_id === request_id && receipt?.state === `done` ? receipt.ref?.public_id : null
    const working = Boolean( request_id ) && !failed && ( waiting || !( link && !outdated ) )
    const session = model.sessions.find( candidate => candidate.thread_id === artifact.thread_id )
    const thread = model.rows.find( row => row.thread_id === artifact.thread_id ) || model.history.find( entry => entry.thread_id === artifact.thread_id )
    const agent = session?.agent || artifact.agent

    const can_lock = passwords_on( model.fleet )
    // An update keeps the link's password on the host: nothing to choose
    const keeps_password = Boolean( outdated && link.locked )
    const locking = can_lock && with_password && !keeps_password
    const ready = !locking || good_password( password )

    const send = async () => {
        if( sending || working || !ready ) return
        set_sending( true )
        const secret = locking ? password.trim() : undefined
        const id = secret && new_request_id()
        const watch = () => wait_for_result( id ).then( result => set_settled( { ...result || { state: `late` }, request_id: id } ) )
        try {
            set_sent( secret ? { request_id: id, password: secret } : null )
            set_request_id( id || null )
            const reply = await publicize( artifact, expiry, { password: secret, keep_password: keeps_password, request_id: id } )
            if( secret ) watch()
            set_request_id( reply?.request_id || `queued` )
        } catch ( error ) {
            // No answer is not a no: the link may still come, with this password. The dialog says so
            if( secret && retryable( error ) ) {
                set_settled( { state: `late`, request_id: id } )
                watch()
            } else {
                set_request_id( null )
                toast( error.message, { error: true } )
            }
        } finally {
            set_sending( false )
        }
    }

    // Live and current: the link to share
    if( link && !outdated && !waiting ) return <Sheet close={ close } title="Public link" width="32rem">
        <p style={ { margin: 0 } }><b>{ artifact.title }</b> is public{ link.locked && ` behind a password` } until { day_time( link.expires_at ) }.</p>
        <ShareLink link={ link } password={ made === link.public_id ? sent.password : null } />
        { /* Just published: the link is about to be copied, an update waits until Done */ }
        <Actions data-unsaved>
            { can_lock && write && made !== link.public_id && <Button $quiet data-protect onClick={ () => set_ui( { publicize: null, protect: link.public_id } ) } type="button"><KeyRound aria-hidden="true" strokeWidth={ 1.5 } />{ link.locked ? `Set new password` : `Add password` }</Button> }
            <Button $quiet onClick={ close } type="button">Done</Button>
            { made === link.public_id && <Button data-copy-both onClick={ () => copy_link( link_with_password( link.public_id, sent.password ), `Link and password copied`, { secret: true } ) } type="button"><Copy aria-hidden="true" strokeWidth={ 1.5 } />Copy link + password</Button> }
        </Actions>
    </Sheet>

    // As in LinkPasswordDialog: a password on its way stays on screen
    const hold = sending && locking || waiting && !late
    return <Sheet close={ () => !hold && close() } title={ outdated ? `Update public copy` : `Make public` } width="32rem">
        <p style={ { margin: 0 } }><b>{ artifact.title }</b></p>
        { outdated && <Notice>The public copy is older than this version. Updating replaces it with what you see now.</Notice> }
        <Notice $warning>Anyone with the link{ keeps_password ? ` and its current password` : locking && ` and the password` } can view and download this. It was made by an AI agent — review it first.</Notice>

        <Field>
            <span>Files</span>
            <Files aria-label="Files to share">{ artifact.files.map( file => <li key={ file.path }><code>{ file.path }</code><span>{ disk_size( file.size ) }</span></li> ) }</Files>
            <small>{ artifact.files.length } { artifact.files.length === 1 ? `file` : `files` } · { disk_size( artifact.bytes ) } in total</small>
        </Field>

        { ( agent || thread ) && <Field>
            <span>Made by</span>
            <div>
                { [ AGENT_NAMES[ agent ] || agent, thread?.name && `in ${ thread.name }` ].filter( Boolean ).join( ` ` ) }
                { ( session?.modifiers || [] ).map( mode => <Badge key={ mode }>{ mode }</Badge> ) }
            </div>
        </Field> }

        <Field>
            <span>Link expires after</span>
            <div><Segmented change={ set_expiry } label="Expiry" options={ EXPIRY.map( ( [ key, label ] ) => [ key, label ] ) } value={ expiry } /></div>
            <small data-expires>Until { day_time( expires_at( expiry ) ) }</small>
        </Field>

        { can_lock && !keeps_password && <Field>
            <Switch change={ on => {
                set_with_password( on )
                remember_wants_password( on )
            } } checked={ with_password } disabled={ working || sending } hint="People logged in to Babysit don't need it" label="Password" />
            { with_password && <PasswordInput change={ set_password } onKeyDown={ event => event.key === `Enter` && send() } readOnly={ working || sending } value={ password } /> }
            { with_password && !ready && <small>{ RULE }</small> }
        </Field> }

        { waiting && late && <Notice $warning role="alert">The host has not answered yet. This link and password may still go live: note the password before you close this.</Notice> }

        { /* data-unsaved: the expiry pick and a publish in flight live only here: an update waits (pwa.js can_swap) */ }
        <Actions data-unsaved>
            <Button $quiet disabled={ hold } onClick={ close } type="button">Cancel</Button>
            <Button data-autofocus data-make-public disabled={ working || sending || !ready } onClick={ send } type="button"><Globe aria-hidden="true" strokeWidth={ 1.5 } />{ working || sending ? `Publishing…` : outdated ? `Update public copy` : `Make public` }</Button>
        </Actions>
    </Sheet>
}

// ── Settings → Public links ─────────────────────────────────────────

/** Every live public link: when it was made, when it ends, copy, open, revoke. */
export function PublicLinksPane() {
    const model = use_model()
    const write = use_store( state => state.role ) === `write`
    const can_lock = write && passwords_on( model.fleet )
    const links = [ ...model.public_links ].sort( ( first, second ) => ( second.created_at || 0 ) - ( first.created_at || 0 ) )

    if( !links.length ) return <Empty>No public links. Make one from an artifact's viewer.</Empty>

    return <Rows aria-label="Public links">
        { links.map( link => <li data-public={ link.public_id } key={ link.public_id }>
            <span><ArtifactIcon kind={ link.kind } /></span>
            <div>
                <h3>{ link.title }</h3>
                <small>{ link.locked && `Password · ` }Created { since( link.created_at ) } · expires { until( link.expires_at ) }, { day_time( link.expires_at ) }</small>
            </div>
            <div>
                <Button $quiet onClick={ () => copy_link( public_url( link.public_id ) ) } type="button"><Copy aria-hidden="true" strokeWidth={ 1.5 } />Copy link</Button>
                <IconLink href={ public_url( link.public_id ) } icon={ ExternalLink } label="Open" rel="noopener" target="_blank" />
                { can_lock && <Button $bare $icon aria-label={ link.locked ? `Set new password` : `Add password` } onClick={ () => set_ui( { protect: link.public_id } ) } title={ link.locked ? `Set new password` : `Add password` } type="button"><KeyRound aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
                { write && <DangerIcon $bare $icon aria-label="Revoke" onClick={ () => revoke_link( link ) } title="Revoke" type="button"><Trash2 aria-hidden="true" strokeWidth={ 1.5 } /></DangerIcon> }
            </div>
        </li> ) }
    </Rows>
}
