import { useMemo } from 'react'
import styled from 'styled-components'
import { picture_of } from '../../modules/pictures.js'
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

// Quiet: gray text, the hue only in a dot, so a title next to it stands out
const Dotted = styled.small`
    color: var(--muted);
    font-size: 0.75rem;
    font-weight: 500;
    line-height: 1.5;
    max-width: 100%;
    overflow: hidden;
    text-overflow: ellipsis;
    white-space: nowrap;

    &::before {
        background: var(--muted);
        border-radius: 50%;
        content: '';
        display: inline-block;
        height: 0.4375rem;
        margin-right: 0.3125rem;
        vertical-align: 0.0625rem;
        width: 0.4375rem;
    }
    @supports (color: oklch(50% 0.1 200)) { &::before { background: oklch(var(--repo-dot) var(--hue)); } }
    /* Beside its picture the dot has nothing left to say */
    &[data-plain]::before { content: none; }
`

/**
 * Every listed repo's hue, shared by all pills: distinct repos get distinct
 * colors (until there are more repos than hues). A repo with a picture has the picture's.
 * Recomputed only when the set of names or pictures changes.
 * @returns {Map<string, number>} name → oklch hue
 */
const use_repo_hues = () => {
    const { rows, fleet } = use_model()
    const names = [ ...new Set( ( rows || [] ).map( row => row.repo ).filter( Boolean ) ) ].sort().join( `\n` )
    const pictured = JSON.stringify( ( rows || [] ).flatMap( ( { repo, repo_key } ) => repo && picture_of( fleet, repo_key ) ? [ [ repo, picture_of( fleet, repo_key ).hue ] ] : [] ) )
    return useMemo( () => new Map( [ ...repo_hues( names.split( `\n` ) ), ...JSON.parse( pictured ) ] ), [ names, pictured ] )
}

/**
 * The repo as a tinted pill, or `quiet` as a dot and gray text: the same repo name has the same color on every card,
 * and no two repos on screen share one while the palette lasts.
 * @param {Object} props
 * @param {Object} props.row - Thread row (`repo`)
 * @param {boolean} [props.quiet=false] - A dot and gray text (board cards)
 * @param {boolean} [props.plain=false] - Quiet, without the dot: the card shows the repo's picture
 */
export function RepoPill( { row, quiet = false, plain = false, ...props } ) {

    const hues = use_repo_hues()
    if( !row?.repo ) return null

    const hue = hues.get( row.repo ) ?? repo_hue( row.repo )
    const Look = quiet ? Dotted : Pill
    return <Look data-plain={ plain || undefined } data-repo-pill="" style={ { '--hue': hue } } { ...props }>{ row.repo }</Look>
}
