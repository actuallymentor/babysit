import { useEffect, useRef, useState } from 'react'
import { Box, Check, ChevronDown, Copy, FileX, HardDrive, History, Laptop, Monitor, MonitorSmartphone, Repeat, Server, Shield, Smartphone, X, Zap } from 'lucide-react'
import styled from 'styled-components'
import { Chip } from '../atoms/Chip.jsx'
import { use_desktop } from '../../hooks/use_media.js'
import { use_outside } from '../../hooks/use_outside.js'
import { Meter } from '../atoms/Meter.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import {
    DEVICE_KINDS, DNS, HINTS, MODES, advanced_summary, all_devices, compact_port, device_count,
    disabled_reasons, group_on, mount_hint, port_error, toggle_devices, toggle_group, toggle_mount,
} from '../../modules/launch_options.js'
import { use_store } from '../../modules/store.js'
import { grants_of, granted_env_groups, granted_kinds, granted_mounts } from '../../modules/users.js'

const Wrap = styled.div`
    display: grid;
    gap: 1rem;
    grid-template-columns: minmax(0, 1fr);
`

const Field = styled.div`
    display: grid;
    gap: 0.375rem;
    grid-template-columns: minmax(0, 1fr);
    > span { font-size: 0.875rem; font-weight: 600; }
    > span small { color: var(--muted); font-weight: 400; }
`

const Chips = styled.div`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;

    /* Quiet, compact pills: the message is the hero of the sheet */
    > button, > div > button { min-height: 1.75rem; padding: 0 0.625rem; }
`

// Phones: the chips on one line that swipes sideways, edge to edge.
// The scroller has no `position`, nor has Devices ▾ in it: its list then hangs from this
// box, and a scroller only clips what hangs from inside it
const Swipe = styled.div`
    @media (max-width: 47.99rem) {
        margin-inline: -1.25rem;
        position: relative;

        > [role='group'] {
            flex-wrap: nowrap;
            /* Room for focus halos and tap areas, which a scroller cuts off */
            margin-block: -0.5rem;
            overflow-x: auto;
            overscroll-behavior-x: contain;
            /* The last chip scrolls clear of the fade */
            padding: 0.5rem 2.5rem 0.5rem 1.25rem;
            scroll-padding-inline: 1.25rem 2.5rem;
            scrollbar-width: none;
            /* A mouse cannot swipe: it gets the bar */
            @media (pointer: fine) { scrollbar-width: thin; }
        }
        > [role='group'] > * { flex-shrink: 0; }
        > [role='group'] > div { position: static; }
        > [role='group'] > div > [role='menu'] { left: 1.25rem; margin-top: 0.25rem; top: auto; }

        /* More this way */
        &::after { background: linear-gradient( 90deg, transparent, var(--surface) ); content: ''; inset: 0 0 0 auto; pointer-events: none; position: absolute; width: 2.5rem; }
    }
`

// Devices ▾: the kinds live in a small list under the chip, not a second chip row
const DeviceBox = styled.div`
    position: relative;

    > button svg:last-child { margin-left: -0.125rem; }
    > [role='menu'] {
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        box-shadow: 0 10px 28px rgb(0 0 0 / 14%);
        display: grid;
        left: 0;
        min-width: 12rem;
        padding: 0.25rem;
        position: absolute;
        top: calc(100% + 0.25rem);
        z-index: 3;
    }
    > [role='menu'] button { align-items: center; background: none; border: 0; border-radius: 0.375rem; color: var(--text); cursor: pointer; display: flex; font: inherit; font-size: 0.875rem; gap: 0.5rem; min-height: 2.25rem; padding: 0 0.5rem; text-align: left; }
    > [role='menu'] button:hover, > [role='menu'] button:focus-visible { background: var(--hover); outline: none; }
    > [role='menu'] button svg { color: var(--muted); height: 1rem; width: 1rem; }
    > [role='menu'] button[aria-checked='true'] > span:first-child { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
    > [role='menu'] hr { border: 0; border-top: 1px solid var(--line); margin: 0.25rem 0; }
    /* Checkbox: empty off, filled on */
    > [role='menu'] button > span:first-child { align-items: center; border: 1.5px solid var(--border); border-radius: 0.25rem; display: inline-flex; height: 1rem; justify-content: center; width: 1rem; }
    > [role='menu'] button > span:first-child svg { color: inherit; height: 0.75rem; width: 0.75rem; }
`

const Hint = styled.p`
    color: var(--muted);
    font-size: 0.8125rem;
    margin: -0.5rem 0 0;
    b { color: var(--text); font-weight: 600; }
`

// Collapsed: one line of what differs; open: the rarer flags
const Advanced = styled.div`
    border: 1px solid var(--line);
    border-radius: 0.5rem;

    > button {
        align-items: center;
        background: none;
        border: 0;
        border-radius: 0.5rem;
        color: var(--text);
        cursor: pointer;
        display: flex;
        font: inherit;
        gap: 0.75rem;
        min-height: 2.75rem;
        padding: 0 0.75rem;
        text-align: left;
        width: 100%;
    }
    > button:hover { background: var(--hover); }
    > button b { font-size: 0.875rem; }
    > button span { color: var(--muted); flex: 1; font-size: 0.875rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > button svg { color: var(--muted); flex-shrink: 0; height: 1rem; transition: transform 160ms ease; width: 1rem; }
    > button[aria-expanded='true'] svg { transform: rotate(180deg); }
    > div { border-top: 1px solid var(--line); display: grid; gap: 1rem; grid-template-columns: minmax(0, 1fr); padding: 0.75rem; }
`

// Typed ports become removable chips
const Ports = styled.div`
    align-items: center;
    border: 1px solid ${ ( { $error } ) => $error ? `var(--danger)` : `var(--border)` };
    border-radius: 0.5rem;
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    min-height: 2.5rem;
    padding: 0.25rem 0.5rem;

    &:focus-within { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); }
    input { background: none; border: 0; flex: 1; font: inherit; font-size: 1rem; min-width: 7rem; outline: none; padding: 0.25rem; }
    > span { align-items: center; background: var(--soft); border-radius: 999px; display: inline-flex; font-size: 0.8125rem; font-variant-numeric: tabular-nums; gap: 0.125rem; padding: 0 0.125rem 0 0.625rem; }
    > span button { align-items: center; background: none; border: 0; border-radius: 999px; color: var(--muted); cursor: pointer; display: inline-flex; height: 1.75rem; justify-content: center; width: 1.75rem; }
    > span button:hover { background: var(--hover); color: var(--text); }
    > span svg { height: 0.75rem; width: 0.75rem; }
`

const ErrorText = styled.small`
    color: var(--danger);
    font-size: 0.8125rem;
`

const Muted = styled.small`
    color: var(--muted);
    font-size: 0.8125rem;
`

const Accounts = styled.div`
    display: grid;
    gap: 0.375rem;

    button {
        align-items: center;
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        color: var(--text);
        cursor: pointer;
        display: grid;
        gap: 0.25rem 0.75rem;
        grid-template-columns: minmax(5rem, auto) minmax(3rem, 1fr) auto;
        padding: 0.5rem 0.75rem;
        text-align: left;
    }
    button[aria-checked='true'] { border-color: var(--accent); box-shadow: 0 0 0 3px var(--halo); }
    button small { color: var(--muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
`

// DNS presets: label, servers; a 2×2 grid
const DnsChoices = styled.div`
    display: grid;
    gap: 0.375rem;
    grid-template-columns: repeat(2, minmax(0, 1fr));

    button {
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        color: var(--text);
        cursor: pointer;
        display: grid;
        gap: 0.125rem;
        padding: 0.5rem 0.75rem;
        text-align: left;
    }
    button[aria-checked='true'] { border-color: var(--accent); box-shadow: 0 0 0 3px var(--halo); }
    button small { color: var(--muted); font-size: 0.75rem; font-variant-numeric: tabular-nums; }
`

const LABELS = { yolo: `YOLO`, clone: `Clone`, loop: `Loop`, docker: `Docker`, devices: `Devices`, ignore_host_agents_md: `No host AGENTS.md`, read_transcripts: `Read transcripts`, host: `Host runtime`, ...Object.fromEntries( DEVICE_KINDS ) }
const KIND_ICONS = { adb: Smartphone, ios: Smartphone, mac: Laptop, windows: Monitor }

// Busiest window decides headroom: a 90%-used weekly limit blocks a fresh 5-hour one
export const used_of = entry => Math.max( 0, ...( entry.limits || [] ).map( limit => limit.used_percent ?? ( limit.remaining_percent !== null && limit.remaining_percent !== undefined ? 100 - limit.remaining_percent : 0 ) ) )

/** Lowest usage first: what a launch picks on hosts without ranked subscriptions. */
export const auto_account = accounts => [ ...accounts ].sort( ( first, second ) => used_of( first ) - used_of( second ) )[ 0 ]

/**
 * Typed ports as chips: Enter, comma or blur adds; × removes. A draft that
 * doesn't parse holds the launch (`invalid`) until fixed or cleared.
 * @param {Object} props
 * @param {string[]|null} props.ports - null = the session's are unknown
 * @param {Function} props.change - Receives `( ports, invalid )`
 * @param {string} [props.disabled] - Reason, shown under the field
 */
function PortsInput( { ports, change, disabled } ) {
    const [ draft, set_draft ] = useState( `` )
    const [ error, set_error ] = useState( null )
    const list = ports || []

    const add = () => {
        const value = draft.trim().replace( /,$/, `` )
        if( !value ) return set_error( null )
        const problem = port_error( value )
        if( problem ) {
            set_error( problem )
            return change( list, true )
        }
        const port = compact_port( value.includes( `:` ) ? value : `${ value }:${ value }` )
        change( list.includes( port ) ? list : [ ...list, port ], false )
        set_draft( `` )
        set_error( null )
    }

    return <Field>
        <span id="ports-label">Ports</span>
        <Ports $error={ Boolean( error ) } aria-labelledby="ports-label">
            { list.map( port => <span key={ port }>{ port }<button aria-label={ `Remove port ${ port }` } disabled={ Boolean( disabled ) } onClick={ () => change( list.filter( item => item !== port ), Boolean( error ) ) } type="button"><X aria-hidden="true" /></button></span> ) }
            <input
                aria-invalid={ Boolean( error ) }
                aria-label="Add port"
                disabled={ Boolean( disabled ) }
                inputMode="numeric"
                onBlur={ add }
                onChange={ event => {
                    set_draft( event.target.value )
                    // Cleared: nothing holds the launch any more
                    if( error ) {
                        set_error( null )
                        change( list, false )
                    }
                } }
                onKeyDown={ event => {
                    const commit = event.key === `,` || event.key === `Enter`
                    // A draft is added first; an empty field lets ⌘/Ctrl+Enter launch
                    if( commit && ( draft.trim() || !( event.metaKey || event.ctrlKey ) ) ) {
                        event.preventDefault()
                        event.stopPropagation()
                        add()
                    }
                    if( event.key === `Backspace` && !draft && list.length ) change( list.slice( 0, -1 ), false )
                } }
                placeholder={ disabled ? `` : `3000 or 8080:80` }
                type="text"
                value={ draft }
            />
        </Ports>
        { error && <ErrorText role="alert">{ error }</ErrorText> }
        { disabled && <Muted>{ disabled }</Muted> }
    </Field>
}

/**
 * Devices ▾: one pill (on while any kind is), its list holds every kind plus
 * All. The list stays open while picking; outside tap or Escape closes it.
 * @param {Object} props
 * @param {Object} props.options
 * @param {Function} props.change - Receives the next options
 * @param {string} [props.disabled] - Reason, shown by the hint line instead of opening
 * @param {Function} props.hint - Shows the Devices hint
 */
function DevicesMenu( { options, change, disabled, hint, kinds } ) {

    const desktop = use_desktop()
    const [ open, set_open ] = useState( false )
    const ref = useRef( null )
    const trigger_ref = useRef( null )
    const all = all_devices( options, kinds )
    const count = device_count( options, kinds )

    use_outside( open, ref, () => set_open( false ) )

    // Escape closes the list without closing the sheet, wherever
    // focus is (captured before the dialog sees it: a tapped item may not hold focus)
    useEffect( () => {
        if( !open ) return
        const escape = event => {
            if( event.key !== `Escape` ) return
            event.preventDefault()
            event.stopPropagation()
            set_open( false )
            trigger_ref.current?.focus()
        }
        // Phones: the whole list on screen, clear of the sticky footer
        if( !desktop ) ref.current?.querySelector( `[role='menu']` )?.scrollIntoView( { block: `nearest` } )
        document.addEventListener( `keydown`, escape, true )
        return () => document.removeEventListener( `keydown`, escape, true )
    }, [ open ] )

    const flip = key => change( { ...options, [ key ]: !options[ key ] } )

    return <DeviceBox ref={ ref }>
        <Chip
            aria-expanded={ open }
            aria-haspopup="menu"
            count={ count && !all ? `${ count }/${ kinds.length }` : undefined }
            disabled={ disabled }
            hint={ hint }
            icon={ MonitorSmartphone }
            label={ <>Devices<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></> }
            on={ count > 0 }
            ref={ trigger_ref }
            toggle={ () => {
                set_open( !open )
                hint()
            } }
        />
        { open && <div aria-label="Devices" role="menu">
            <button aria-checked={ all } onClick={ () => change( toggle_devices( options, kinds ) ) } role="menuitemcheckbox" type="button">
                <span>{ all && <Check aria-hidden="true" strokeWidth={ 2 } /> }</span>All devices
            </button>
            <hr />
            { DEVICE_KINDS.filter( ( [ key ] ) => kinds.includes( key ) ).map( ( [ key, label ] ) => {
                const Icon = KIND_ICONS[ key ]
                return <button aria-checked={ options[ key ] } key={ key } onClick={ () => flip( key ) } role="menuitemcheckbox" type="button">
                    <span>{ options[ key ] && <Check aria-hidden="true" strokeWidth={ 2 } /> }</span><Icon aria-hidden="true" strokeWidth={ 1.5 } />{ label }
                </button>
            } ) }
        </div> }
    </DeviceBox>

}

/**
 * Switch chips (common, always visible) and an Advanced disclosure (rarer
 * flags, ports, env groups, account, DNS). Shared by New thread and restart.
 * @param {Object} props
 * @param {Object} props.options - See modules/launch_options.js
 * @param {Function} props.change - Receives the next options
 * @param {string} props.agent
 * @param {boolean} [props.restart] - Clone and runtime are fixed; no Sandbox
 * @param {boolean} [props.no_clone] - A workspace (folder of repos) or a fork: the Clone switch is gone
 * @param {boolean} [props.no_mode] - Mode is fixed (a fork of a host-runtime thread)
 * @param {boolean} [props.rich] - Dispatcher takes devices, host, ports, env (launch_options)
 * @param {Object[]} [props.accounts] - Usage entries for this agent
 * @param {Object[]} [props.env_groups] - ~/.babysitrc groups, names only
 * @param {Object[]} [props.mounts] - Named host mounts on offer (babysit mounts): name, target, readonly
 * @param {Object} [props.lead] - Fields that open the Advanced disclosure (New thread: name, preset)
 * @param {string[]} [props.lead_summary] - Their words, ahead of the Advanced summary
 * @param {boolean} [props.swipe] - Phones: the chips stay on one line that scrolls sideways
 */
export function LaunchOptions( { options, change, agent, restart = false, no_clone = false, no_mode = false, rich = true, accounts = [], env_groups: all_env_groups = [], mounts: all_mounts = [], lead = null, lead_summary = [], swipe = false } ) {

    const [ hint, set_hint ] = useState( null )
    const [ expanded, set_expanded ] = useState( false )
    // A colleague sees only what they were granted: no host runtime, Docker or
    // transcripts; their device kinds, ports and env names, mounts (read-only
    // unless writable). The host checks the same grants on launch
    const grants = use_store( state => grants_of( state.me ) )
    const colleague = Boolean( grants )
    const kinds = granted_kinds( grants )
    const env_groups = granted_env_groups( all_env_groups, grants )
    const mounts = granted_mounts( all_mounts, grants )
    const disabled = disabled_reasons( options, { agent, restart } )
    const set = patch => change( { ...options, ...patch } )

    const chip = ( key, icon, extra = {} ) => <Chip
        disabled={ disabled[ key ] }
        hint={ () => set_hint( key ) }
        icon={ icon }
        key={ key }
        label={ LABELS[ key ] }
        on={ options[ key ] }
        toggle={ () => {
            set( { [ key ]: !options[ key ] } )
            set_hint( key )
        } }
        { ...extra }
    />

    const show_env = env_groups.length > 0 && !options.ignore_host_agents_md
    const chosen = accounts.find( entry => entry.account === options.account ) || accounts.find( entry => entry.auto ) || auto_account( accounts )
    // A restart keeps a clone in regular mode and never offers Sandbox
    const modes = restart ? MODES.filter( ( [ value ] ) => value !== `sandbox` ) : MODES
    const show_mode = !no_mode && ( !restart || !options.clone )
    // Mode is rare: it lives in Advanced, and only an unusual one shows up front
    const mode_label = options.mode !== `regular` && MODES.find( ( [ value ] ) => value === options.mode )?.[ 1 ]

    const toggle_advanced = () => {
        // Folding drops an unparsed port draft (the field unmounts with it): it must not hold Launch unseen
        if( expanded && options.ports_invalid ) set( { ports_invalid: false } )
        set_expanded( !expanded )
    }

    const switches = <Chips aria-label="Switches" role="group">
        { show_mode && mode_label && <Chip icon={ Shield } label={ mode_label } on title="Mode · change under Advanced" toggle={ () => set_expanded( true ) } /> }
        { chip( `yolo`, Zap ) }
        { /* A colleague always works in a copy (the host forces it): nothing to pick */ }
        { !restart && !no_clone && !colleague && chip( `clone`, Copy ) }
        { chip( `loop`, Repeat ) }
        { !colleague && chip( `docker`, Box ) }
        { rich && kinds.length > 0 && <DevicesMenu change={ change } disabled={ disabled.devices } hint={ () => set_hint( `devices` ) } kinds={ kinds } options={ options } /> }
        { /* Named host mounts: one chip each, defined on the host with babysit mounts add */ }
        { rich && mounts.map( mount => <Chip
            disabled={ disabled.mounts }
            hint={ () => set_hint( mount ) }
            icon={ HardDrive }
            key={ `mount-${ mount.name }` }
            label={ mount.name }
            // A colleague's mount without a writable grant binds read-only: the chip says so
            count={ colleague && mount.readonly ? `read-only` : undefined }
            on={ Boolean( options.mounts?.includes( mount.name ) ) }
            toggle={ () => {
                // Names no longer on offer drop out: the host would refuse a picked unknown mount
                set( { mounts: toggle_mount( mount.name, options.mounts ).filter( name => mounts.some( offered => offered.name === name ) ), mounts_dirty: true } )
                set_hint( mount )
            } }
        /> ) }
    </Chips>

    return <Wrap>

        { /* Common: one tap each; Devices opens its kinds */ }
        { swipe ? <Swipe>{ switches }</Swipe> : switches }
        <div aria-live="polite">{ hint && ( typeof hint === `object`
            ? <Hint><b>{ hint.name }</b> · { disabled.mounts || mount_hint( hint ) }</Hint>
            : <Hint><b>{ LABELS[ hint ] }</b> · { disabled[ hint ] || HINTS[ hint ] }</Hint> ) }</div>

        <Advanced>
            <button aria-controls="launch-advanced" aria-expanded={ expanded } onClick={ toggle_advanced } type="button">
                <b>Advanced</b><span>{ [ show_mode && mode_label, ...lead_summary, advanced_summary( options ) ].filter( Boolean ).join( ` · ` ) }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
            </button>
            { expanded && <div id="launch-advanced">

                { show_mode && <Field><span>Mode</span><Segmented change={ mode => set( { mode } ) } label="Mode" options={ modes } value={ options.mode } /></Field> }

                { lead }

                { rich && <Chips aria-label="Advanced switches" role="group">
                    { chip( `ignore_host_agents_md`, FileX ) }
                    { !colleague && chip( `read_transcripts`, History ) }
                    { !restart && !colleague && chip( `host`, Server ) }
                </Chips> }

                { rich && ( !colleague || grants.ports ) && <PortsInput change={ ( ports, ports_invalid ) => set( { ports: options.ports === null && !ports.length ? null : ports, ports_invalid } ) } disabled={ disabled.ports } ports={ options.ports } /> }

                { rich && show_env && <Field>
                    <span id="env-label">Env from ~/.babysitrc { !Array.isArray( options.env_exclude ) && <small>· { restart ? `unknown for this session, kept as launched` : `group defaults` }</small> }</span>
                    <Chips aria-labelledby="env-label" role="group">
                        { env_groups.map( group => <Chip
                            key={ group.keys.join( `,` ) }
                            label={ group.title || group.keys.slice( 0, 2 ).join( `, ` ) + ( group.keys.length > 2 ? ` +${ group.keys.length - 2 }` : `` ) }
                            disabled={ disabled.env }
                            on={ group_on( group, options.env_exclude ) }
                            title={ group.keys.join( `, ` ) }
                            toggle={ () => set( { env_exclude: toggle_group( group, options.env_exclude, env_groups ), env_dirty: true } ) }
                        /> ) }
                    </Chips>
                    <Muted>On = passed into the session. Names only; values never leave the host.</Muted>
                </Field> }

                { /* Account: the host's pick (rank, else most headroom) unless overridden; the same one again undoes it */ }
                { accounts.length > 0 && <Field>
                    <span id="account-label">Account <small>{ options.account ? `· picked by you, tap it again for automatic` : `· auto-picked, tap to override` }</small></span>
                    <Accounts aria-labelledby="account-label" role="radiogroup">
                        { accounts.map( entry => {
                            const used = used_of( entry )
                            return <button aria-checked={ entry === chosen } key={ `${ entry.account }-${ entry.provider }` } onClick={ () => set( { account: options.account === entry.account ? null : entry.account } ) } role="radio" type="button">
                                <span>{ entry.label || entry.account || agent }</span>
                                <Meter label={ `${ entry.label || entry.account } used` } percent={ used } />
                                <small>{ entry.left === null ? `usage unknown` : `${ Math.round( used ) }% used` }</small>
                            </button>
                        } ) }
                    </Accounts>
                </Field> }

                { /* DNS: malware-blocking Cloudflare unless picked otherwise; host runtime has none */ }
                { !disabled.dns && <Field>
                    <span id="dns-label">DNS { options.dns === null && <small>· unknown for this session, kept unless picked</small> }</span>
                    <DnsChoices aria-labelledby="dns-label" role="radiogroup">
                        { DNS.map( ( [ value, label, servers ] ) => <button aria-checked={ options.dns === value } key={ value } onClick={ () => set( { dns: value } ) } role="radio" type="button">
                            <span>{ label }</span>
                            <small>{ servers }</small>
                        </button> ) }
                    </DnsChoices>
                </Field> }

            </div> }
        </Advanced>

    </Wrap>
}
