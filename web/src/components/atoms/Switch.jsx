import styled from 'styled-components'

const Row = styled.label`
    align-items: center;
    cursor: pointer;
    display: flex;
    gap: 0.75rem;
    justify-content: space-between;
    min-height: 2.75rem;
    position: relative;

    > span:first-child { display: grid; }
    small { color: var(--muted); font-size: 0.8125rem; }

    input { height: 1px; margin: 0; opacity: 0; position: absolute; width: 1px; }
    i {
        background: var(--soft);
        border: 1px solid var(--border);
        border-radius: 999px;
        flex-shrink: 0;
        height: 1.375rem;
        position: relative;
        transition: background 160ms ease, border-color 160ms ease;
        width: 2.375rem;
    }
    i::after {
        background: var(--surface);
        border-radius: 999px;
        box-shadow: 0 1px 2px rgb(0 0 0 / 25%);
        content: '';
        height: 1rem;
        left: 0.125rem;
        position: absolute;
        top: 0.125rem;
        transition: transform 160ms ease;
        width: 1rem;
    }
    input:checked + i { background: var(--primary); border-color: var(--primary); }
    input:checked + i::after { transform: translateX(1rem); }
    input:focus-visible + i { box-shadow: 0 0 0 5px var(--halo); }
    input:disabled + i { opacity: 0.5; }
`

/**
 * On/off switch; the whole row is the target.
 * @param {Object} props
 * @param {string} props.label - Visible label
 * @param {string} [props.hint] - Muted line under the label
 * @param {boolean} props.checked
 * @param {Function} props.change - Receives the new boolean
 */
export function Switch( { label, hint, checked, change, disabled = false } ) {
    return <Row>
        <span>{ label }{ hint && <small>{ hint }</small> }</span>
        <input checked={ checked } disabled={ disabled } onChange={ event => change( event.target.checked ) } role="switch" type="checkbox" />
        <i aria-hidden="true" />
    </Row>
}
