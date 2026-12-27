import styled from 'styled-components'
import { repo_ink, use_repo_hue } from './RepoColor.jsx'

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

// Quiet: no fill, just the name in its color, under a card's title
const Name = styled.small`
    color: var(--muted);
    font-size: 0.75rem;
    font-weight: 600;
    line-height: 1.5;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;
    ${ repo_ink }
`

/**
 * The repo as a tinted pill, or `quiet` as its name in the repo's color: the same color wherever the repo shows up.
 * @param {Object} props
 * @param {Object} props.row - Thread row (`repo`)
 * @param {boolean} [props.quiet=false] - Without the fill (board cards)
 */
export function RepoPill( { row, quiet = false, ...props } ) {

    const hue = use_repo_hue( row?.repo )
    if( !row?.repo ) return null

    const Look = quiet ? Name : Pill
    return <Look data-repo-pill="" style={ { '--hue': hue } } { ...props }>{ row.repo }</Look>
}
