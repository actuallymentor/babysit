import { useState } from 'react'
import styled from 'styled-components'
import { AgentMark, has_logo } from './AgentMark.jsx'
import { use_reduced_motion } from '../../hooks/use_media.js'
import { picture_of, picture_url } from '../../modules/pictures.js'
import { use_model } from '../../modules/triage.js'

// The picture's own color shows until it is loaded, and stays when it can't be
const Frame = styled.span`
    background: var(--soft);
    border-radius: 0.5625rem;
    display: block;
    flex-shrink: 0;
    overflow: hidden;

    @supports (color: oklch(50% 0.1 200)) { background: oklch(66% 0.1 var(--hue)); }
    img { display: block; height: 100%; object-fit: cover; width: 100%; }
`

/** A repository's picture, or null. */
export const use_picture = repo_key => picture_of( use_model().fleet, repo_key )

/**
 * A repository's picture. Decoration: the repository's name is always written near it.
 * Only ever an <img>: nothing in a drawing can run or load anything there.
 * @param {Object} props
 * @param {{ id: string, hue: number }} props.picture - From use_picture
 * @param {boolean} [props.moving=false] - Someone works in it
 */
export function RepoPicture( { picture, moving = false, ...props } ) {

    // Decided here: a browser does not always tell a drawing in an <img> about reduced motion
    const reduced = use_reduced_motion()
    const moves = moving && !reduced
    const src = picture_url( picture.id, moves )
    const [ broken, set_broken ] = useState( null )

    return <Frame aria-hidden="true" data-moving={ moves || undefined } data-picture={ picture.id } style={ { '--hue': picture.hue } } { ...props }>
        { broken !== src && <img alt="" draggable={ false } onError={ () => set_broken( src ) } src={ src } /> }
    </Frame>
}

const Face = styled.span`
    display: block;
    flex-shrink: 0;
    position: relative;

    > [data-picture] { height: 2.25rem; width: 2.25rem; }
    /* The status has the right corner */
    > [data-agent] { left: -0.3125rem; right: auto; }
`

const Badge = styled.span`
    background: var(--surface);
    border-radius: 50%;
    bottom: -0.3125rem;
    box-shadow: 0 0 0 2px var(--surface);
    display: grid;
    height: 1.25rem;
    place-items: center;
    position: absolute;
    right: -0.375rem;
    width: 1.25rem;

    && svg { height: 0.8125rem; width: 0.8125rem; }
    > svg { color: var(--muted); }
    && > [data-state] { height: 100%; width: 100%; }
    && > [data-state] svg { stroke-width: 2.25; }
    /* This small a pale tint is lost: the status color fills the badge. Snoozed stays an outline: it rests */
    && > [data-state]:not([data-hollow]) { background: currentColor; svg { color: var(--surface); } }
`

/**
 * The picture as a profile picture on a board card: the status as a badge on its right corner,
 * the agent's logo on its left one.
 * @param {Object} props
 * @param {{ id: string, hue: number }|null} props.picture - Without one the status shows alone, as it always did
 * @param {boolean} [props.moving=false]
 * @param {string} [props.agent] - Whose thread it is; with a picture, the status icon goes `bare`
 * @param {Object} props.children - The status icon
 */
export const RepoAvatar = ( { picture, moving, agent, children } ) => picture
    ? <Face data-avatar=""><RepoPicture moving={ moving } picture={ picture } />{ has_logo( agent ) && <AgentMark agent={ agent } /> }<Badge>{ children }</Badge></Face>
    : children
