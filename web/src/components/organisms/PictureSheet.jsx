import { RefreshCw } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { RepoPicture } from '../atoms/RepoPicture.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { bring_back_picture, new_picture } from '../../modules/actions.js'
import { set_ui, use_store } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'

const Now = styled.div`
    align-items: center;
    display: grid;
    gap: 1rem;
    grid-template-columns: 7rem minmax(0, 1fr);

    > div:last-child { display: grid; gap: 0.625rem; justify-items: start; }
    p { color: var(--muted); font-size: 0.875rem; margin: 0; }
`

// Every picture in here is a square as wide as its place
const Square = styled( RepoPicture )`
    aspect-ratio: 1;
    border-radius: 0.75rem;
    width: 100%;
`

// Where the new one comes
const Waiting = styled.div`
    animation: sweep 1800ms linear infinite;
    aspect-ratio: 1;
    background: linear-gradient(100deg, var(--soft) 35%, var(--hover) 50%, var(--soft) 65%) 0 0 / 250% 100%;
    border-radius: 0.75rem;
    @keyframes sweep { from { background-position: 125% 0; } to { background-position: -125% 0; } }
    @media (prefers-reduced-motion: reduce) { animation: none; }
`

const Earlier = styled.div`
    display: grid;
    gap: 0.625rem;

    h3 { color: var(--muted); font: inherit; font-size: 0.875rem; margin: 0; }
    ul { display: grid; gap: 0.625rem; grid-template-columns: repeat(4, minmax(0, 1fr)); list-style: none; margin: 0; padding: 0; }
    button { background: none; border: 0; border-radius: 0.75rem; cursor: pointer; display: block; padding: 0; width: 100%; }
    button:hover:not(:disabled), button:focus-visible { box-shadow: 0 0 0 3px var(--accent); outline: none; }
    button:disabled { cursor: default; opacity: 0.6; }
`

/**
 * A repository's picture: draw another, or go back to an earlier one. Either way every thread
 * of the repository shows it at once.
 * @param {Object} props
 * @param {string} props.repo_key
 */
export function PictureSheet( { repo_key } ) {

    const { fleet } = use_model()
    // Kept in the store: closed and opened again, it still knows what is under way
    const busy = use_store( state => state.ui.picture_busy?.[ repo_key ] )
    const { [ repo_key ]: picture } = fleet?.pictures || {}
    const name = fleet?.repos.find( repo => repo.key === repo_key )?.name || `this repository`
    const drawing = busy === `drawing`

    return <Sheet close={ () => set_ui( { picture: null } ) } title={ `Picture of ${ name }` } width="24rem">
        <Now aria-busy={ drawing }>
            { drawing || !picture ? <Waiting data-waiting={ drawing || undefined } style={ drawing ? undefined : { animation: `none` } } /> : <Square picture={ picture } /> }
            <div>
                <p role="status">{ drawing ? `Drawing, usually less than a minute. You can close this.` : picture ? `In use on every ${ name } thread` : `No picture yet` }</p>
                <Button disabled={ Boolean( busy ) } onClick={ () => new_picture( repo_key ) } type="button"><RefreshCw aria-hidden="true" strokeWidth={ 1.5 } />New picture</Button>
            </div>
        </Now>
        { picture?.earlier.length > 0 && <Earlier>
            <h3 id="earlier-pictures">Earlier pictures: tap one to use it again</h3>
            <ul aria-labelledby="earlier-pictures">{ picture.earlier.map( earlier => <li key={ earlier.id }>
                <button aria-label={ `Use again: ${ earlier.subject || `an earlier picture` }` } disabled={ Boolean( busy ) } onClick={ () => bring_back_picture( repo_key, earlier.id ) } title={ earlier.subject || undefined } type="button"><Square picture={ earlier } /></button>
            </li> ) }</ul>
        </Earlier> }
    </Sheet>
}
