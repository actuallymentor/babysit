import { useEffect, useRef, useState } from 'react'
import { RotateCcw } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { patch_prefs } from '../../modules/store.js'
import { DEFAULT_REPORT_PROMPT, MAX_REPORT_PROMPT_CHARACTERS, effective_report_prompt, stored_report_prompt } from '../../modules/report_prompt.js'
import { keep, kept } from '../../hooks/use_draft.js'

// What the host refuses (protocol UNSAFE_INPUT_TEXT): caught here, so Save never closes on a rejected prompt
const UNSAFE = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u

// The counter only shows once the cap is in sight
const COUNTER_FROM = MAX_REPORT_PROMPT_CHARACTERS * 0.8

// One unsaved draft for the whole app (the prompt is global, not per thread),
// kept in this tab's session (`{ base, text }`): it survives the gear, ✕,
// thread switches and update reloads, and is dropped once the saved prompt it
// started from changes elsewhere (another device), so it never overwrites that
const KEY = `report-prompt`

const Form = styled.form`
    display: grid;
    gap: 0.625rem;
    grid-template-rows: auto minmax(0, 1fr) auto auto;
    height: 100%;
    min-height: 0;

    label { align-items: baseline; display: flex; font-size: 0.8125rem; font-weight: 600; gap: 0.5rem; }
    label small { color: var(--muted); font-variant-numeric: tabular-nums; font-weight: 400; margin-left: auto; }

    textarea {
        background: var(--background);
        border: 1px solid var(--line);
        border-radius: 0.75rem;
        color: var(--text);
        font-size: 0.875rem;
        line-height: 1.55;
        min-height: 8rem;
        padding: 0.625rem 0.75rem;
        resize: none;
    }
    textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 4px var(--halo); outline: 2px solid transparent; }

    > p { color: var(--muted); font-size: 0.75rem; margin: 0; }
    /* Inline link-style action inside a notice */
    span > button { background: none; border: 0; color: var(--primary); cursor: pointer; font: inherit; padding: 0; text-decoration: underline; }

    > footer { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem; }
    > footer > :first-child { margin-right: auto; }
`

// "Custom" / "Default": which prompt reports use right now (the saved one, not the draft)
const State = styled.span`
    background: ${ ( { $custom } ) => $custom ? `var(--soft)` : `transparent` };
    border: 1px solid ${ ( { $custom } ) => $custom ? `transparent` : `var(--line)` };
    border-radius: 999px;
    color: ${ ( { $custom } ) => $custom ? `var(--primary)` : `var(--muted)` };
    font-size: 0.6875rem;
    font-weight: 700;
    padding: 0.0625rem 0.5rem;
`

/**
 * Edit the instructions every status report starts with: tone, focus,
 * language. Stored in host prefs (`report_prompt`), so every device and
 * every thread shares it; the monitor adds the records and the
 * Done · Now · Needs · Next contract itself.
 * @param {Object} props
 * @param {string|null} props.custom - Current prefs.report_prompt (null = default)
 * @param {boolean} props.supported - Whether this session's monitor reads it (`report_prompt` capability)
 * @param {Function} props.done - Back to the report
 */
export function ReportPrompt( { custom, supported, done } ) {

    const saved = custom?.trim() || null
    const [ draft, set_draft ] = useState( () => kept( KEY )?.base === saved ? kept( KEY ).text : effective_report_prompt( saved ) )
    const next = stored_report_prompt( draft )
    const changed = next !== saved

    // Saved elsewhere while open: an untouched draft follows it; an edited one
    // is kept, with a notice before Save overwrites the other device's prompt
    const base_ref = useRef( saved )
    const [ elsewhere, set_elsewhere ] = useState( false )
    useEffect( () => {
        if( saved === base_ref.current ) return
        if( draft === effective_report_prompt( base_ref.current ) ) set_draft( effective_report_prompt( saved ) )
        else set_elsewhere( true )
        base_ref.current = saved
    }, [ saved ] )
    const unsafe = UNSAFE.test( draft )

    const edit = text => {
        keep( KEY, { base: saved, text } )
        set_draft( text )
    }

    // Saving or cancelling ends the draft; ✕ and the gear keep it
    const finish = () => {
        keep( KEY, null )
        done()
    }

    const save = event => {
        event.preventDefault()
        if( unsafe ) return
        if( changed ) patch_prefs( { report_prompt: next } )
        finish()
    }

    return <Form aria-label="Side chat prompt" onSubmit={ save }>

        <label htmlFor="report-prompt">
            Instructions · all threads
            <State $custom={ Boolean( saved ) }>{ saved ? `Custom` : `Default` }</State>
            { draft.length >= COUNTER_FROM && <small>{ draft.length.toLocaleString() } / { MAX_REPORT_PROMPT_CHARACTERS.toLocaleString() }</small> }
        </label>

        <textarea data-autofocus id="report-prompt" maxLength={ MAX_REPORT_PROMPT_CHARACTERS } onChange={ event => edit( event.target.value ) } value={ draft } />

        <p>Tone, focus and language for every thread's side chat, on all your devices. Sent with each report to the session's model (visible inside its container). The thread's records are always added; plain status reports also get the Done · Now · Needs · Next sections.</p>

        { unsafe && <Notice $error role="alert">Remove the invisible control characters (often pasted along) before saving.</Notice> }
        { elsewhere && <Notice $warning>Changed on another device while you edited. Save replaces it with yours; <button onClick={ () => {
            keep( KEY, null )
            set_elsewhere( false )
            set_draft( effective_report_prompt( saved ) )
        } } type="button">use theirs</button> instead.</Notice> }

        { !supported && <Notice>This session's monitor predates custom prompts: its reports keep the default until you restart it.</Notice> }

        <footer>
            <Button $quiet disabled={ draft.trim() === DEFAULT_REPORT_PROMPT } onClick={ () => edit( DEFAULT_REPORT_PROMPT ) } type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } />Reset to default</Button>
            <Button $quiet onClick={ finish } type="button">Cancel</Button>
            <Button disabled={ !changed || unsafe } type="submit">Save</Button>
        </footer>

    </Form>

}
