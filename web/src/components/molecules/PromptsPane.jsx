import { useCallback, useEffect, useState } from 'react'
import { ChevronDown, Info, Pencil, Plus, RotateCcw } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { change_prompt, confirm } from '../../modules/actions.js'
import { UNSAFE_BODY, by_group, menu_problem, stored_prompt, with_saved_defaults } from '../../modules/bundled_prompts.js'
import { load_prompts } from '../../modules/data.js'
import { DEFAULT_REPORT_PROMPT, MAX_REPORT_PROMPT_CHARACTERS } from '../../modules/report_prompt.js'
import { patch_prefs, set_ui } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { clear_drafts, keep, kept } from '../../hooks/use_draft.js'

// The host's limit per prompt (protocol MAX_PROMPT_OVERRIDE_BYTES): said here, before Save
const MAX_BYTES = 12 * 1_024

// An edit is kept in this tab until it is saved, also when Settings closes: `{ base, text }`,
// `base` being the saved text it started from
const DRAFTS = `bundled-prompt:`

const Hint = styled.p`
    color: var(--muted);
    font-size: 0.875rem;
    margin: 0;
`

const Group = styled.section`
    display: grid;
    gap: 0.25rem;
    grid-template-columns: minmax(0, 1fr);

    > h4 { font-size: 1rem; margin: 0 0 0.25rem; }
`

const Item = styled.div`
    border: 1px solid var(--line);
    border-radius: 0.5rem;

    /* The row: its name opens the text, (i) explains it */
    > header { align-items: center; display: flex; gap: 0.5rem; padding-right: 0.5rem; }
    > header > button:first-child {
        align-items: center;
        background: none;
        border: 0;
        border-radius: 0.5rem;
        color: var(--text);
        cursor: pointer;
        display: flex;
        flex: 1;
        font: inherit;
        font-weight: 500;
        gap: 0.5rem;
        min-height: 2.75rem;
        min-width: 0;
        padding: 0.375rem 0.75rem;
        text-align: left;
        transition: background 160ms ease;
    }
    > header > button:first-child > span { align-items: center; display: flex; flex-wrap: wrap; gap: 0.25rem 0.5rem; min-width: 0; }
    > header > button:first-child:hover { background: var(--hover); }
    > header > button:first-child:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
    > header > button:first-child > svg { color: var(--muted); flex-shrink: 0; height: 1rem; transition: transform 160ms ease; width: 1rem; }
    > header > button[aria-expanded='false'] > svg { transform: rotate(-90deg); }
    @media (prefers-reduced-motion: reduce) { > header > button > svg { transition: none; } }

    > form { display: grid; gap: 0.625rem; grid-template-columns: minmax(0, 1fr); padding: 0.25rem 0.75rem 0.75rem; }
    textarea {
        background: var(--background);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        color: var(--text);
        field-sizing: content;
        font: inherit;
        font-size: 0.875rem;
        line-height: 1.55;
        max-height: 28rem;
        min-height: 5rem;
        padding: 0.625rem 0.75rem;
        resize: vertical;
        width: 100%;
    }
    textarea:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 4px var(--halo); outline: none; }
    textarea:read-only { color: var(--muted); }
    form > footer { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem; }
    form > footer > div { display: flex; gap: 0.5rem; margin-left: auto; }
`

const Pill = styled.span`
    background: ${ ( { $warning } ) => $warning ? `color-mix(in srgb, var(--warning) 16%, transparent)` : `var(--soft)` };
    border-radius: 999px;
    color: ${ ( { $warning } ) => $warning ? `var(--warning-text)` : `var(--primary)` };
    font-size: 0.6875rem;
    font-weight: 700;
    padding: 0.0625rem 0.5rem;
`

const Row = styled.div`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
`

const Names = styled.dl`
    display: grid;
    gap: 0.375rem 0.75rem;
    grid-template-columns: auto minmax(0, 1fr);
    margin: 0;

    dt { font-family: ui-monospace, 'SF Mono', Menlo, monospace; font-size: 0.875rem; }
    dd { margin: 0; }
`

const Original = styled.p`
    background: var(--background);
    border: 1px solid var(--line);
    border-radius: 0.5rem;
    font-size: 0.875rem;
    margin: 0.5rem 0 0;
    max-height: 20rem;
    overflow: auto;
    overflow-wrap: anywhere;
    padding: 0.625rem 0.75rem;
    white-space: pre-wrap;
`

// The side chat's instructions live in the person's own preferences; here they read like the others
const SIDE_CHAT = {
    key: `side_chat`,
    label: `Side chat`,
    hint: `How the side chat answers: tone, focus and language, for all threads on all your devices. Only yours: colleagues have their own. The thread's records are always added. It is the same text as behind the gear in the side chat.`,
    text: DEFAULT_REPORT_PROMPT,
    bundled: DEFAULT_REPORT_PROMPT,
    placeholders: [],
    max: MAX_REPORT_PROMPT_CHARACTERS,
}

const problem_of = ( draft, max ) => !draft.trim() ? `Write something, or discard the edit.` : UNSAFE_BODY.test( draft ) ? `Remove the invisible control characters (often pasted along) before saving.`
    : max ? draft.trim().length > max ? `Too long: ${ max.toLocaleString() } characters at most.` : null
        : new TextEncoder().encode( draft.trim() ).length > MAX_BYTES ? `Too long: 12 KB at most.`
            : null

/** What one prompt does, behind its (i). */
function Explained( { prompt, close } ) {
    return <Sheet close={ close } title={ prompt.label } width="30rem">
        <p style={ { margin: 0 } }>{ prompt.hint }</p>
        { prompt.placeholders.length > 0 && <>
            <Hint>Babysit fills these in when it sends the text:</Hint>
            <Names>{ prompt.placeholders.map( ( { name, meaning } ) => <div key={ name } style={ { display: `contents` } }><dt>{ `{${ name }}` }</dt><dd>{ meaning }</dd></div> ) }</Names>
        </> }
        { prompt.from_yaml && <Hint>The default shown comes from ~/.babysitrc.yaml on the host. A text saved here is used instead of it.</Hint> }
        { ( prompt.custom !== null || prompt.from_yaml ) && <details>
            <summary>Babysit&apos;s own text</summary>
            <Original>{ prompt.bundled }</Original>
        </details> }
        <Row style={ { justifyContent: `flex-end` } }><Button data-autofocus onClick={ close } type="button">Got it</Button></Row>
    </Sheet>
}

/**
 * One prompt: closed, a row with its name; open, its text to edit.
 * @param {Object} props
 * @param {Object} props.prompt - Normalized (modules/bundled_prompts.js)
 * @param {Function} props.save - async ( text | null ) => boolean; null goes back to the default. False = refused, else throws why not
 */
function PromptItem( { prompt, save } ) {

    const { key, label, custom, locked, max } = prompt
    const saved = custom ?? prompt.text
    const [ open, set_open ] = useState( false )
    const [ explained, set_explained ] = useState( false )
    const [ saving, set_saving ] = useState( false )
    // Said in the row: Settings covers the toasts
    const [ failure, set_failure ] = useState( null )
    // null = untouched. An edit kept from before the saved text changed (another device) is dropped
    const [ draft, set_draft ] = useState( () => {
        const edit = kept( DRAFTS + key )
        return edit?.base === saved ? edit : null
    } )
    const edited = draft?.base === saved && draft.text !== saved ? draft.text : null
    const shown = edited ?? saved
    const problem = edited === null ? null : problem_of( edited, max )
    // Only spaces around it, or typed back to the default: nothing to save
    const same = edited === null || stored_prompt( edited, prompt.text ) === custom

    const edit = text => {
        const next = text === saved ? null : { base: saved, text }
        keep( DRAFTS + key, next )
        set_draft( next )
        set_failure( null )
    }

    const store = async value => {
        set_saving( true )
        set_failure( null )
        try {
            if( !await save( value ) ) throw new Error( `the host refused it` )
            keep( DRAFTS + key, null )
            set_draft( null )
        } catch ( error ) {
            // The edit stays: Save tries again
            set_failure( error.message )
        } finally {
            set_saving( false )
        }
    }

    const submit = event => {
        event.preventDefault()
        if( !same && !problem && !saving ) store( stored_prompt( edited, prompt.text ) )
    }

    const reset = async () => {
        if( await confirm( { title: `Reset ${ label }?`, body: `Your version is deleted and the default comes back.`, action: `Reset`, danger: true } ) ) await store( null )
    }

    const id = `prompt-${ key }`
    return <Item data-prompt={ key } data-unsaved={ saving || !same || undefined }>
        <header>
            <button aria-controls={ id } aria-expanded={ open } onClick={ () => set_open( value => !value ) } type="button">
                <ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                <span>
                    { label }
                    { custom !== null && <Pill>Custom</Pill> }
                    { !same && <Pill $warning>Unsaved</Pill> }
                </span>
            </button>
            <Button $bare $icon aria-label={ `What ${ label } does` } onClick={ () => set_explained( true ) } title="What this does" type="button"><Info aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </header>
        { open && <form id={ id } onSubmit={ submit }>
            <textarea aria-label={ label } onChange={ event => edit( event.target.value ) } readOnly={ locked || saving } rows={ 8 } value={ shown } />
            { problem && <Notice $error role="alert">{ problem }</Notice> }
            { failure && <Notice $error role="alert">Not saved: { failure }</Notice> }
            { locked
                ? <Hint>Not editable: closing a thread safely depends on it.</Hint>
                : <footer>
                    <Button $quiet disabled={ saving || custom === null } onClick={ reset } type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } />Reset to default</Button>
                    <div>
                        <Button $quiet disabled={ saving || edited === null } onClick={ () => edit( saved ) } type="button">Discard</Button>
                        <Button disabled={ saving || same || Boolean( problem ) } type="submit">{ saving ? `Saving…` : `Save` }</Button>
                    </div>
                </footer> }
        </form> }
        { explained && <Explained close={ () => set_explained( false ) } prompt={ prompt } /> }
    </Item>

}

/**
 * Settings › Prompts (admin): every text Babysit brings along, to read, replace
 * or put back. The composer's prompt menu keeps its own editor.
 */
export function PromptsPane() {

    const { prefs } = use_model()
    const [ bundled, set_bundled ] = useState( null )
    const [ error, set_error ] = useState( null )
    const [ resetting, set_resetting ] = useState( false )
    const [ failure, set_failure ] = useState( null )
    // Remounts the rows after a full reset, without their drafts
    const [ round, set_round ] = useState( 0 )

    const load = useCallback( async () => {
        try {
            const found = await load_prompts()
            // 404: an older web server, or a host that has not published them yet
            if( !found ) throw new Error( `the host has not sent them yet` )
            set_bundled( found )
            set_error( null )
        } catch ( problem ) {
            set_error( problem.message )
        }
    }, [] )
    // Read again after every reconnect: another device may have changed them, and the stream never says
    useEffect( () => {
        load()
        window.addEventListener( `babysit-live-open`, load )
        return () => window.removeEventListener( `babysit-live-open`, load )
    }, [ load ] )

    if( error && !bundled ) return <>
        <Notice $error role="alert">Could not load the prompts: { error }</Notice>
        <Row><Button $quiet onClick={ load } type="button">Try again</Button></Row>
    </>
    if( !bundled ) return <Hint>Loading…</Hint>

    const side_chat = { ...SIDE_CHAT, custom: prefs.report_prompt?.trim() || null }
    // Then nothing of that file's initial_prompt is left in use
    const both_starts = bundled.prompts.filter( ( { key, custom } ) => [ `start`, `start_host` ].includes( key ) && custom !== null ).length === 2
    const own_texts = bundled.prompts.some( prompt => prompt.custom !== null )
    const customized = side_chat.custom !== null || own_texts
    const menu = with_saved_defaults( prefs.prompts, bundled.saved_defaults )

    // The host confirmed it: shown as saved without reading everything again
    const save_bundled = key => async value => {
        await change_prompt( key, value )
        set_bundled( now => ( { ...now, prompts: now.prompts.map( prompt => key === `all` || prompt.key === key ? { ...prompt, custom: value } : prompt ) } ) )
        return true
    }
    const save_side_chat = value => patch_prefs( { report_prompt: value } )

    const add_defaults = async () => {
        set_failure( null )
        if( !await patch_prefs( { prompts: menu } ) ) set_failure( `The prompt menu was not saved: the host refused it` )
    }

    const reset_all = async () => {
        const sure = await confirm( { title: `Reset every prompt?`, body: `Your versions of the prompts on this page are deleted, unsaved edits too, and the defaults come back. Your prompt menu stays as it is.`, action: `Reset all`, danger: true } )
        if( !sure ) return
        set_resetting( true )
        set_failure( null )
        try {
            // Also when this page shows none: another device may have saved one since
            await save_bundled( `all` )( null )
            if( side_chat.custom !== null && !await save_side_chat( null ) ) throw new Error( `the host refused the side chat` )
            clear_drafts( DRAFTS )
            set_round( count => count + 1 )
        } catch ( problem ) {
            set_failure( `Not reset: ${ problem.message }` )
        } finally {
            set_resetting( false )
        }
    }

    return <>
        <Hint>The texts Babysit sends to agents and models. Start and switch texts reach new threads. Nudges change once a thread restarts. The rest changes right away. A project&apos;s own babysit.yaml still wins.</Hint>
        { bundled.problem && <Notice $error role="alert">Your versions are not in use and these prompts can&apos;t be saved: { bundled.problem }</Notice> }
        { bundled.own_start && !both_starts && <Notice $warning>~/.babysitrc.yaml on the host has its own initial_prompt, which replaces the start and switch texts below, except those that say “Always sent”. An opening prompt you save here is used instead of it, for threads with or without a container separately.</Notice> }

        <Group aria-label="Prompt menu and side chat">
            <h4>Prompt menu and side chat</h4>
            <Row style={ { marginBottom: `0.5rem` } }>
                <Hint style={ { flex: 1, minWidth: `14rem` } }>Prompt menu: { prefs.prompts.map( ( { name } ) => name ).join( `, ` ) || `empty` }</Hint>
                { menu && <Button $quiet disabled={ Boolean( menu_problem( menu ) ) } onClick={ add_defaults } title={ menu_problem( menu ) || `Adds the bundled ones that are missing; yours stay as they are` } type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } />Add defaults</Button> }
                <Button $quiet onClick={ () => set_ui( { prompts: true } ) } type="button"><Pencil aria-hidden="true" strokeWidth={ 1.5 } />Edit menu</Button>
            </Row>
            <PromptItem key={ `side_chat-${ round }` } prompt={ side_chat } save={ save_side_chat } />
        </Group>

        { by_group( bundled.prompts ).map( ( [ group, prompts ] ) => <Group aria-label={ group } key={ group }>
            <h4>{ group }</h4>
            { prompts.map( prompt => <PromptItem key={ `${ prompt.key }-${ round }` } prompt={ prompt } save={ save_bundled( prompt.key ) } /> ) }
        </Group> ) }

        { failure && <Notice $error role="alert">{ failure }</Notice> }
        <Row data-unsaved={ resetting || undefined }><Button $quiet disabled={ !customized || resetting } onClick={ reset_all } type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } />{ resetting ? `Resetting…` : `Reset all to defaults` }</Button></Row>
    </>

}
