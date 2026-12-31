import { useEffect, useMemo, useRef, useState } from 'react'
import { Link } from 'react-router-dom'
import { BookOpen, Download, EyeOff, Gauge, KeyRound, Keyboard, LayoutList, Link2, LogOut, MessageSquareText, Minus, Paperclip, Palette as PaletteIcon, Plus, RefreshCw, SlidersHorizontal, UserRound, Users, X } from 'lucide-react'
import styled, { keyframes } from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { OldVersion } from '../atoms/OldVersion.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { BabysitSettingsPane } from '../molecules/BabysitSettingsPane.jsx'
import { HostUpdate } from '../molecules/HostUpdate.jsx'
import { LoginsPane } from '../molecules/LoginsPane.jsx'
import { PromptsPane } from '../molecules/PromptsPane.jsx'
import { SubscriptionsPane } from '../molecules/SubscriptionsPane.jsx'
import { Overview } from '../molecules/Overview.jsx'
import { PublicLinksPane } from './Artifacts.jsx'
import { SHORTCUTS } from './Overlays.jsx'
import { can_edit_prompts, can_switch_logos, change_logo } from '../../modules/actions.js'
import { artifacts_on } from '../../modules/artifacts.js'
import { patch_prefs, set_ui, toast, use_store } from '../../modules/store.js'
import { MAX_PATTERNS, MAX_REGEX_TEXT, clean_patterns, pattern_error, pattern_matcher } from '../../modules/muted.js'
import { use_model } from '../../modules/triage.js'
import { is_system_stale, server_load_summary } from '../../modules/usage.js'
import { use_clock } from '../../hooks/use_clock.js'
import { use_desktop } from '../../hooks/use_media.js'
import { use_draft } from '../../hooks/use_draft.js'

/** Settings sections, in nav order: [ id, label, icon, short label for the phone grid ]. */
export const SETTINGS_SECTIONS = [
    [ `appearance`, `Appearance`, PaletteIcon, `Look` ],
    [ `lists`, `Lists`, LayoutList ],
    [ `muted`, `Muted`, EyeOff ],
    // Admin, on hosts that let the web change them (see Settings)
    [ `prompts`, `Prompts`, MessageSquareText ],
    // Only on dispatchers that store files, and for write keys (see Settings)
    [ `files`, `Files`, Paperclip ],
    [ `system`, `System`, Gauge ],
    // Only on dispatchers that publish artifacts (see Settings)
    [ `public`, `Public links`, Link2, `Links` ],
    [ `shortcuts`, `Shortcuts`, Keyboard, `Keys` ],
    // Only on hosts that take pasted logins; `Subscriptions` for an admin whose host ranks them (see Settings)
    [ `logins`, `Logins`, KeyRound ],
    // Admin, on hosts that take Babysit settings (see Settings)
    [ `babysit`, `Babysit`, SlidersHorizontal ],
    [ `account`, `Account`, UserRound ],
]

const rise = keyframes`
    from { opacity: 0; transform: translateY(0.5rem) scale(0.985); }
    to { opacity: 1; transform: none; }
`

// Desktop: centered modal, nav down the left. Phone: full screen, nav as a small icon grid: every section in view.
const Dialog = styled.dialog`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: ${ ( { $desktop } ) => $desktop ? `0.875rem` : `0` };
    box-shadow: 0 18px 48px rgb(0 0 0 / 28%);
    color: var(--text);
    height: ${ ( { $desktop } ) => $desktop ? `min(56rem, calc(100dvh - 4rem))` : `100dvh` };
    margin: auto;
    max-height: 100dvh;
    max-width: ${ ( { $desktop } ) => $desktop ? `calc(100vw - 2rem)` : `100vw` };
    overflow: hidden;
    padding: 0;
    width: ${ ( { $desktop } ) => $desktop ? `72rem` : `100vw` };

    &[open] { animation: ${ rise } 220ms cubic-bezier(0.2, 0.8, 0.2, 1); display: grid; grid-template-columns: ${ ( { $desktop } ) => $desktop ? `13rem minmax(0, 1fr)` : `minmax(0, 1fr)` }; grid-template-rows: ${ ( { $desktop } ) => $desktop ? `minmax(0, 1fr)` : `auto auto minmax(0, 1fr)` }; }
    &::backdrop { background: rgb(0 20 28 / 40%); }
    @media (prefers-reduced-motion: reduce) { &[open] { animation: none; } }
`

const Side = styled.nav`
    background: var(--sidebar);
    display: ${ ( { $desktop } ) => $desktop ? `flex` : `grid` };
    flex-direction: column;
    gap: 0.125rem;
    /* Five across on a phone; fewer when the text is larger */
    grid-template-columns: repeat(auto-fit, minmax(4rem, 1fr));
    /* Large text or the keyboard: the grid scrolls before it squeezes the page out */
    ${ ( { $desktop } ) => !$desktop && `max-height: 40dvh;` }
    min-height: 0;
    overflow-y: auto;
    padding: ${ ( { $desktop } ) => $desktop ? `1rem 0.5rem` : `0.375rem 0.5rem` };

    > h2 { font-size: 1.0625rem; margin: 0 0 0.75rem; padding: 0 0.625rem; }
    button {
        align-items: center;
        background: none;
        border: 0;
        border-radius: 0.5rem;
        color: var(--muted);
        cursor: pointer;
        display: flex;
        flex-shrink: 0;
        font: inherit;
        font-size: 0.875rem;
        font-weight: 600;
        gap: 0.5rem;
        min-height: 2.5rem;
        padding: 0 0.625rem;
        text-align: left;
        transition: background 160ms ease, color 160ms ease;
    }
    ${ ( { $desktop } ) => !$desktop && `
        button { align-content: center; display: grid; font-size: 0.75rem; gap: 0.125rem; justify-items: center; min-height: 3.25rem; padding: 0; position: relative; }
        && svg { height: 1.1875rem; width: 1.1875rem; }
        button > span { position: absolute; right: 0.75rem; top: 0.375rem; }
    ` }
    button:hover { background: var(--hover); color: var(--text); }
    button[aria-current='true'] { background: var(--soft); color: var(--primary); }
    button:focus-visible { box-shadow: inset 0 0 0 3px var(--halo); outline: none; }
    svg { flex-shrink: 0; height: 1rem; width: 1rem; }
`

const NavDot = styled.span`
    background: ${ ( { $level } ) => $level === `critical` ? `var(--critical-text)` : `var(--warning-text)` };
    border-radius: 50%;
    flex-shrink: 0;
    height: 0.4375rem;
    margin-left: auto;
    width: 0.4375rem;
`

const Top = styled.header`
    align-items: center;
    display: flex;
    justify-content: space-between;
    min-height: 3rem;
    padding: max(0.5rem, env(safe-area-inset-top)) 0.75rem 0 1rem;

    h2 { font-size: 1.125rem; margin: 0; }
`

const Pane = styled.div`
    align-content: start;
    display: grid;
    gap: 1.25rem;
    grid-template-columns: minmax(0, 1fr);
    min-height: 0;
    overflow-y: auto;
    padding: 1.25rem 1.5rem max(1.5rem, env(safe-area-inset-bottom));
    position: relative;

    > header { align-items: center; display: flex; justify-content: space-between; }
    > header h3 { font-size: 1.125rem; margin: 0; }
`

// Label left, control right
const Row = styled.div`
    align-items: center;
    display: flex;
    font-weight: 500;
    gap: 0.75rem;
    justify-content: space-between;
    min-height: 2.75rem;

    > div { align-items: center; display: flex; gap: 0.5rem; }
    output { color: var(--muted); font-variant-numeric: tabular-nums; min-width: 4ch; text-align: center; }
`

const Hint = styled.p`
    color: var(--muted);
    font-size: 0.875rem;
    margin: 0;
`

// Full-width action rows (API docs, install, update, log out)
const action_row = `
    align-items: center;
    background: none;
    border: 0;
    border-radius: 0.5rem;
    color: var(--text);
    cursor: pointer;
    display: flex;
    font: inherit;
    gap: 0.75rem;
    margin: 0 -0.5rem;
    min-height: 2.75rem;
    padding: 0 0.5rem;
    text-align: left;
    text-decoration: none;
    transition: background 160ms ease;

    &:hover:not(:disabled) { background: var(--hover); }
    &:disabled { cursor: not-allowed; opacity: 0.5; }
    svg { color: var(--muted); flex-shrink: 0; height: 1.25rem; width: 1.25rem; }
`
const ActionLink = styled( Link )`${ action_row }`
const Action = styled.button`${ action_row }`
const Actions = styled.div`
    display: grid;
    gap: 0.125rem;
`

const Versions = styled.ul`
    display: grid;
    gap: 0.375rem;
    list-style: none;
    margin: 0;
    padding: 0;

    li { align-items: center; color: var(--muted); display: flex; flex-wrap: wrap; font-size: 0.8125rem; gap: 0.25rem 0.75rem; }
    li a { color: var(--primary); font-weight: 600; }
    svg { height: 0.875rem; width: 0.875rem; }
`


const Keys = styled.dl`
    display: grid;
    gap: 0.5rem 1rem;
    grid-template-columns: auto minmax(0, 1fr);
    margin: 0;

    dt kbd { border: 1px solid var(--line); border-radius: 0.25rem; color: var(--text); font-size: 0.8125rem; padding: 0.0625rem 0.375rem; }
    dd { color: var(--muted); margin: 0; }
`

/** Theme and text size (per device). */
function AppearancePane( { reading } ) {
    return <>
        <Row>
            <span>Theme</span>
            <Segmented change={ theme => reading.set_theme( theme ) } label="Theme" options={ [ [ `system`, `Device` ], [ `light`, `Light` ], [ `dark`, `Dark` ] ] } value={ reading.theme } />
        </Row>
        <Row>
            <span>Text size</span>
            <div>
                <Button $icon $quiet aria-label="Decrease text size" disabled={ reading.text_size === 100 } onClick={ () => reading.resize_text( -10 ) }><Minus aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                <output aria-live="polite">{ reading.text_size }%</output>
                <Button $icon $quiet aria-label="Increase text size" disabled={ reading.text_size === 150 } onClick={ () => reading.resize_text( 10 ) }><Plus aria-hidden="true" strokeWidth={ 1.5 } /></Button>
            </div>
        </Row>
        <Hint>Theme and text size apply to this device only.</Hint>
    </>
}

// A short number field with its unit; on a small phone with large text it goes below its label
const LimitRow = styled( Row )`flex-wrap: wrap;`

const Limit = styled.span`
    align-items: center;
    color: var(--muted);
    display: inline-grid;
    gap: 0.5rem;
    grid-template-columns: 5.5rem 2.5rem;

    input { background: var(--surface); border: 1px solid var(--line); border-radius: 0.5rem; color: var(--text); font: inherit; font-variant-numeric: tabular-nums; min-height: 2.5rem; min-width: 0; padding: 0 0.75rem; text-align: right; }
    input:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 3px var(--halo); outline: none; }
    input[aria-invalid='true'] { border-color: var(--danger); }
`

// Removable pattern chips, then the add field
const Chips = styled.ul`
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    list-style: none;
    margin: 0;
    padding: 0;

    li { align-items: center; border: 1px solid var(--line); border-radius: 999px; display: inline-flex; font-family: ui-monospace, 'SF Mono', Menlo, monospace; font-size: 0.8125rem; gap: 0.125rem; padding: 0 0.125rem 0 0.625rem; }
    button { height: 1.75rem; min-height: 0; width: 1.75rem; }
    button svg { height: 0.875rem; width: 0.875rem; }
`

const AddPattern = styled.form`
    display: flex;
    gap: 0.5rem;

    input { background: var(--surface); border: 1px solid var(--line); border-radius: 0.5rem; color: var(--text); flex: 1; font: inherit; min-height: 2.5rem; min-width: 0; padding: 0 0.75rem; }
    input:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 3px var(--halo); outline: none; }
    input[aria-invalid='true'] { border-color: var(--danger); }
`

// Try a text against the patterns: label, field, verdict and the folding rules, packed tight
const TryText = styled.div`
    display: grid;
    gap: 0.375rem;

    label { color: var(--muted); font-size: 0.8125rem; }
    textarea { background: var(--surface); border: 1px solid var(--line); border-radius: 0.5rem; color: var(--text); font: inherit; min-height: 2.5rem; padding: 0.5rem 0.75rem; resize: vertical; }
    textarea:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 3px var(--halo); outline: none; }
    output { color: var(--text); font-size: 0.875rem; }
    output[data-verdict='none'] { color: var(--muted); }
    small { color: var(--muted); font-size: 0.8125rem; }
`

/**
 * Settings › Muted › Test: which pattern matches this text? Saved patterns,
 * plus the one being typed (if usable) so it can be tried before it's added.
 * A match is about text; whether it folds depends on what it is (flow.js `turn_cards`),
 * which the note under the verdict spells out.
 * @param {Object} props
 * @param {string[]} props.muted - Saved patterns
 * @param {string|null} props.draft - The usable, unsaved pattern being typed, or null
 */
function TestPattern( { muted, draft } ) {

    // Tested raw, whitespace and all: `/^\s+$/` may match a blank paste
    const [ text, set_text ] = use_draft( `muted-test`, `` )
    // Compiled when a list changes, not per keystroke (prefs frames bring a fresh array: key by content)
    const muted_key = muted.join( `\n` )
    const saved_matcher = useMemo( () => pattern_matcher( muted_key ? muted_key.split( `\n` ) : [] ), [ muted_key ] )
    const draft_matcher = useMemo( () => pattern_matcher( draft ? [ draft ] : [] ), [ draft ] )
    const saved = saved_matcher.match( text )
    const typed = draft_matcher.match( text )
    // Regexes never look at long texts: say so, or "No match" would read like a bad pattern
    const long = text.length > MAX_REGEX_TEXT && ( saved_matcher.regexes || draft_matcher.regexes )

    const verdict = !text ? null
        : saved ? <>Matches <code>{ saved }</code>{ draft && <>; <code>{ draft }</code> { typed ? `would too` : `wouldn't` }</> }.</>
            : typed ? <>Matches <code>{ typed }</code> once you add it.</>
                : long ? `No match: regexes skip texts over ${ MAX_REGEX_TEXT } characters.`
                    : draft ? <>No match; <code>{ draft }</code> wouldn't either.</>
                        : `No match.`

    return <TryText>
        <label htmlFor="muted-test">Test a reply or message</label>
        <textarea id="muted-test" onChange={ event => set_text( event.target.value ) } placeholder="Paste the raw text" rows={ 2 } value={ text } />
        { /* An <output> is a polite live region: mounted while empty, so the first verdict is announced */ }
        <output htmlFor="muted-test" data-verdict={ !text ? `` : saved || typed ? `match` : `none` }>{ verdict }</output>
        <small>A matching reply folds, with the loop prompt that started it. A matching message of yours hides once answered; a loop's own prompt and messages from other threads never hide on their text. The reply's raw text counts, not its TL;DR: <code>**idle**</code> isn't <code>idle</code>.</small>
    </TryText>

}

/**
 * Muted: agent replies and your own answered messages matching any pattern
 * fold into one quiet "N muted …" line. Plain text = the whole text; `/regex/flags`.
 */
function MutedPane() {
    const { prefs, fleet } = use_model()
    // A half-typed pattern is kept across an update reload (use_draft)
    const [ draft, set_draft ] = use_draft( `muted`, `` )
    const [ saving, set_saving ] = useState( false )
    const { muted } = prefs
    const pattern = draft.trim()
    const full = muted.length >= MAX_PATTERNS
    // While saving, the optimistic list already holds the draft: no "Already muted" flash
    const error = !pattern || saving ? null
        : muted.includes( pattern ) ? `Already muted`
            : full ? `${ MAX_PATTERNS } patterns max`
                : pattern_error( pattern )

    // Hosts before 2.35 refuse the `muted` key (and mute nothing)
    const editable = !!fleet?.host_features?.includes( `muted` )
    // Cleaned first: a junk entry left in the store never blocks the next save
    // One save at a time (add or unmute): each sends the whole list
    const save = async list => {
        set_saving( true )
        const saved = await patch_prefs( { muted: clean_patterns( list ) } )
        set_saving( false )
        return saved
    }

    // The draft stays until the host takes it: a refusal (toasted) keeps what you typed,
    // and a draft edited meanwhile is yours, not cleared
    const add = async event => {
        event.preventDefault()
        if( !pattern || error || saving ) return
        if( await save( [ ...muted, pattern ] ) ) set_draft( current => current.trim() === pattern ? `` : current )
    }

    if( !fleet ) return <Hint>Waiting for the host…</Hint>
    if( !editable ) return <Hint>Update the host (babysit update) to mute replies and messages.</Hint>

    return <>
        <Hint>Agent replies that say exactly this fold into one quiet line you can open, and don't mark the thread unread. Messages you send that say it hide once the agent answers. Exact match: case and punctuation count. Advanced: <code>/regex/i</code> with one repeat (<code>*</code> <code>+</code> <code>?</code> <code>{ `{}` }</code>), tested on texts up to { MAX_REGEX_TEXT } characters.</Hint>
        { muted.length > 0
            ? <Chips aria-label="Muted">{ muted.map( item => <li key={ item }>
                { item }
                <Button $bare $icon aria-label={ `Unmute ${ item }` } disabled={ saving } onClick={ () => save( muted.filter( other => other !== item ) ) } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
            </li> ) }</Chips>
            : <Hint>Nothing muted.</Hint> }
        <AddPattern onSubmit={ add }>
            <input aria-invalid={ !!error } aria-label="Mute replies and messages that say" onChange={ event => set_draft( event.target.value ) } placeholder="idle" value={ draft } />
            <Button disabled={ !pattern || !!error || saving } type="submit">Mute</Button>
        </AddPattern>
        { error && <Hint role="alert">{ error }.</Hint> }
        { /* Only a pattern you could add right now: not invalid, a duplicate, over the cap or mid-save */ }
        <TestPattern draft={ pattern && !error && !saving ? pattern : null } muted={ muted } />
        <Hint>Synced to every device. Changes apply to messages already in your threads too.</Hint>
    </>
}

/** Project logos on the board, for everyone on this host: off, no agent is asked for them either. */
function LogosSwitch( { on } ) {
    const [ busy, set_busy ] = useState( false )
    const change = async next => {
        set_busy( true )
        await change_logo( { op: next ? `on` : `off` } ).catch( error => toast( `Not changed: ${ error.message }`, { error: true } ) )
        set_busy( false )
    }
    return <Switch change={ change } checked={ on } disabled={ busy } hint="For everyone. Off: cards show the first letter" label="Project logos on the board" />
}

/** Thread list options, synced to every device through host prefs. */
function ListsPane() {
    const { prefs, fleet } = use_model()
    const can_switch = use_store( can_switch_logos )
    const { view } = prefs
    const set_view = patch => patch_prefs( { view: { ...view, ...patch } } )
    // An older host dispatcher would refuse the key (the countdown itself still shows)
    const can_toggle_countdown = !!fleet?.host_features?.includes( `loop_countdown` )

    return <>
        <Row>
            <span>Sort threads</span>
            <Segmented change={ sort => set_view( { sort } ) } label="Sort" options={ [ [ `recent`, `Recent` ], [ `state`, `State` ] ] } value={ view.sort } />
        </Row>
        <Switch change={ group_repo => set_view( { group_repo } ) } checked={ view.group_repo } label="Group threads by repo" />
        { can_toggle_countdown && <Switch change={ loop_countdown => set_view( { loop_countdown } ) } checked={ view.loop_countdown } label="Loop countdown" /> }
        { can_switch && <LogosSwitch on={ fleet.logo_control.on } /> }
        <Hint>Synced to every device.{ can_toggle_countdown && ` Loop countdown rings a loop's icon and shows the time to its next run.` }</Hint>
    </>
}

// Ranges mirror FILE_LIMITS in the bridge protocol; the host refuses anything else
const FILE_FIELDS = [
    [ `max_mb`, `Largest file`, `MB`, 1, 1_024 ],
    [ `keep_days`, `Keep unused files`, `days`, 1, 365 ],
    [ `store_gb`, `Total storage`, `GB`, 1, 500 ],
]

/**
 * One whole-number limit. Saved when you leave the field or press Enter; a
 * value out of range stays marked and unsaved, Escape puts the saved one back.
 */
function LimitField( { label, unit, min, max, value, save } ) {
    const [ draft, set_draft ] = useState( null )
    const shown = draft ?? String( value )
    const number = Number( shown )
    const invalid = !shown.trim() || !Number.isInteger( number ) || number < min || number > max

    const commit = () => {
        if( draft === null || invalid ) return
        if( number !== value ) save( number )
        set_draft( null )
    }
    const keydown = event => {
        if( event.key === `Enter` ) commit()
        if( event.key !== `Escape` || draft === null ) return
        event.preventDefault()
        set_draft( null )
    }

    return <>
        <LimitRow as="label">
            <span>{ label }</span>
            <Limit><input aria-invalid={ invalid } inputMode="numeric" onBlur={ commit } onChange={ event => set_draft( event.target.value ) } onKeyDown={ keydown } value={ shown } />{ unit }</Limit>
        </LimitRow>
        { invalid && <Hint role="alert">{ label }: a whole number from { min } to { max.toLocaleString() }.</Hint> }
    </>
}

/** Uploaded file limits, stored on the host for every device. */
function FilesPane() {
    const { prefs } = use_model()
    return <>
        { FILE_FIELDS.map( ( [ field, label, unit, min, max ] ) => <LimitField key={ field } label={ label } max={ max } min={ min } save={ value => patch_prefs( { files: { [ field ]: value } } ) } unit={ unit } value={ prefs.files[ field ] } /> ) }
        <Hint>Files you attach are kept on the host, so you can send them to other threads without uploading again. Unused ones are deleted after this many days; when storage is full, the least recently used go first. Your reverse proxy may refuse large uploads sooner.</Hint>
    </>
}

/** Usage and host (the old Overview), then versions (the old About page). */
function SystemPane() {
    const model = use_model()
    const old = model.rows.filter( row => row.old_version )
    const can_update = use_store( state => state.me?.admin !== false && state.role === `write` ) && model.fleet?.host_kinds?.includes( `update` )

    return <>
        { old.length > 0 && <Notice $warning>{ old.length } { old.length === 1 ? `thread runs` : `threads run` } an old version; restart to update: { old.map( row => row.name ).join( `, ` ) }</Notice> }
        { model.system || model.containers || model.usage
            ? <Overview status={ { containers: model.containers, rows: model.rows, system: model.system, usage: model.usage } } />
            : <Hint>Host and account usage appear once a session monitor or dispatcher reports them.</Hint> }
        <h3 style={ { fontSize: `1rem`, margin: 0 } }>Versions</h3>
        <Hint>Babysit web { __APP_VERSION__ }{ model.fleet?.version ? ` · host ${ model.fleet.version }` : `` }</Hint>
        { can_update && <HostUpdate update={ model.fleet.update } /> }
        { model.rows.length > 0 && <Versions aria-label="Thread versions">
            { model.rows.map( row => <li key={ row.thread_id }>
                <Link onClick={ () => set_ui( { settings: null } ) } to={ `/t/${ row.thread_id }` }>{ row.name }</Link>
                { Object.entries( row.session.versions ).map( ( [ name, version ] ) => <span key={ name }>{ name } { version }</span> ) }
                { !Object.keys( row.session.versions ).length && <span>versions not published</span> }
                <OldVersion labelled old={ row.old_version } />
            </li> ) }
        </Versions> }
    </>
}

/** Every keyboard shortcut (the same list as the ? sheet). */
function ShortcutsPane() {
    return <Keys>{ SHORTCUTS.map( ( [ key, label ] ) => <div key={ key } style={ { display: `contents` } }><dt><kbd>{ key }</kbd></dt><dd>{ label }</dd></div> ) }</Keys>
}

/** API docs, install, update and log out. */
function AccountPane( { can_install, install, force_update, logout } ) {
    // The admin console, once the server knows about users
    const console_link = use_store( state => Boolean( state.me?.admin && state.me.multi ) )
    const [ error, set_error ] = useState( null )
    const [ working, set_working ] = useState( false )

    const run = async action => {
        set_error( null )
        set_working( true )
        try {
            await action()
        } catch ( failure ) {
            set_error( failure.message )
        } finally {
            set_working( false )
        }
    }

    return <>
        <Actions>
            { console_link && <ActionLink onClick={ () => set_ui( { settings: null } ) } to="/admin"><Users aria-hidden="true" strokeWidth={ 1.5 } />Users</ActionLink> }
            <ActionLink onClick={ () => set_ui( { settings: null } ) } to="/api-docs"><BookOpen aria-hidden="true" strokeWidth={ 1.5 } />API docs</ActionLink>
            { can_install && <Action disabled={ working } onClick={ () => run( install ) } type="button"><Download aria-hidden="true" strokeWidth={ 1.5 } />Install app</Action> }
            { force_update && <Action disabled={ working } onClick={ () => run( force_update ) } title="Clear the app cache and reload" type="button"><RefreshCw aria-hidden="true" strokeWidth={ 1.5 } />Update app</Action> }
            { logout && <Action disabled={ working } onClick={ () => run( logout ) } type="button"><LogOut aria-hidden="true" strokeWidth={ 1.5 } />Log out</Action> }
        </Actions>
        { error && <Notice $error role="alert">{ error }</Notice> }
    </>
}

/**
 * Settings modal, opened by the gear (`set_ui( { settings: 'appearance' } )`)
 * or the usage footer (`'system'`). Desktop: centered, sections down the
 * left. Phone: full screen. Escape, the close button and a backdrop click
 * close it. Mount once; it renders nothing while closed.
 * @param {Object} props - The app actions the old menu took
 * @param {Object} props.reading - Theme and text size controls
 * @param {boolean} [props.can_install] - Offer Install app
 * @param {Function} [props.install] - Install the PWA
 * @param {Function} [props.force_update] - Clear caches and reload
 * @param {Function} [props.logout] - End the session
 */
export function Settings( props ) {
    const section = use_store( state => state.ui.settings || null )
    // Gate before subscribing to use_model()/use_desktop() so closed settings never re-render
    if( !section ) return null
    return <SettingsModal { ...props } section={ section } />
}

function SettingsModal( { section, ...props } ) {
    const desktop = use_desktop()
    const dialog = useRef( null )
    const open = true
    const { fleet, system } = use_model()
    const role = use_store( state => state.role )
    const system_stale = use_clock( at => is_system_stale( system, at ) )
    const server_load = server_load_summary( system, system_stale ? Infinity : 0 )
    const can_add_login = Boolean( fleet?.host_kinds?.includes( `login_add` ) )
    const admin = use_store( state => state.me?.admin !== false )
    const babysit_settings = admin && fleet?.host_kinds?.includes( `setting` ) && Array.isArray( fleet.settings ) ? fleet.settings : []
    const prompts_editable = use_store( can_edit_prompts )
    const shown = id => ( id !== `prompts` || prompts_editable ) && ( id !== `public` || artifacts_on( fleet ) ) && ( id !== `logins` || can_add_login ) && ( id !== `babysit` || babysit_settings.length > 0 ) && ( id !== `files` || admin && role === `write` && fleet?.host_features?.includes( `files` ) )
    const ranked = admin && role === `write` && Boolean( fleet?.subscriptions ) && fleet.host_kinds.includes( `subscription` )
    const sections = SETTINGS_SECTIONS.filter( ( [ id ] ) => shown( id ) ).map( section_of => ranked && section_of[ 0 ] === `logins` ? [ `logins`, `Subscriptions`, KeyRound, `Logins` ] : section_of )
    const current = sections.find( ( [ id ] ) => id === section ) || sections[ 0 ]
    const close = () => set_ui( { settings: null } )

    // Native modal: traps focus, keeps the app inert, Escape fires cancel
    useEffect( () => {
        if( !open || !dialog.current ) return
        const node = dialog.current
        const previous_focus = document.activeElement
        const previous_overflow = document.body.style.overflow
        document.body.style.overflow = `hidden`
        if( !node.open ) node.showModal()
        return () => {
            if( node.open ) node.close()
            document.body.style.overflow = previous_overflow
            previous_focus?.focus?.()
        }
    }, [ open ] )

    if( !open ) return null

    const backdrop = event => {
        if( event.target !== dialog.current ) return
        const { left, right, top, bottom } = dialog.current.getBoundingClientRect()
        if( event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom ) close()
    }

    const [ id, label ] = current
    const close_button = <Button $bare $icon aria-label="Close settings" onClick={ close } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>

    return <Dialog $desktop={ desktop } aria-labelledby="settings-title" id="settings" onCancel={ event => {
        // Escape in a sheet opened from here bubbles up: that closes the sheet alone
        if( event.target !== dialog.current ) return
        event.preventDefault()
        close()
    } } onClick={ backdrop } ref={ dialog }
    >
        { !desktop && <Top><h2 id="settings-title">Settings</h2>{ close_button }</Top> }
        <Side $desktop={ desktop } aria-label="Settings sections">
            { desktop && <h2 id="settings-title">Settings</h2> }
            { sections.map( ( [ key, name, Icon, short = name ] ) => <button aria-current={ key === id } aria-label={ desktop || short === name ? name : `${ short } (${ name })` } key={ key } onClick={ () => set_ui( { settings: key } ) } type="button">
                <Icon aria-hidden="true" strokeWidth={ 1.5 } />{ desktop ? name : short }
                { key === `system` && server_load?.loaded && <NavDot $level={ server_load.level } aria-hidden="true" /> }
            </button> ) }
        </Side>
        <Pane aria-label={ label } role="region">
            <header><h3>{ label }</h3>{ desktop && close_button }</header>
            { id === `appearance` && <AppearancePane reading={ props.reading } /> }
            { id === `lists` && <ListsPane /> }
            { id === `muted` && <MutedPane /> }
            { id === `prompts` && <PromptsPane /> }
            { id === `files` && <FilesPane /> }
            { id === `system` && <SystemPane /> }
            { id === `public` && <PublicLinksPane /> }
            { id === `shortcuts` && <ShortcutsPane /> }
            { id === `logins` && ( ranked ? <SubscriptionsPane /> : <LoginsPane /> ) }
            { id === `babysit` && <BabysitSettingsPane settings={ babysit_settings } /> }
            { id === `account` && <AccountPane { ...props } /> }
        </Pane>
    </Dialog>
}
