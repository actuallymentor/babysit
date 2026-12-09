import { useState } from 'react'
import { RotateCcw } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { patch_prefs } from '../../modules/store.js'
import { DEFAULT_REPORT_PROMPT, MAX_REPORT_PROMPT_CHARACTERS, effective_report_prompt, stored_report_prompt } from '../../modules/report_prompt.js'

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
        font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
        font-size: 0.78125rem;
        line-height: 1.55;
        min-height: 10rem;
        padding: 0.625rem 0.75rem;
        resize: none;
    }
    textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 4px var(--halo); outline: 2px solid transparent; }

    > p { color: var(--muted); font-size: 0.75rem; margin: 0; }
    > footer { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem; }
    > footer > :first-child { margin-right: auto; }
`

// "Custom" / "Default": which prompt reports use right now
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
 * Edit the instructions every status report starts with. Stored in host
 * prefs (`report_prompt`), so every device and every thread shares it; the
 * monitor adds the thread's records and the answer format itself.
 * @param {Object} props
 * @param {string|null} props.custom - Current prefs.report_prompt (null = default)
 * @param {boolean} props.supported - Whether this session's monitor reads it (`report_prompt` capability)
 * @param {Function} props.done - Back to the report
 */
export function ReportPrompt( { custom, supported, done } ) {

    const [ draft, set_draft ] = useState( () => effective_report_prompt( custom ) )
    const next = stored_report_prompt( draft )
    const changed = next !== ( custom?.trim() || null )
    const is_default = !stored_report_prompt( draft )

    const save = event => {
        event.preventDefault()
        if( changed ) patch_prefs( { report_prompt: next } )
        done()
    }

    return <Form aria-label="Status report prompt" onSubmit={ save }>

        <label htmlFor="report-prompt">
            Instructions
            <State $custom={ !is_default }>{ is_default ? `Default` : `Custom` }</State>
            <small>{ draft.length.toLocaleString() } / { MAX_REPORT_PROMPT_CHARACTERS.toLocaleString() }</small>
        </label>

        <textarea data-autofocus id="report-prompt" maxLength={ MAX_REPORT_PROMPT_CHARACTERS } onChange={ event => set_draft( event.target.value ) } spellCheck={ false } value={ draft } />

        <p>Used by every thread's status report and follow-ups, on all your devices. The thread's records (plan, queue, open asks, recent activity) and the Done · Now · Needs · Next answer format are added automatically.</p>

        { !supported && <Notice>This session's monitor predates custom prompts: its reports keep the default until you restart it.</Notice> }

        <footer>
            <Button $quiet disabled={ draft === DEFAULT_REPORT_PROMPT } onClick={ () => set_draft( DEFAULT_REPORT_PROMPT ) } type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } />Reset to default</Button>
            <Button $quiet onClick={ done } type="button">Cancel</Button>
            <Button disabled={ !changed } type="submit">Save</Button>
        </footer>

    </Form>

}
