import { useEffect, useState } from 'react'
import { useNavigate } from 'react-router-dom'
import { ArrowDown, ArrowUp, Check, CornerDownLeft, Plus, X } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { MenuItems } from '../molecules/Popover.jsx'
import { thread_menu } from '../molecules/thread_menu.js'
import { BriefPanel } from './BriefPanel.jsx'
import { NewThreadSheet } from './NewThreadSheet.jsx'
import { Palette } from './Palette.jsx'
import { LABEL_PALETTE, move_account, send_keys, set_notify, toggle_label } from '../../modules/actions.js'
import { can } from '../../modules/data.js'
import { dismiss_toast, set_ui, use_store, watch_session } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { needs_facts, needs_verdict } from '../../modules/diagnose.js'

// ── Toasts ──────────────────────────────────────────────────────────

const ToastStack = styled.div`
    bottom: calc(max(1rem, env(safe-area-inset-bottom)) + var(--tab-height, 0px));
    display: grid;
    gap: 0.5rem;
    left: 50%;
    max-width: calc(100vw - 2rem);
    pointer-events: none;
    position: fixed;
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

/**
 * Yes/no sheet. With `confirm.note` (a string, maybe empty) it also offers a
 * "Note to self" field and resolves `{ note }` on confirm instead of `true`.
 */
function Confirm( { confirm } ) {
    const with_note = typeof confirm.note === `string`
    const [ note, set_note ] = useState( confirm.note || `` )
    const finish = answer => {
        set_ui( { confirm: null } )
        confirm.resolve( answer && with_note ? { note } : answer )
    }
    const Primary = confirm.danger ? DangerButton : Button
    return <Sheet close={ () => finish( false ) } title={ confirm.title } width="26rem">
        { confirm.body && <p style={ { margin: 0 } }>{ confirm.body }</p> }
        { with_note && <NoteField>
            <span>Note to self (optional, only you see it)</span>
            <textarea data-note maxLength={ 500 } onChange={ event => set_note( event.target.value ) } onKeyDown={ event => {
                if( event.key === `Enter` && ( event.metaKey || event.ctrlKey ) ) {
                    event.preventDefault()
                    finish( true )
                }
            } } placeholder="What still needs doing?" value={ note } />
        </NoteField> }
        <Actions>
            <Button $quiet onClick={ () => finish( false ) } type="button">Cancel</Button>
            <Primary autoFocus data-confirm onClick={ () => finish( true ) } type="button">{ confirm.action }</Primary>
        </Actions>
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
    const [ value, set_value ] = useState( `` )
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

// ── Send keys ───────────────────────────────────────────────────────

const Pad = styled.div`
    display: grid;
    gap: 0.5rem;
    grid-template-columns: repeat(3, minmax(0, 1fr));

    button { justify-content: center; min-height: 2.75rem; }
`

const KEYS = [ [ `esc`, `Esc` ], [ `up`, `↑` ], [ `tab`, `Tab` ], [ `ctrl_c`, `Ctrl-C` ], [ `down`, `↓` ], [ `enter`, `Enter` ] ]

function Keys( { session } ) {
    const enabled = can( session, `keys` )
    return <Sheet close={ () => set_ui( { keys: null } ) } title="Send keys" width="22rem">
        <p style={ { color: `var(--muted)`, margin: 0 } }>Escape hatch for a dialog the agent cannot clear. Each tap sends one key to { session.name }.</p>
        { !enabled && <Notice>Restart session to enable keys.</Notice> }
        <Pad>
            { KEYS.map( ( [ key, label ] ) => <Button $quiet aria-label={ `Send ${ key }` } disabled={ !enabled } key={ key } onClick={ () => send_keys( session, [ key ] ) } type="button">
                { key === `up` ? <ArrowUp aria-hidden="true" strokeWidth={ 1.5 } /> : key === `down` ? <ArrowDown aria-hidden="true" strokeWidth={ 1.5 } /> : key === `enter` ? <><CornerDownLeft aria-hidden="true" strokeWidth={ 1.5 } />Enter</> : label }
            </Button> ) }
        </Pad>
    </Sheet>
}

// ── Debug drawer ────────────────────────────────────────────────────

const Screen = styled.pre`
    background: var(--code-bg);
    border-radius: 0.5rem;
    color: var(--code-text);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.75rem;
    letter-spacing: normal;
    line-height: 1.45;
    margin: 0;
    max-height: 50vh;
    overflow: auto;
    padding: 0.75rem;
    white-space: pre;
    word-spacing: normal;
`

const Tools = styled.ol`
    display: grid;
    font-size: 0.8125rem;
    gap: 0.375rem;
    list-style: none;
    margin: 0;
    padding: 0;

    code { background: var(--soft); border-radius: 0.25rem; padding: 0 0.25rem; }
    span { color: var(--muted); }
`

function Debug( { session } ) {
    const detail = use_store( state => state.details[ session.session_id ]?.session )
    const thread = use_store( state => state.threads[ session.thread_id ]?.doc )
    const screen = detail?.raw_screen || session.raw_screen
    const tools = thread?.tools || []
    useEffect( () => watch_session( session.session_id ), [ session.session_id ] )
    const live = detail || session
    const need = use_model().rows.find( row => row.session.session_id === session.session_id )?.needs || null
    return <Sheet close={ () => set_ui( { debug: null } ) } title="Debug drawer" width="52rem">
        <h3 style={ { fontSize: `0.875rem`, margin: 0 } }>Why it's here</h3>
        <Notice>{ needs_verdict( live, need ) }</Notice>
        <Tools aria-label="Triage facts">{ needs_facts( live ).map( ( [ label, value ] ) => <li key={ label }><code>{ label }</code> <span>{ value }</span></li> ) }</Tools>
        <h3 style={ { fontSize: `0.875rem`, margin: 0 } }>Terminal snapshot</h3>
        { screen ? <Screen aria-label="Terminal output" tabIndex="0">{ screen }</Screen> : <Notice>No terminal snapshot published.</Notice> }
        <h3 style={ { fontSize: `0.875rem`, margin: 0 } }>Recent tool calls</h3>
        { tools.length === 0 ? <Notice>No tool records yet.</Notice> : <Tools>
            { [ ...tools ].reverse().map( ( tool, index ) => <li key={ index }><code>{ tool.name || tool.tool }</code> <span>{ tool.summary || tool.text || `` }</span></li> ) }
        </Tools> }
    </Sheet>
}

// ── Phone long-press menu ───────────────────────────────────────────

function RowMenu( { row } ) {
    const navigate = useNavigate()
    return <Sheet close={ () => set_ui( { menu: null } ) } title={ row.name } width="24rem">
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
    [ `x`, `Close (asks first)` ],
    [ `r`, `Restart` ],
    [ `f`, `Freeze / unfreeze` ],
    [ `n`, `New thread` ],
    [ `/`, `Search threads` ],
    [ `⌘K`, `Command palette` ],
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

/** Every global overlay, driven by the store's UI slice. */
export function Overlays() {
    const ui = use_store( state => state.ui )
    const model = use_model()
    const session_of = id => model.sessions.find( session => session.session_id === id )
    const row_of = id => model.rows.find( row => row.thread_id === id )

    return <>
        { ui.sheet && <NewThreadSheet prefill={ ui.sheet } /> }
        { ui.brief && <BriefPanel /> }
        { ui.palette && <Palette /> }
        { ui.help && <Help /> }
        { ui.labels && <Labels thread_id={ ui.labels } /> }
        { ui.notify && <Notify thread_id={ ui.notify } /> }
        { ui.account && session_of( ui.account ) && <Account session={ session_of( ui.account ) } /> }
        { ui.keys && session_of( ui.keys ) && <Keys session={ session_of( ui.keys ) } /> }
        { ui.debug && session_of( ui.debug ) && <Debug session={ session_of( ui.debug ) } /> }
        { ui.menu && row_of( ui.menu ) && <RowMenu row={ row_of( ui.menu ) } /> }
        { ui.confirm && <Confirm confirm={ ui.confirm } /> }
        <Toasts />
    </>
}
