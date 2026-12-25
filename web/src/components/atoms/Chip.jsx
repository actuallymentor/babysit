import styled from 'styled-components'

const Pill = styled.button`
    align-items: center;
    background: var(--surface);
    border: 1px solid var(--border);
    border-radius: 999px;
    color: var(--muted);
    cursor: pointer;
    display: inline-flex;
    font: inherit;
    font-size: 0.8125rem;
    gap: 0.375rem;
    min-height: 2rem;
    padding: 0 0.75rem;
    position: relative;
    transition: background 160ms ease, border-color 160ms ease, color 160ms ease;

    /* Larger invisible tap area, never overlapping a neighbour */
    &::after { content: ''; inset: -0.25rem -0.125rem; position: absolute; }

    svg { flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
    em { background: var(--soft); border-radius: 999px; font-size: 0.6875rem; font-style: normal; font-variant-numeric: tabular-nums; padding: 0 0.375rem; }

    &:hover:not([aria-disabled='true']) { background: var(--hover); }
    &[aria-pressed='true'] { background: var(--soft); border-color: var(--primary); color: var(--text); font-weight: 600; }
    &[aria-pressed='true'] svg { color: var(--primary); }
    &[aria-disabled='true'] { cursor: not-allowed; opacity: 0.5; }
    &:focus-visible { box-shadow: 0 0 0 5px var(--halo); outline: 2px solid transparent; }
`

/**
 * On/off pill. `count` adds a small badge (e.g. Devices 2/4).
 * @param {Object} props
 * @param {string} props.label
 * @param {boolean} props.on
 * @param {Function} props.toggle
 * @param {Object} [props.icon] - Lucide component
 * @param {string} [props.count] - Badge text
 * @param {string} [props.disabled] - Reason: the chip stays focusable and a tap only explains it
 * @param {Function} [props.hint] - Called on mouse hover, keyboard focus and a disabled tap, for the hint line
 */
export function Chip( { label, on, toggle, icon: Icon, count, disabled, hint, ...props } ) {
    // Not on a finger's focus: the hint line would push a phone's sheet up between press and
    // click, and the tap would miss. `toggle` shows it then
    const on_focus = event => event.target.matches( `:focus-visible` ) && hint?.()
    const on_enter = event => event.pointerType === `mouse` && hint?.()

    // aria-disabled, not disabled: a disabled button gets no hover, focus or tap to explain itself
    return <Pill aria-disabled={ Boolean( disabled ) } aria-pressed={ Boolean( on && !disabled ) } onClick={ disabled ? hint : toggle } onFocus={ on_focus } onPointerEnter={ on_enter } type="button" { ...props }>
        { Icon && <Icon aria-hidden="true" strokeWidth={ 1.5 } /> }
        { label }
        { count && <em>{ count }</em> }
    </Pill>
}
