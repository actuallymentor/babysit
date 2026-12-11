import { useState } from 'react'
import { Box, ChevronDown, Copy, FileX, History, Laptop, Monitor, MonitorSmartphone, Repeat, Server, Smartphone, X, Zap } from 'lucide-react'
import styled from 'styled-components'
import { Chip } from '../atoms/Chip.jsx'
import { Meter } from '../atoms/Meter.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import {
    DEVICE_KINDS, DNS, HINTS, MODES, advanced_summary, all_devices, compact_port, device_count,
    disabled_reasons, group_on, port_error, toggle_devices, toggle_group,
} from '../../modules/launch_options.js'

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

    /* Kind chips follow Devices after a hairline, wrapping as one group */
    > span { align-items: center; display: inline-flex; flex-wrap: wrap; gap: 0.5rem; }
    > span > hr { align-self: stretch; border: 0; border-left: 1px solid var(--line); margin: 0.25rem 0.125rem; }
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

/** Lowest usage first: the account a launch picks when none is chosen. */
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
 * @param {Object} [props.lead] - Fields that open the Advanced disclosure (New thread: name, preset)
 * @param {string[]} [props.lead_summary] - Their words, ahead of the Advanced summary
 */
export function LaunchOptions( { options, change, agent, restart = false, no_clone = false, no_mode = false, rich = true, accounts = [], env_groups = [], lead = null, lead_summary = [] } ) {

    const [ hint, set_hint ] = useState( null )
    const [ expanded, set_expanded ] = useState( false )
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

    const all = all_devices( options )
    const count = device_count( options )
    const show_env = env_groups.length > 0 && !options.ignore_host_agents_md
    const chosen = accounts.find( entry => entry.account === options.account ) || auto_account( accounts )
    // A restart keeps a clone in regular mode and never offers Sandbox
    const modes = restart ? MODES.filter( ( [ value ] ) => value !== `sandbox` ) : MODES
    const show_mode = !no_mode && ( !restart || !options.clone )

    return <Wrap>

        { show_mode && <Field><span>Mode</span><Segmented change={ mode => set( { mode } ) } label="Mode" options={ modes } value={ options.mode } /></Field> }

        { /* Common: one tap each. Devices = every kind; kinds show while it isn't */ }
        <Chips aria-label="Switches" role="group">
            { chip( `yolo`, Zap ) }
            { !restart && !no_clone && chip( `clone`, Copy ) }
            { chip( `loop`, Repeat ) }
            { chip( `docker`, Box ) }
            { rich && <Chip
                count={ count && !all ? `${ count }/4` : undefined }
                disabled={ disabled.devices }
                hint={ () => set_hint( `devices` ) }
                icon={ MonitorSmartphone }
                label="Devices"
                on={ all }
                toggle={ () => {
                    change( toggle_devices( options ) )
                    set_hint( `devices` )
                } }
            /> }
            { rich && !all && <span>
                <hr aria-hidden="true" />
                { DEVICE_KINDS.map( ( [ key ] ) => chip( key, KIND_ICONS[ key ] ) ) }
            </span> }
        </Chips>
        <div aria-live="polite">{ hint && <Hint><b>{ LABELS[ hint ] }</b> · { disabled[ hint ] || HINTS[ hint ] }</Hint> }</div>

        <Advanced>
            <button aria-controls="launch-advanced" aria-expanded={ expanded } onClick={ () => {
                // Folding drops an unparsed port draft (the field unmounts with it): it must not hold Launch unseen
                if( expanded && options.ports_invalid ) set( { ports_invalid: false } )
                set_expanded( !expanded )
            } } type="button">
                <b>Advanced</b><span>{ [ ...lead_summary, advanced_summary( options ) ].filter( Boolean ).join( ` · ` ) }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
            </button>
            { expanded && <div id="launch-advanced">

                { lead }

                { rich && <Chips aria-label="Advanced switches" role="group">
                    { chip( `ignore_host_agents_md`, FileX ) }
                    { chip( `read_transcripts`, History ) }
                    { !restart && chip( `host`, Server ) }
                </Chips> }

                { rich && <PortsInput change={ ( ports, ports_invalid ) => set( { ports: options.ports === null && !ports.length ? null : ports, ports_invalid } ) } disabled={ disabled.ports } ports={ options.ports } /> }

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

                { /* Account: most headroom wins unless overridden */ }
                { accounts.length > 0 && <Field>
                    <span id="account-label">Account { !options.account && <small>· auto-picked, tap to override</small> }</span>
                    <Accounts aria-labelledby="account-label" role="radiogroup">
                        { accounts.map( entry => {
                            const used = used_of( entry )
                            return <button aria-checked={ entry === chosen } key={ `${ entry.account }-${ entry.provider }` } onClick={ () => set( { account: entry.account } ) } role="radio" type="button">
                                <span>{ entry.account || agent }</span>
                                <Meter label={ `${ entry.account } used` } percent={ used } />
                                <small>{ Math.round( used ) }% used</small>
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
