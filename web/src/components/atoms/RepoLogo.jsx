import { useEffect, useState } from 'react'
import styled from 'styled-components'
import { load_logo, ready_logo } from '../../modules/logos.js'
import { use_store } from '../../modules/store.js'
import { select_model } from '../../modules/triage.js'

/** The logo's side, and how far from the card's edge it sits. Titles and details line up after both. */
export const LOGO_SIZE = `1.875rem`
export const LOGO_INSET = `0.5rem`

// App icons bring their own shape and fill it; the others sit on a tile.
// The letter is in the repository's color, `--hue` from the card around it
const Tile = styled.span`
    align-items: center;
    background: ${ ( { $tile } ) => ( { letter: `var(--soft)`, light: `#fff`, dark: `#1a2b33` } )[ $tile ] || `transparent` };
    border-radius: 0.4375rem;
    color: var(--muted);
    display: inline-flex;
    flex-shrink: 0;
    font-family: Montserrat, sans-serif;
    font-size: 0.9375rem;
    font-weight: 600;
    height: ${ LOGO_SIZE };
    justify-content: center;
    line-height: 1;
    position: relative;
    width: ${ LOGO_SIZE };

    @supports (color: oklch(50% 0.1 200)) {
        ${ ( { $tile } ) => $tile === `letter` && `background: oklch(var(--repo-fill) var(--hue)); color: oklch(var(--repo-ink) var(--hue));` }
    }

    /* The state covers the lower right corner: the letter makes room */
    > [aria-hidden]:not(:last-child) { transform: translate(-0.1875rem, -0.1875rem); }
    img { border-radius: inherit; display: block; height: 100%; object-fit: contain; width: 100%; }
    ${ ( { $tile } ) => [ `light`, `dark` ].includes( $tile ) && `img { border-radius: 0; height: calc(100% - 4px); width: calc(100% - 4px); }` }
`

// The gap around the state is the card's own color, so it reads as cut out of the logo
const Corner = styled.span`
    background: var(--behind, var(--surface));
    border-radius: 999px;
    bottom: -0.3125rem;
    display: flex;
    padding: 2px;
    position: absolute;
    right: -0.3125rem;
`

/**
 * Which project a card is about: its logo, or its first letter in its color while it has none.
 * @param {Object} props
 * @param {string} [props.repo] - Repo display name
 * @param {string} [props.repo_key] - Its key in `fleet.logos`
 * @param {React.ReactNode} [props.children] - What sits on its corner: the thread's state
 */
export function RepoLogo( { repo, repo_key, children } ) {

    const id = use_store( state => select_model( state ).fleet?.logos?.[ repo_key ] )
    const [ , redraw ] = useState()
    const logo = id ? ready_logo( id ) : null

    useEffect( () => {
        if( !id ) return
        let current = true
        // Also when another card just had it loaded, between this one's render and now
        const load = () => load_logo( id ).then( () => current && redraw( {} ) )
        load()
        // It may have failed for want of a connection
        window.addEventListener( `online`, load )
        return () => {
            current = false
            window.removeEventListener( `online`, load )
        }
    }, [ id ] )

    // Nothing for the moment it takes to load: a letter would flash
    const tile = logo ? logo.tile : logo === null ? `letter` : null

    // The repo's name is under the title: this only repeats it
    return <Tile $tile={ tile } data-logo={ logo ? id : `` } data-tile={ tile }>
        { logo && <img alt="" draggable={ false } src={ logo.src } /> }
        { tile === `letter` && <span aria-hidden="true">{ [ ...repo || `?` ][ 0 ].toUpperCase() }</span> }
        { children && <Corner>{ children }</Corner> }
    </Tile>

}
