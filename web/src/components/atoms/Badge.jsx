import styled from 'styled-components'

/**
 * Small quiet pill for modes, labels and markers. `$color` adds a tinted dot
 * (labels); without it the badge is a neutral outline.
 */
export const Badge = styled.span`
    align-items: center;
    background: ${ ( { $color } ) => $color ? `color-mix(in srgb, ${ $color } 18%, transparent)` : `transparent` };
    border: 1px solid ${ ( { $color } ) => $color ? `transparent` : `var(--line)` };
    border-radius: 999px;
    color: ${ ( { $color } ) => $color ? `var(--text)` : `var(--muted)` };
    display: inline-flex;
    flex-shrink: 0;
    font-size: 0.75rem;
    font-weight: 600;
    gap: 0.25rem;
    line-height: 1.4;
    padding: 0 0.45rem;
    white-space: nowrap;

    svg { height: 0.75rem; width: 0.75rem; }
    ${ ( { $color } ) => $color && `&::before { background: ${ $color }; border-radius: 999px; content: ''; height: 0.4rem; width: 0.4rem; }` }
`

/** Count bubble for tabs and nav items. */
export const Count = styled.span`
    background: var(--primary);
    border-radius: 999px;
    color: var(--on-primary);
    font-size: 0.6875rem;
    font-variant-numeric: tabular-nums;
    font-weight: 700;
    line-height: 1.1rem;
    min-width: 1.1rem;
    padding: 0 0.3rem;
    text-align: center;
`
