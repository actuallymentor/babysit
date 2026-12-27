import { useState } from 'react'
import styled, { css } from 'styled-components'
import { use_reduced_motion } from '../../hooks/use_media.js'
import { picture_of, picture_url } from '../../modules/pictures.js'
import { use_model } from '../../modules/triage.js'

// The background every picture has shows until it is loaded, and stays when it can't be.
// The thin edge keeps it apart from a dark page
const Frame = styled.span`
    background: #002b36;
    border-radius: 0.5625rem;
    display: block;
    flex-shrink: 0;
    overflow: hidden;
    position: relative;

    &::after { border-radius: inherit; box-shadow: inset 0 0 0 1px rgb(255 255 255 / 12%); content: ''; inset: 0; position: absolute; }
    img { display: block; height: 100%; object-fit: cover; width: 100%; }
`

/** A repository's picture, or null. */
export const use_picture = repo_key => picture_of( use_model().fleet, repo_key )

/**
 * A repository's picture. Decoration: the repository's name is always written near it.
 * Only ever an <img>: nothing in a drawing can run or load anything there.
 * @param {Object} props
 * @param {{ id: string }} props.picture - From use_picture
 * @param {boolean} [props.moving=false] - Someone works in it
 */
export function RepoPicture( { picture, moving = false, ...props } ) {

    // Decided here: a browser does not always tell a drawing in an <img> about reduced motion
    const reduced = use_reduced_motion()
    const moves = moving && !reduced
    const src = picture_url( picture.id, moves )
    const [ broken, set_broken ] = useState( null )

    return <Frame aria-hidden="true" data-moving={ moves || undefined } data-picture={ picture.id } { ...props }>
        { broken !== src && <img alt="" draggable={ false } onError={ () => set_broken( src ) } src={ src } /> }
    </Frame>
}

// Where a card's text starts: the picture's 4rem and a gap
export const TEXT_LEFT = `4.75rem`

/**
 * Room for the picture that fills a card's left side. The picture is as tall as this element.
 * On a card that is a link or a button, it goes on that: the gap beside the picture has to work too.
 */
export const beside_picture = css`
    min-height: 4rem;
    padding-left: ${ TEXT_LEFT };
    position: relative;
`

/** For a card's head with something under it: only the card's own corners are round. */
export const square_foot = css`[data-avatar] > [data-picture] { border-bottom-left-radius: 0; }`

const Face = styled.span`
    bottom: 0;
    left: 0;
    position: absolute;
    top: 0;
    width: 4rem;

    /* The card's radius, less its border */
    > [data-picture] { border-radius: 0.5625rem 0 0 0.5625rem; height: 100%; }
`

const Badge = styled.span`
    background: var(--surface);
    border-radius: 50%;
    bottom: 0.25rem;
    box-shadow: 0 0 0 2px var(--surface);
    display: grid;
    height: 1.25rem;
    place-items: center;
    position: absolute;
    right: 0.25rem;
    width: 1.25rem;

    && svg { height: 0.8125rem; width: 0.8125rem; }
    > svg { color: var(--muted); }
    && > [data-state] { height: 100%; width: 100%; }
    && > [data-state] svg { stroke-width: 2.25; }
    /* This small a pale tint is lost: the status color fills the badge. Snoozed stays an outline: it rests */
    && > [data-state]:not([data-hollow]) { background: currentColor; svg { color: var(--surface); } }
`

/**
 * The picture on a board card: it fills the card's left side, edge to edge, with the status as a badge on its lower right corner.
 * The card makes the room for it with `beside_picture`.
 * @param {Object} props
 * @param {{ id: string }|null} props.picture - Without one the status shows alone, as it always did
 * @param {boolean} [props.moving=false]
 * @param {Object} props.children - The status icon; with a picture, `bare`: the agent's logo goes on the line under the title
 */
export const RepoAvatar = ( { picture, moving, children } ) => picture
    ? <Face data-avatar=""><RepoPicture moving={ moving } picture={ picture } /><Badge>{ children }</Badge></Face>
    : children
