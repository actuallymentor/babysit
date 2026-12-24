import styled from 'styled-components'

const Group = styled.div`
    background: var(--soft);
    /* Half of one row's height: a pill that stays tidy when enlarged text wraps it */
    border-radius: 1.0625rem;
    display: inline-flex;
    flex-shrink: 0;
    flex-wrap: wrap;
    gap: 0.125rem;
    max-width: 100%;
    padding: 0.1875rem;

    button {
        background: transparent;
        border: 0;
        border-radius: 999px;
        color: var(--muted);
        cursor: pointer;
        font-size: 0.8125rem;
        font-weight: 600;
        min-height: 1.75rem;
        padding: 0 0.75rem;
        transition: background 160ms ease, color 160ms ease;
    }
    button[aria-checked='true'] { background: var(--surface); box-shadow: 0 1px 2px rgb(0 0 0 / 14%); color: var(--text); }
`

/**
 * Small segmented control with radio-group semantics.
 * @param {Object} props
 * @param {string} props.label - Accessible group name
 * @param {Array<[string, string]>} props.options - `[ value, label ]` pairs
 * @param {string} props.value - Selected value
 * @param {Function} props.change - Receives the chosen value
 */
export function Segmented( { label, options, value, change } ) {
    return <Group aria-label={ label } role="radiogroup">
        { options.map( ( [ option, text ] ) => <button aria-checked={ option === value } key={ option } onClick={ () => change( option ) } role="radio" type="button">{ text }</button> ) }
    </Group>
}
