import styled from 'styled-components'
import { repo_hue } from '../../modules/repos.js'

// Soft tint in the repo's hue (--hue); the theme sets lightness and chroma (--repo-fill, --repo-ink).
// A browser without oklch() keeps the plain fill: a var() line can't fall back on its own
const Pill = styled.small`
    background: var(--soft);
    border-radius: 999px;
    color: var(--muted);
    display: inline-block;
    font-size: 0.75rem;
    font-weight: 600;
    justify-self: start;
    line-height: 1.5;
    max-width: 100%;
    overflow: hidden;
    padding: 0 0.5rem;
    text-overflow: ellipsis;
    white-space: nowrap;

    @supports (color: oklch(50% 0.1 200)) {
        background: oklch(var(--repo-fill) var(--hue));
        color: oklch(var(--repo-ink) var(--hue));
    }
`

/**
 * The repo as a tinted pill: the same repo name has the same color on every card.
 * @param {Object} props
 * @param {Object} props.row - Thread row (`repo`)
 */
export function RepoPill( { row, ...props } ) {
    if( !row?.repo ) return null
    return <Pill data-repo-pill="" style={ { '--hue': repo_hue( row.repo ) } } { ...props }>{ row.repo }</Pill>
}
