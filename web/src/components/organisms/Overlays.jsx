import { useEffect, useRef, useState } from 'react'
import { useLocation, useNavigate } from 'react-router-dom'
import { ArrowDown, ArrowLeft, ArrowRight, ArrowUp, Check, CircleAlert, CircleCheck, CircleDashed, CornerDownLeft, Delete, Keyboard, Plus, StickyNote, TextCursorInput, TriangleAlert, X } from 'lucide-react'
import styled from 'styled-components'
import { use_voice_failures } from '../molecules/VoiceMessage.jsx'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { ImageSheet } from '../molecules/MessageImages.jsx'
import { MenuItems } from '../molecules/Popover.jsx'
import { NoteText } from '../molecules/NoteText.jsx'
import { thread_menu } from '../molecules/thread_menu.js'
import { Palette } from './Palette.jsx'
import { SnoozeSheet } from './SnoozeSheet.jsx'
import { LogoSheet } from './LogoSheet.jsx'
import { LoopMoveSheet } from './LoopMove.jsx'
import { later } from '../../later.jsx'
import { LABEL_PALETTE, drop_typing, move_account, set_notify, toggle_label, type_keys } from '../../modules/actions.js'
import { can } from '../../modules/data.js'
import { close_look } from '../../modules/close_check.js'
import { note_cap } from '../../modules/notes.js'
import { dismiss_toast, set_ui, use_store, watch_session } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { accepts_keys, key_of, text_batches } from '../../modules/terminal_keys.js'
import { use_remembered_open } from '../../hooks/use_section_open.js'
import { use_desktop } from '../../hooks/use_media.js'
import { use_draft } from '../../hooks/use_draft.js'
import { MAC } from '../../modules/format.js'

const [ ArtifactViewer, ArtifactsSheet, LinkPasswordDialog, PublicDialog ] = [ `ArtifactViewer`, `ArtifactsSheet`, `LinkPasswordDialog`, `PublicDialog` ].map( name => later( `artifacts`, name ) )
const [ DiskSheet, ForkSheet, NewThreadSheet, GroupMessageSheet, PromptsSheet, RestartSheet ] = [ `DiskSheet`, `ForkSheet`, `NewThreadSheet`, `GroupMessageSheet`, `PromptsSheet`, `RestartSheet` ].map( name => later( `sheets`, name ) )

const sheet_keys = new WeakMap()
let sheets_opened = 0
const key_of_sheet = sheet => {
    if( !sheet_keys.has( sheet ) ) sheet_keys.set( sheet, ++sheets_opened )
    return sheet_keys.get( sheet )
}

// ── Toasts ──────────────────────────────────────────────────────────

// Top-center: clear of the composer and the mobile tab bar
const ToastStack = styled.div`
    display: grid;
    gap: 0.5rem;
    left: 50%;
    max-width: calc(100vw - 2rem);
    pointer-events: none;
    position: fixed;
    /* An iPhone's keyboard pushes the page up: stay on the part that shows */
    top: calc(var(--pan, 0px) + max(1rem, env(safe-area-inset-top)));
    transform: translateX(-50%);
    width: 26rem;
    z-index: 60;

    > div { align-items: center; background: var(--text); border-radius: 0.75rem; box-shadow: 0 8px 24px rgb(0 0 0 / 22%); color: var(--background); display: flex; font-size: 0.875rem; gap: 0.5rem; padding: 0.5rem 0.5rem 0.5rem 1rem; pointer-events: auto; }
    > div[data-error='true'] { background: var(--danger-bg); color: var(--danger); border: 1px solid var(--danger); }
    > div span { flex: 1; }
    button { color: inherit; }
`

function Toasts() {
    const toasts = use_store( state => state.toasts )
    return <ToastStack aria-live="polite" role="status">
        { toasts.map( toast => <div data-error={ toast.error } key={ toast.id } role={ toast.error ? `alert` : undefined }>
            <span>{ toast.text }</span>
            <Button $bare $icon aria-label="Dismiss" onClick={ () => dismiss_toast( toast.id ) } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </div> ) }
    </ToastStack>
}

// ── Confirm ─────────────────────────────────────────────────────────

const Actions = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;
    justify-content: flex-end;
`

const DangerButton = styled( Button )`
    background: var(--danger);
    border-color: var(--danger);
    color: var(--background);
`

const NoteField = styled.label`
    display: grid;
    gap: 0.375rem;

    > span { color: var(--muted); font-size: 0.8125rem; font-weight: 600; }
    textarea { background: var(--background); border: 1px solid var(--line); border-radius: 0.5rem; color: var(--text); font: inherit; min-height: 4.5rem; padding: 0.5rem 0.625rem; resize: vertical; }
    textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); outline: none; }
`

// What a confirm is about to send, verbatim: label + text per prompt
const Prompts = styled.ol`
    display: grid;
    gap: 0.5rem;
    list-style: none;
    margin: 0;
    max-height: 40vh;
    overflow-y: auto;
    padding: 0;

    small { color: var(--muted); display: block; font-size: 0.75rem; font-weight: 600; margin-bottom: 0.125rem; }
    p { background: var(--background); border: 1px solid var(--line); border-radius: 0.5rem; margin: 0; overflow-wrap: anywhere; padding: 0.5rem 0.625rem; white-space: pre-wrap; }
`

// The exact payload a confirm sends (artifact answers): text, scrollable
const Code = styled.pre`
    background: var(--background);
    border: 1px solid var(--line);
    border-radius: 0.5rem;
    font-family: ui-monospace, 'SF Mono', Menlo, monospace;
    font-size: 0.8125rem;
    margin: 0;
    max-height: 16rem;
    overflow: auto;
    padding: 0.625rem 0.75rem;
    white-space: pre-wrap;
    word-break: break-word;
`

// Safe to close?: a tinted box with the verdict and its reasons
const Verdict = styled.div`
    background: color-mix(in srgb, ${ ( { $tone } ) => $tone } 12%, transparent);
    border-radius: 0.5rem;
    color: ${ ( { $tone } ) => $tone };
    display: grid;
    gap: 0.25rem 0.625rem;
    grid-template-columns: 1.25rem 1fr;
    padding: 0.625rem 0.75rem;

    svg { height: 1.25rem; margin-top: 0.0625rem; width: 1.25rem; }
    strong { color: var(--text); }
    ul { color: var(--text); grid-column: 2; margin: 0; padding-left: 1rem; }
    small { color: var(--muted); grid-column: 2; }
`

const VERDICT_ICONS = { safe: CircleCheck, unsure: TriangleAlert, unsafe: CircleAlert, unchecked: CircleDashed }

/** Live while the dialog is open: a check that lands (or a turn that clears it) shows at once. */
function CloseVerdict( { session_id } ) {
    const session = use_model().sessions.find( entry => entry.session_id === session_id ) || null
    const look = close_look( session )
    if( !look ) return null
    const Icon = VERDICT_ICONS[ look.tone ]
    return <Verdict $tone={ look.color } aria-live="polite" data-close-check={ look.tone } role="status">
        <Icon aria-hidden="true" strokeWidth={ 1.75 } />
        <strong>{ look.label }</strong>
        { look.reasons.length > 0 && <ul>{ look.reasons.map( reason => <li key={ reason }>{ reason }</li> ) }</ul> }
        { /* A clone outlives Close until prune; Archive keeps it for good */ }
        { look.tone === `unsafe` && session?.launch?.clone && <small>Archive instead keeps the clone and its files.</small> }
    </Verdict>
}

/**
 * Yes/no sheet. `confirm.close_check` (a session id) leads with its live safe-to-close verdict. `confirm.code` shows a preformatted block (what gets sent).
 * With `confirm.note` (a string, maybe empty) it also offers a
 * "Note to self" field and resolves `{ note }` on confirm instead of `true`.
 * `confirm.other` adds a second choice between Cancel and the action, resolving `other`.
 * `confirm.anchor` (the button that asked) opens it there as a dropdown on desktop.
 * `confirm.prompts` (`[{ label, text }]`) shows what will be sent, verbatim.
 */
function Confirm( { confirm } ) {
    // Phones keep the bottom sheet: it is by the thumb already
    const anchor = use_desktop() ? confirm.anchor : null
    const with_note = typeof confirm.note === `string`
    const [ note, set_note ] = useState( confirm.note || `` )
    // The host's cap: an existing longer note loads as is, a changed one over the cap can't archive yet
    const cap = note_cap( use_model().fleet, use_store( state => state.received_at > 0 ) )
    const too_long = with_note && note !== confirm.note && note.trim().length > cap
    const finish = answer => {
        set_ui( { confirm: null } )
        confirm.resolve( answer && with_note ? { note } : answer )
    }
    // Back leaves the page the dropdown asks about, and it has no title to say so: never confirm from elsewhere
    const finish_ref = useRef( finish )
    finish_ref.current = finish
    useEffect( () => {
        if( !confirm.anchor ) return
        const leave = () => finish_ref.current( false )
        window.addEventListener( `popstate`, leave )
        return () => window.removeEventListener( `popstate`, leave )
    }, [ confirm ] )

    const Primary = confirm.danger ? DangerButton : Button
    const buttons = <Actions>
        <Button $quiet onClick={ () => finish( false ) } type="button">Cancel</Button>
        { confirm.other && <Button $quiet data-confirm-other onClick={ () => finish( `other` ) } type="button">{ confirm.other }</Button> }
        <Primary data-autofocus data-confirm disabled={ too_long } onClick={ () => finish( true ) } type="button">{ confirm.action }</Primary>
    </Actions>

    return <Sheet anchor={ anchor } close={ () => finish( false ) } title={ confirm.title } width="26rem">
        { /* A dropdown leads with its buttons: right by the mouse that opened it */ }
        { anchor && buttons }
        { confirm.close_check && <CloseVerdict session_id={ confirm.close_check } /> }
        { confirm.body && <p style={ { margin: 0 } }>{ confirm.body }</p> }
        { confirm.prompts?.length > 0 && <Prompts aria-label="Prompts to send">
            { confirm.prompts.map( ( prompt, index ) => <li key={ index }><small>{ prompt.label }</small><p>{ prompt.text }</p></li> ) }
        </Prompts> }
        { confirm.code && <Code aria-label="Exact payload" data-code>{ confirm.code }</Code> }
        { with_note && <NoteField>
            <span>Note to self (optional, only you see it)</span>
            <textarea data-note maxLength={ cap } onChange={ event => set_note( event.target.value ) } onKeyDown={ event => {
                if( event.key === `Enter` && ( event.metaKey || event.ctrlKey ) ) {
                    event.preventDefault()
                    if( !too_long ) finish( true )
                }
            } } placeholder="What still needs doing?" value={ note } />
            { too_long && <small role="alert">Notes on this host hold { cap } characters; shorten it to archive.</small> }
        </NoteField> }
        { !anchor && buttons }
    </Sheet>
}

// ── Labels ──────────────────────────────────────────────────────────

const Choices = styled.div`
    display: grid;
    gap: 0.25rem;

    button { align-items: center; background: none; border: 0; border-radius: 0.5rem; color: var(--text); cursor: pointer; display: flex; gap: 0.625rem; min-height: 2.75rem; padding: 0 0.5rem; text-align: left; }
    button:hover { background: var(--hover); }
    button > i { border-radius: 999px; height: 0.75rem; width: 0.75rem; }
    button > span { flex: 1; }
    button svg { color: var(--primary); height: 1rem; width: 1rem; }
    small { color: var(--muted); display: block; font-size: 0.8125rem; }
`

const Inline = styled.form`
    display: flex;
    gap: 0.5rem;

    input { border: 1px solid var(--border); border-radius: 0.5rem; flex: 1; min-height: 2.25rem; min-width: 0; padding: 0 0.75rem; }
`

function Labels( { thread_id } ) {
    const { prefs } = use_model()
    const [ value, set_value ] = use_draft( `label:${ thread_id }`, `` )
    const current = prefs.labels[ thread_id ] || []
    const known = [ ...new Set( [ ...Object.keys( prefs.label_colors ), ...Object.values( prefs.labels ).flat() ] ) ]

    const add = event => {
        event.preventDefault()
        const label = value.trim().slice( 0, 32 )
        if( label && !current.includes( label ) ) toggle_label( thread_id, label )
        set_value( `` )
    }

    return <Sheet close={ () => set_ui( { labels: null } ) } title="Labels" width="24rem">
        <Choices role="group" aria-label="Labels">
            { known.length === 0 && <small>No labels yet. Add one below; it syncs to every device.</small> }
            { known.map( ( label, index ) => <button aria-pressed={ current.includes( label ) } key={ label } onClick={ () => toggle_label( thread_id, label ) } type="button">
                <i style={ { background: prefs.label_colors[ label ] || LABEL_PALETTE[ index % LABEL_PALETTE.length ] } } />
                <span>{ label }</span>
                { current.includes( label ) && <Check aria-hidden="true" strokeWidth={ 1.5 } /> }
            </button> ) }
        </Choices>
        <Inline onSubmit={ add }>
            <input aria-label="New label" maxLength={ 32 } onChange={ event => set_value( event.target.value ) } placeholder="New label" value={ value } />
            <Button disabled={ !value.trim() } type="submit"><Plus aria-hidden="true" strokeWidth={ 1.5 } />Add</Button>
        </Inline>
    </Sheet>
}

// ── Notify level ────────────────────────────────────────────────────

const LEVELS = [
    [ `needs`, `Needs me`, `Shows in Needs you when it asks, is stuck, blocked, finished or dry (default)` ],
    [ `turn`, `Every turn`, `Also every finished turn, even with background work running` ],
    [ `mute`, `Muted`, `Never in Needs you; still listed` ],
]

function Notify( { thread_id } ) {
    const { prefs } = use_model()
    const level = prefs.notify[ thread_id ] || `needs`
    return <Sheet close={ () => set_ui( { notify: null } ) } title="Notify level" width="26rem">
        <Choices role="radiogroup">
            { LEVELS.map( ( [ value, label, hint ] ) => <button aria-checked={ level === value } key={ value } onClick={ () => {
                set_notify( thread_id, value )
                set_ui( { notify: null } )
            } } role="radio" type="button">
                <span>{ label }<small>{ hint }</small></span>
                { level === value && <Check aria-hidden="true" strokeWidth={ 1.5 } /> }
            </button> ) }
        </Choices>
    </Sheet>
}

// ── Move account ────────────────────────────────────────────────────

function Account( { session } ) {
    const { usage } = use_model()
    const accounts = ( usage?.agents || [] ).filter( entry => entry.agent === session.agent && entry.account )
    return <Sheet close={ () => set_ui( { account: null } ) } title={ `Move ${ session.name }` } width="26rem">
        { accounts.length === 0 && <Notice>No other { session.agent } accounts are known on the host.</Notice> }
        <Choices role="radiogroup">
            { accounts.map( entry => {
                const used = Math.max( 0, ...entry.limits.map( limit => limit.used_percent ?? 0 ) )
                return <button aria-checked={ entry.account === session.account } disabled={ entry.account === session.account } key={ entry.account } onClick={ () => {
                    move_account( session, entry.account )
                    set_ui( { account: null } )
                } } role="radio" type="button">
                    <span>{ entry.account }<small>{ Math.round( used ) }% of the busiest window used</small></span>
                    { entry.account === session.account && <Check aria-hidden="true" strokeWidth={ 1.5 } /> }
                </button>
            } ) }
        </Choices>
    </Sheet>
}

// ── Terminal: a near-fullscreen peek with live typing ──────────────

const Screen = styled.pre`
    background: var(--code-bg);
    border-radius: 0.5rem;
    color: var(--code-text);
    flex: 1;
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.75rem;
    letter-spacing: normal;
    line-height: 1.45;
    margin: 0;
    min-height: 8rem;
    outline: none;
    overflow: auto;
    padding: 0.75rem;
    white-space: pre;
    word-spacing: normal;

    &:focus-visible { box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 35%, transparent); }
    &[data-live='true'] { box-shadow: 0 0 0 2px var(--accent), 0 0 0 6px color-mix(in srgb, var(--accent) 25%, transparent); cursor: text; }
`

// Under the screen, folded by default: notices, the key pad and the text field
const KeyTray = styled.div`
    display: grid;
    flex-shrink: 0;
    gap: 0.5rem;
    grid-template-columns: minmax(0, 1fr);

    > small { color: var(--muted); font-size: 0.8125rem; }
`

// Header toggles: the label hides on phones, the icon and accessible name stay
const HeadButton = styled( Button )`
    @media (max-width: 47.99rem) {
        min-width: 2rem;
        padding: 0 0.5rem;
        > span { display: none; }
    }
`

const Pad = styled.div`
    display: grid;
    gap: 0.375rem;
    grid-template-columns: repeat(auto-fill, minmax(5.5rem, 1fr));

    button { justify-content: center; min-height: 2.5rem; white-space: nowrap; }
`

const TypeRow = styled.form`
    display: flex;
    gap: 0.5rem;

    input {
        background: var(--surface);
        border: 1px solid var(--border);
        border-radius: 999px;
        color: var(--text);
        flex: 1;
        font: inherit;
        min-width: 0;
        padding: 0.375rem 0.875rem;
    }
    input:focus { box-shadow: 0 0 0 3px color-mix(in srgb, var(--accent) 30%, transparent); outline: none; }
`

// Pad: names the protocol knows; the first six work on every monitor
const KEYS = [
    [ `esc`, `Esc` ], [ `up`, <ArrowUp aria-hidden="true" key="up" strokeWidth={ 1.5 } /> ], [ `down`, <ArrowDown aria-hidden="true" key="down" strokeWidth={ 1.5 } /> ],
    [ `left`, <ArrowLeft aria-hidden="true" key="left" strokeWidth={ 1.5 } /> ], [ `right`, <ArrowRight aria-hidden="true" key="right" strokeWidth={ 1.5 } /> ],
    [ `enter`, <><CornerDownLeft aria-hidden="true" strokeWidth={ 1.5 } />Enter</> ], [ `tab`, `Tab` ], [ `shift_tab`, `Shift-Tab` ],
    [ `space`, `Space` ], [ `backspace`, <Delete aria-hidden="true" key="bs" strokeWidth={ 1.5 } /> ], [ `ctrl_c`, `Ctrl-C` ],
]

/**
 * The agent's terminal, as close to a real one as a 1 s snapshot allows: a
 * near-fullscreen snapshot you can type into live, with the key pad and text
 * field folded behind "Keys" (remembered per device; live typing opens it).
 * Why the thread sits in Needs you and its tool calls live in Thread info.
 */
function Terminal( { session, typing: start_typing } ) {
    const detail = use_store( state => state.details[ session.session_id ]?.session )
    const row = use_model().rows.find( candidate => candidate.session?.session_id === session.session_id )
    const screen = detail?.raw_screen || session.raw_screen
    const screen_ref = useRef( null )
    const [ live, set_live ] = useState( false )
    const [ text, set_text ] = use_draft( `terminal-text:${ session.session_id }`, `` )
    const [ keys_open, set_keys_open ] = use_remembered_open( `terminal_keys`, false )
    const keys_on = can( session, `keys` )
    const typing_on = can( session, `typing` )
    const allowed = keys => accepts_keys( session.capabilities, keys )
    // Typing live shows the tray: its hint says where keys go
    const tray = keys_open || live || Boolean( text )

    useEffect( () => watch_session( session.session_id ), [ session.session_id ] )
    useEffect( () => () => drop_typing( session.session_id ), [ session.session_id ] )

    // Follow the bottom, where the agent's prompt lives, unless you scrolled up to read
    const pinned = useRef( true )
    useEffect( () => {
        const element = screen_ref.current
        if( element && pinned.current ) element.scrollTop = element.scrollHeight
    }, [ screen, tray ] )
    const scrolled = event => {
        const { scrollTop, scrollHeight, clientHeight } = event.currentTarget
        pinned.current = scrollHeight - scrollTop - clientHeight < 24
    }

    const start = () => {
        set_live( true )
        screen_ref.current?.focus()
    }
    useEffect( () => {
        if( start_typing && typing_on ) start()
    }, [] )

    // Live typing: every key, Esc included, goes to the agent instead of the page
    const keydown = event => {
        if( !live ) return
        const key = key_of( event )
        if( !key ) return
        event.preventDefault()
        event.stopPropagation()
        type_keys( session, [ key ] )
    }
    const paste = event => {
        if( !live ) return
        event.preventDefault()
        for( const batch of text_batches( event.clipboardData.getData( `text` ) ) ) type_keys( session, batch )
    }
    const type_text = event => {
        event.preventDefault()
        for( const batch of text_batches( text ) ) type_keys( session, batch )
        set_text( `` )
    }

    // Header: live typing on/off, then the Keys fold. Pressing them must not
    // blur the screen first, or the blur ends typing before the click lands
    const keep_focus = event => event.preventDefault()

    // Live typing ends when focus leaves the sheet, not when it moves into the
    // tray: its keypad and text field are part of typing into the terminal
    const blurred = event => {
        const sheet = event.currentTarget.closest( `dialog` )
        if( event.relatedTarget && sheet?.contains( event.relatedTarget ) ) return
        set_live( false )
    }

    // One clear mode: the tray is open while typing live, so Keys then means
    // "put it away" and ends live typing with it; otherwise it just folds
    const toggle_keys = () => {
        if( live ) {
            set_live( false )
            set_keys_open( false )
            return
        }
        set_keys_open( !keys_open )
    }
    const actions = <>
        { typing_on && <HeadButton $quiet={ !live } aria-label={ live ? `Stop typing` : `Type into terminal` } aria-pressed={ live } onClick={ () => live ? set_live( false ) : start() } onMouseDown={ keep_focus } type="button">
            <TextCursorInput aria-hidden="true" strokeWidth={ 1.5 } /><span>{ live ? `Stop typing` : `Type into terminal` }</span>
        </HeadButton> }
        <HeadButton $bare aria-controls="terminal-keys" aria-expanded={ tray } aria-label="Keys" onClick={ toggle_keys } onMouseDown={ keep_focus } type="button">
            <Keyboard aria-hidden="true" strokeWidth={ 1.5 } /><span>Keys</span>
        </HeadButton>
    </>

    return <Sheet actions={ actions } close={ () => set_ui( { terminal: null, typing: false } ) } full title={ `Terminal · ${ row?.title || row?.name || session.name }` }>
        { screen
            ? <Screen aria-label="Terminal output" data-live={ live } onBlur={ blurred } onKeyDown={ keydown } onPaste={ paste } onScroll={ scrolled } ref={ screen_ref } tabIndex="0">{ screen }</Screen>
            : <Notice>No terminal snapshot published.</Notice> }

        { tray && <KeyTray id="terminal-keys">
            { live && <small>Keys go straight to the agent, Esc and Tab included. The snapshot refreshes about once a second.</small> }
            { !keys_on && <Notice>Restart session to enable keys.</Notice> }
            { keys_on && !typing_on && <Notice>This session runs an older monitor: only the first six keys work. Restart session to type into it.</Notice> }
            { /* While typing live, a key press leaves focus on the screen so typing carries on */ }
            <Pad>
                { KEYS.map( ( [ key, label ] ) => <Button $quiet aria-label={ `Send ${ key.replace( `_`, ` ` ) }` } disabled={ !allowed( [ key ] ) } key={ key } onClick={ () => type_keys( session, [ key ] ) } onMouseDown={ live ? keep_focus : undefined } type="button">{ label }</Button> ) }
            </Pad>
            { typing_on && <TypeRow onSubmit={ type_text }>
                <input aria-label="Text to type" autoCapitalize="off" autoComplete="off" onChange={ event => set_text( event.target.value ) } placeholder="Type text (no Enter)" spellCheck="false" value={ text } />
                <Button disabled={ !text } type="submit">Type</Button>
            </TypeRow> }
        </KeyTray> }
    </Sheet>
}

// ── Phone long-press menu ───────────────────────────────────────────

// Touch has no hover: the thread's note sits on top of its long-press menu
const MenuNote = styled.section`
    background: var(--note);
    border-radius: 0.5rem;
    color: var(--note-text);
    display: grid;
    font-size: 0.875rem;
    gap: 0.125rem;
    margin: 0 0 0.75rem;
    max-height: 30vh;
    overflow-wrap: anywhere;
    overflow-y: auto;
    padding: 0.5rem 0.75rem;
    white-space: pre-wrap;

    b { align-items: center; display: flex; font-size: 0.6875rem; gap: 0.375rem; letter-spacing: 0.04em; text-transform: uppercase; }
    svg { height: 0.875rem; width: 0.875rem; }
    p { margin: 0; }
    a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
`

function RowMenu( { row } ) {
    const navigate = useNavigate()
    return <Sheet close={ () => set_ui( { menu: null } ) } title={ row.name } width="24rem">
        { row.note && <MenuNote aria-label="Note to self"><b><StickyNote aria-hidden="true" strokeWidth={ 1.75 } />Note to self</b><p><NoteText text={ row.note } /></p></MenuNote> }
        <div role="menu" aria-label={ `Actions for ${ row.name }` }>
            <MenuItems done={ () => set_ui( { menu: null } ) } items={ thread_menu( row, { navigate } ) } />
        </div>
    </Sheet>
}

// ── Help ────────────────────────────────────────────────────────────

const Shortcuts = styled.dl`
    display: grid;
    gap: 0.5rem 1rem;
    grid-template-columns: auto 1fr;
    margin: 0;

    dt { text-align: right; }
    dd { margin: 0; }
    kbd { background: var(--soft); border: 1px solid var(--line); border-radius: 0.25rem; font-family: ui-monospace, monospace; font-size: 0.8125rem; padding: 0.05rem 0.4rem; }
`

export const SHORTCUTS = [
    [ `j / k`, `Move down / up the list` ],
    [ `Enter`, `Open the highlighted thread` ],
    [ `e`, `Done: mark read, then the next one that needs you` ],
    [ `c`, `New thread` ],
    [ `n`, `Add or edit the open thread's note to self` ],
    [ `/`, `Search threads` ],
    [ MAC ? `⌘K` : `Ctrl+K`, `Command palette` ],
    [ MAC ? `⌘B` : `Ctrl+B`, `Board` ],
    [ `↑ / ↓`, `Recall sent messages (empty composer)` ],
    [ `?`, `This help` ],
    [ `Esc`, `Close a dialog, leave a field` ],
]

function Help() {
    return <Sheet close={ () => set_ui( { help: false } ) } title="Keyboard shortcuts" width="28rem">
        <Shortcuts>
            { SHORTCUTS.map( ( [ keys, label ] ) => <div key={ keys } style={ { display: `contents` } }><dt><kbd>{ keys }</kbd></dt><dd>{ label }</dd></div> ) }
        </Shortcuts>
    </Sheet>
}

// ── Mount point ─────────────────────────────────────────────────────

// Links into the viewer: `?artifact=<id>` (any route) or `#artifact/<id>` (the server's login page).
// On `/` it is a tab opened for the artifact: the whole-tab viewer. Elsewhere a sheet over the page
const ARTIFACT_LINK = /^[0-9a-f]{32}$/

const use_artifact_links = () => {
    const location = useLocation()
    const navigate = useNavigate()
    useEffect( () => {
        const query = new URLSearchParams( location.search )
        const id = query.get( `artifact` ) || location.hash.match( /^#artifact\/(.+)$/ )?.[ 1 ]
        if( !id ) return
        if( location.pathname === `/` && ARTIFACT_LINK.test( id ) ) return navigate( `/artifact/${ id }`, { replace: true } )
        if( ARTIFACT_LINK.test( id ) ) set_ui( { artifact: id } )
        // Opened once: the address drops the link, so a reload or Back doesn't reopen it
        query.delete( `artifact` )
        const search = query.toString()
        navigate( { pathname: location.pathname, search: search ? `?${ search }` : ``, hash: `` }, { replace: true } )
    }, [ location.search, location.hash ] )
}

// Model-dependent overlays mount only when actually open, so Overlays itself
// holds zero use_model() subscriptions at rest.
function ActiveModelOverlays( { restart, snooze, loop_move, account, terminal, typing, menu, artifacts_id, artifact_id, publicize_id, protect_id } ) {
    const model = use_model()
    const session_of = id => model.sessions.find( session => session.session_id === id )
    const row_of = id => model.rows.find( row => row.thread_id === id )
    const artifacts = model.fleet?.host_kinds?.includes( `artifact` )

    return <>
        { restart && session_of( restart ) && <RestartSheet key={ session_of( restart ).epoch } session={ session_of( restart ) } /> }
        { snooze && row_of( snooze ) && <SnoozeSheet row={ row_of( snooze ) } /> }
        { loop_move && row_of( loop_move )?.session?.live && <LoopMoveSheet row={ row_of( loop_move ) } /> }
        { account && session_of( account ) && <Account session={ session_of( account ) } /> }
        { terminal && session_of( terminal ) && <Terminal session={ session_of( terminal ) } typing={ typing } /> }
        { menu && row_of( menu ) && <RowMenu row={ row_of( menu ) } /> }
        { artifacts && artifacts_id && <ArtifactsSheet thread_id={ artifacts_id } /> }
        { artifacts && artifact_id && <ArtifactViewer artifact_id={ artifact_id } key={ `viewer-${ artifact_id }` } /> }
        { artifacts && publicize_id && <PublicDialog artifact_id={ publicize_id } key={ `public-${ publicize_id }` } /> }
        { artifacts && protect_id && <LinkPasswordDialog key={ `protect-${ protect_id }` } public_id={ protect_id } /> }
    </>
}

/** Every global overlay, driven by the store's UI slice. */
export function Overlays() {
    // Narrow selectors per overlay flag so unrelated UI updates (search query,
    // list cursor, order, selection, note_edit) never re-render Overlays.
    const sheet = use_store( state => state.ui.sheet )
    const sheets_away = use_store( state => state.ui.sheets_away )
    const group_message = use_store( state => state.ui.group_message )
    const palette = use_store( state => state.ui.palette )
    const help = use_store( state => state.ui.help )
    const prompts = use_store( state => state.ui.prompts )
    const labels = use_store( state => state.ui.labels )
    const notify = use_store( state => state.ui.notify )
    const restart = use_store( state => state.ui.restart )
    const snooze = use_store( state => state.ui.snooze )
    const loop_move = use_store( state => state.ui.loop_move )
    const account = use_store( state => state.ui.account )
    const terminal = use_store( state => state.ui.terminal )
    const typing = use_store( state => state.ui.typing )
    const menu = use_store( state => state.ui.menu )
    const artifacts_id = use_store( state => state.ui.artifacts )
    const artifact_id = use_store( state => state.ui.artifact )
    const publicize_id = use_store( state => state.ui.publicize )
    const protect_id = use_store( state => state.ui.protect )
    const logo = use_store( state => state.ui.logo )
    const confirm = use_store( state => state.ui.confirm )
    const image = use_store( state => state.ui.image )
    const disk = use_store( state => state.ui.disk )
    use_artifact_links()
    use_voice_failures()

    const has_model_overlay = Boolean( restart || snooze || loop_move || account || terminal || menu || artifacts_id || artifact_id || publicize_id || protect_id )

    return <>
        { /* Keyed: one sheet never carries over into another, and one put away stays itself */ }
        { [ ...sheets_away, ...sheet ? [ sheet ] : [] ].map( open => open.fork ? <ForkSheet key={ key_of_sheet( open ) } sheet={ open } /> : <NewThreadSheet key={ key_of_sheet( open ) } prefill={ open } /> ) }
        { group_message && <GroupMessageSheet group={ group_message } key={ group_message } /> }
        { palette && <Palette /> }
        { help && <Help /> }
        { prompts && <PromptsSheet /> }
        { labels && <Labels thread_id={ labels } /> }
        { notify && <Notify thread_id={ notify } /> }
        { has_model_overlay && <ActiveModelOverlays account={ account } artifact_id={ artifact_id } artifacts_id={ artifacts_id } loop_move={ loop_move } menu={ menu } protect_id={ protect_id } publicize_id={ publicize_id } restart={ restart } snooze={ snooze } terminal={ terminal } typing={ typing } /> }
        { disk && <DiskSheet /> }
        { logo && <LogoSheet { ...logo } /> }
        { image && <ImageSheet image={ image } /> }
        { confirm && <Confirm confirm={ confirm } /> }
        <Toasts />
    </>
}
