import styled from 'styled-components'
import { repo_hue } from '../../modules/repos.js'

// Soft tint in the repo's hue; the theme sets lightness and chroma (--repo-fill, --repo-ink)
const Pill = styled.small`
    background: oklch(var(--repo-fill) ${ ( { $hue } ) => $hue });
    border-radius: 999px;
    color: oklch(var(--repo-ink) ${ ( { $hue } ) => $hue });
    font-size: 0.75rem;
    font-weight: 600;
    justify-self: start;
    line-height: 1.5;
    max-width: 100%;
    overflow: hidden;
    padding: 0 0.5rem;
    text-overflow: ellipsis;
    white-space: nowrap;
`

/**
 * The repo as a tinted pill: the same repo has the same color on every card.
 * @param {Object} props
 * @param {Object} props.row - Thread row (`repo`, `repo_key`)
 */
export function RepoPill( { row, ...props } ) {
    if( !row?.repo ) return null
    return <Pill $hue={ repo_hue( row.repo_key || row.repo ) } { ...props }>{ row.repo }</Pill>
}
