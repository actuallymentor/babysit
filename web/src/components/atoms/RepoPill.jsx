import { useMemo } from 'react'
import styled from 'styled-components'
import { repo_hue, repo_hues } from '../../modules/repos.js'
import { use_model } from '../../modules/triage.js'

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
 * Every listed repo's hue, shared by all pills: distinct repos get distinct
 * colors (until there are more repos than hues). Recomputed only when the set of names changes.
 * @returns {Map<string, number>} name → oklch hue
 */
const use_repo_hues = () => {
    const { rows } = use_model()
    const names = [ ...new Set( ( rows || [] ).map( row => row.repo ).filter( Boolean ) ) ].sort().join( `\n` )
    return useMemo( () => repo_hues( names.split( `\n` ) ), [ names ] )
}

/**
 * The repo as a tinted pill: the same repo name has the same color on every card,
 * and no two repos on screen share one while the palette lasts.
 * @param {Object} props
 * @param {Object} props.row - Thread row (`repo`)
 */
export function RepoPill( { row, ...props } ) {

    const hues = use_repo_hues()
    if( !row?.repo ) return null

    const hue = hues.get( row.repo ) ?? repo_hue( row.repo )
    return <Pill data-repo-pill="" style={ { '--hue': hue } } { ...props }>{ row.repo }</Pill>
}
