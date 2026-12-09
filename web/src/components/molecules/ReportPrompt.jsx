import { useState } from 'react'
import { RotateCcw } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { patch_prefs } from '../../modules/store.js'
import { DEFAULT_REPORT_PROMPT, MAX_REPORT_PROMPT_CHARACTERS, effective_report_prompt, stored_report_prompt } from '../../modules/report_prompt.js'

// The counter only shows once the cap is in sight
const COUNTER_FROM = MAX_REPORT_PROMPT_CHARACTERS * 0.8

// One unsaved draft for the whole app (the prompt is global, not per thread):
// it survives the gear, ✕ and thread switches, and is dropped once the saved
// prompt it started from changes elsewhere (another device), so it never overwrites that
let kept = null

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
    const [ draft, set_draft ] = useState( () => kept?.base === saved ? kept.text : effective_report_prompt( saved ) )
    const next = stored_report_prompt( draft )
    const changed = next !== saved

    const edit = text => {
        kept = { base: saved, text }
        set_draft( text )
    }

    // Saving or cancelling ends the draft; ✕ and the gear keep it
    const finish = () => {
        kept = null
        done()
    }

    const save = event => {
        event.preventDefault()
        if( changed ) patch_prefs( { report_prompt: next } )
        finish()
    }

    return <Form aria-label="Status report prompt" onSubmit={ save }>

        <label htmlFor="report-prompt">
            Instructions · all threads
            <State $custom={ Boolean( saved ) }>{ saved ? `Custom` : `Default` }</State>
            { draft.length >= COUNTER_FROM && <small>{ draft.length.toLocaleString() } / { MAX_REPORT_PROMPT_CHARACTERS.toLocaleString() }</small> }
        </label>

        <textarea data-autofocus id="report-prompt" maxLength={ MAX_REPORT_PROMPT_CHARACTERS } onChange={ event => edit( event.target.value ) } value={ draft } />

        <p>Tone, focus and language for every thread's status report and follow-ups, on all your devices. Sent with each report to the session's model (visible inside its container). The records and the Done · Now · Needs · Next sections are always added.</p>

        { !supported && <Notice>This session's monitor predates custom prompts: its reports keep the default until you restart it.</Notice> }

        <footer>
            <Button $quiet disabled={ draft.trim() === DEFAULT_REPORT_PROMPT } onClick={ () => edit( DEFAULT_REPORT_PROMPT ) } type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } />Reset to default</Button>
            <Button $quiet onClick={ finish } type="button">Cancel</Button>
            <Button disabled={ !changed } type="submit">Save</Button>
        </footer>

    </Form>

}
