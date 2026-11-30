import { useMemo, useState } from 'react'
import { Check, FolderGit2, Rocket, Search, Sparkles } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Meter } from '../atoms/Meter.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { host, set_ui, toast } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { AGENT_NAMES, ago } from '../../modules/format.js'

const Field = styled.div`
    display: grid;
    gap: 0.375rem;

    > label, > span { font-size: 0.875rem; font-weight: 600; }
    input[type='text'], textarea {
        border: 1px solid var(--border);
        border-radius: 0.5rem;
        font: inherit;
        min-height: 2.5rem;
        padding: 0.5rem 0.75rem;
        width: 100%;
    }
    textarea { min-height: 5rem; resize: vertical; }
    input:focus, textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); outline: 2px solid transparent; }
`

const Picker = styled.div`
    border: 1px solid var(--line);
    border-radius: 0.5rem;
    overflow: hidden;

    > label { align-items: center; border-bottom: 1px solid var(--line); display: flex; gap: 0.5rem; padding: 0 0.75rem; }
    > label svg { color: var(--muted); height: 1rem; width: 1rem; }
    > label input { background: transparent; border: 0; flex: 1; min-height: 2.5rem; min-width: 0; outline: none; }
    ul { list-style: none; margin: 0; max-height: 13rem; overflow-y: auto; padding: 0.25rem; }
    li button { align-items: center; background: none; border: 0; border-radius: 0.375rem; color: var(--text); cursor: pointer; display: grid; gap: 0 0.5rem; grid-template-columns: auto minmax(0, 1fr) auto; min-height: 2.5rem; padding: 0.25rem 0.5rem; text-align: left; width: 100%; }
    li button:hover, li button[aria-selected='true'] { background: var(--soft); }
    li button svg { color: var(--muted); height: 1rem; width: 1rem; }
    li button span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li button small { color: var(--muted); font-size: 0.75rem; grid-column: 2; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li button > svg:last-child { color: var(--primary); grid-row: 1 / 3; grid-column: 3; }
`

const Row = styled.div`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 1rem;
    justify-content: space-between;
`

const Switches = styled.div`
    display: grid;
    gap: 0 1.5rem;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 12rem), 1fr));
`

const Presets = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;

    button[aria-pressed='true'] { background: var(--soft); border-color: var(--accent); }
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

const Code = styled.pre`
    background: var(--code-bg);
    border-radius: 0.5rem;
    color: var(--code-text);
    font-size: 0.8125rem;
    margin: 0;
    padding: 0.75rem;
`

// Busiest window decides headroom: a 90%-used weekly limit blocks a fresh 5-hour one
const used_of = entry => Math.max( 0, ...( entry.limits || [] ).map( limit => limit.used_percent ?? ( limit.remaining_percent !== null && limit.remaining_percent !== undefined ? 100 - limit.remaining_percent : 0 ) ) )

/**
 * New thread: repo (recents first + search), agent, first message, mode,
 * YOLO/Clone/Loop/Docker, name, presets, and the account with most headroom
 * (tap another to override). Submits one `launch` host request.
 * @param {Object} props
 * @param {Object} props.prefill - `{ repo_key? }` from a repo header "+"
 */
export function NewThreadSheet( { prefill } ) {

    const { fleet, usage } = use_model()
    const [ query, set_query ] = useState( `` )
    const [ repo_key, set_repo_key ] = useState( prefill?.repo_key || null )
    const [ agent, set_agent ] = useState( `claude` )
    const [ message, set_message ] = useState( `` )
    const [ mode, set_mode ] = useState( `regular` )
    const [ flags, set_flags ] = useState( { yolo: true, clone: false, loop: false, docker: false } )
    const [ name, set_name ] = useState( `` )
    const [ preset_id, set_preset_id ] = useState( null )
    const [ account, set_account ] = useState( null )
    const [ busy, set_busy ] = useState( false )

    const close = () => set_ui( { sheet: null } )
    const repos = fleet?.repos || []
    const known_repo = repos.find( repo => repo.key === repo_key || repo.path === repo_key )

    const shown = useMemo( () => [ ...repos ]
        .filter( repo => !query || `${ repo.name } ${ repo.path }`.toLowerCase().includes( query.toLowerCase() ) )
        .sort( ( first, second ) => ( second.recent_at || 0 ) - ( first.recent_at || 0 ) || first.name.localeCompare( second.name ) )
        .slice( 0, 40 ), [ repos, query ] )

    const accounts = ( usage?.agents || [] ).filter( entry => entry.agent === agent && entry.status !== `unauthenticated` )
    const auto = [ ...accounts ].sort( ( first, second ) => used_of( first ) - used_of( second ) )[ 0 ]
    const chosen = accounts.find( entry => entry.account === account ) || auto
    const presets = ( fleet?.presets || [] ).filter( preset => !known_repo || preset.repo_key === known_repo.key )

    const submit = async event => {
        event.preventDefault()
        if( !known_repo ) return
        set_busy( true )
        const fields = {
            repo_key: known_repo.key,
            agent,
            mode,
            yolo: flags.yolo,
            clone: mode === `regular` && flags.clone,
            loop: flags.loop,
            docker: flags.docker,
            ...name.trim() && { name: name.trim() },
            ...message.trim() && { message },
            ...preset_id && { preset_id },
            ...account && chosen?.account && { account: chosen.account },
        }
        try {
            await host( `launch`, fields, `Launch ${ name.trim() || known_repo.name }` )
            toast( `Launching in ${ known_repo.name }…` )
            close()
        } catch ( error ) {
            toast( `Launch: ${ error.message }`, { error: true } )
        } finally {
            set_busy( false )
        }
    }

    if( !fleet ) return <Sheet close={ close } title="New thread">
        <Notice>Launching from the web needs the host dispatcher. Run <code>babysit web init</code> on the host to install it.</Notice>
    </Sheet>

    if( !fleet.roots.length ) return <Sheet close={ close } title="New thread">
        <Notice>No launch roots configured, so the web cannot start threads. Allow folders in <code>~/.babysitrc.yaml</code>:</Notice>
        <Code>{ `web:\n  roots:\n    - ~/code\n    - ~/work` }</Code>
        <p style={ { color: `var(--muted)`, margin: 0 } }>Git repos under these folders appear here. Existing folders only; nothing outside them can launch.</p>
    </Sheet>

    return <Sheet close={ close } title="New thread" width="38rem">
        <form onSubmit={ submit } style={ { display: `grid`, gap: `1.25rem` } }>

            { /* Repo */ }
            <Field>
                <span id="repo-label">Repo</span>
                <Picker>
                    <label><Search aria-hidden="true" strokeWidth={ 1.5 } /><input aria-label="Search repos" autoFocus={ !repo_key } onChange={ event => set_query( event.target.value ) } placeholder={ known_repo ? known_repo.name : `Search repos` } type="search" value={ query } /></label>
                    <ul aria-labelledby="repo-label" role="listbox">
                        { shown.map( repo => <li key={ repo.key }>
                            <button aria-selected={ repo.key === known_repo?.key } onClick={ () => {
                                set_repo_key( repo.key )
                                set_preset_id( null )
                            } } role="option" type="button">
                                <FolderGit2 aria-hidden="true" strokeWidth={ 1.5 } />
                                <span>{ repo.name }</span>
                                <small>{ repo.path }{ repo.recent_at ? ` · ${ ago( repo.recent_at ) } ago` : `` }</small>
                                { repo.key === known_repo?.key && <Check aria-hidden="true" strokeWidth={ 1.5 } /> }
                            </button>
                        </li> ) }
                        { shown.length === 0 && <li style={ { color: `var(--muted)`, padding: `0.5rem` } }>No git repos match under { fleet.roots.join( `, ` ) }</li> }
                    </ul>
                </Picker>
            </Field>

            { /* Presets */ }
            { presets.length > 0 && <Field>
                <span>Preset</span>
                <Presets>
                    { presets.map( preset => <Button $quiet aria-pressed={ preset_id === preset.id } key={ preset.id } onClick={ () => {
                        set_preset_id( preset_id === preset.id ? null : preset.id )
                        set_repo_key( preset.repo_key )
                    } } type="button"><Sparkles aria-hidden="true" strokeWidth={ 1.5 } />{ preset.label }</Button> ) }
                </Presets>
            </Field> }

            { /* Agent and mode */ }
            <Row>
                <Field><span>Agent</span><Segmented change={ value => {
                    set_agent( value )
                    set_account( null )
                } } label="Agent" options={ [ [ `claude`, `Claude` ], [ `codex`, `Codex` ], [ `opencode`, `OpenCode` ] ] } value={ agent } /></Field>
                <Field><span>Mode</span><Segmented change={ set_mode } label="Mode" options={ [ [ `regular`, `Regular` ], [ `sandbox`, `Sandbox` ], [ `mudbox`, `Mudbox` ] ] } value={ mode } /></Field>
            </Row>

            { /* First message */ }
            <Field>
                <label htmlFor="first-message">First message</label>
                <textarea id="first-message" onChange={ event => set_message( event.target.value ) } placeholder="What should it work on? (optional)" value={ message } />
            </Field>

            <Switches>
                <Switch change={ yolo => set_flags( { ...flags, yolo } ) } checked={ flags.yolo } hint="Skip permission prompts" label="YOLO" />
                <Switch change={ clone => set_flags( { ...flags, clone } ) } checked={ flags.clone && mode === `regular` } disabled={ mode !== `regular` } hint={ mode === `regular` ? `Work in a fresh clone` : `Regular mode only` } label="Clone" />
                <Switch change={ loop => set_flags( { ...flags, loop } ) } checked={ flags.loop } hint="Seed a repeat-on-idle item" label="Loop" />
                <Switch change={ docker => set_flags( { ...flags, docker } ) } checked={ flags.docker } hint="Docker access inside" label="Docker" />
            </Switches>

            <Field>
                <label htmlFor="thread-name">Name</label>
                <input id="thread-name" maxLength={ 80 } onChange={ event => set_name( event.target.value ) } placeholder="Optional" type="text" value={ name } />
            </Field>

            { /* Account: most headroom wins unless overridden */ }
            { accounts.length > 0 && <Field>
                <span id="account-label">Account { !account && <small style={ { color: `var(--muted)`, fontWeight: 400 } }>· auto-picked, tap to override</small> }</span>
                <Accounts aria-labelledby="account-label" role="radiogroup">
                    { accounts.map( entry => {
                        const used = used_of( entry )
                        return <button aria-checked={ entry === chosen } key={ `${ entry.account }-${ entry.provider }` } onClick={ () => set_account( entry.account ) } role="radio" type="button">
                            <span>{ entry.account || AGENT_NAMES[ agent ] }</span>
                            <Meter label={ `${ entry.account } used` } percent={ used } />
                            <small>{ Math.round( used ) }% used</small>
                        </button>
                    } ) }
                </Accounts>
            </Field> }

            <Row>
                <span style={ { color: `var(--muted)`, fontSize: `0.875rem` } }>{ known_repo ? `In ${ known_repo.path }` : `Pick a repo to launch` }</span>
                <Button disabled={ !known_repo || busy } type="submit"><Rocket aria-hidden="true" strokeWidth={ 1.5 } />{ busy ? `Launching…` : `Launch` }</Button>
            </Row>

        </form>
    </Sheet>

}
