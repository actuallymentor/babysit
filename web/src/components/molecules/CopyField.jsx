import { useState } from 'react'
import { Check, Copy } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'

const Wrap = styled.div`
    display: grid;
    gap: 0.375rem;

    > div { align-items: center; display: flex; gap: 0.5rem; }
    input {
        background: var(--soft);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        color: var(--text);
        flex: 1;
        font-family: ui-monospace, 'SF Mono', Menlo, monospace;
        font-size: 0.875rem;
        min-height: 2.5rem;
        min-width: 0;
        padding: 0 0.75rem;
    }
    input:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); outline: 2px solid transparent; }
    small { color: var(--muted); font-size: 0.8125rem; min-height: 1.2em; }
`

/**
 * A read-only value with a Copy button (a new key, an invite link). Focus
 * selects it all, so a long-press or ⌘C copies even without a clipboard.
 * @param {Object} props
 * @param {string} props.value - What to copy
 * @param {string} props.label - Accessible name of the field
 * @param {string} [props.name] - Field name (password managers key on it)
 * @param {string} [props.autoComplete] - e.g. `new-password` for a key
 */
export function CopyField( { value, label, name, autoComplete = `off` } ) {
    const [ feedback, set_feedback ] = useState( `` )

    const copy = async () => {
        try {
            await navigator.clipboard.writeText( value )
            set_feedback( `Copied` )
        } catch {
            // Insecure origins have no clipboard: the field is selected, copy by hand
            set_feedback( `Copy failed: select it and copy by hand` )
        }
    }

    return <Wrap>
        <div>
            <input aria-label={ label } autoComplete={ autoComplete } name={ name } onFocus={ event => event.target.select() } readOnly spellCheck={ false } type="text" value={ value } />
            <Button $quiet onClick={ copy } type="button">{ feedback === `Copied` ? <Check aria-hidden="true" strokeWidth={ 1.5 } /> : <Copy aria-hidden="true" strokeWidth={ 1.5 } /> }Copy</Button>
        </div>
        <small role="status">{ feedback }</small>
    </Wrap>
}
