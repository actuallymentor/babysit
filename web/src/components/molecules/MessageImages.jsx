import { useEffect, useRef, useState } from 'react'
import { ImageOff } from 'lucide-react'
import styled from 'styled-components'
import { Sheet } from '../atoms/Sheet.jsx'
import { set_ui } from '../../modules/store.js'

// The host looks for new images every 3 seconds (src/web_host/serve.js PUBLISH_MS)
const RETRY_MS = 4_000

// A fixed height, so a picture that lands moves little
const Strip = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;

    * + & { margin-top: 0.5rem; }

    > button {
        background: var(--soft);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        cursor: zoom-in;
        height: ${ ( { $small } ) => $small ? `4.5rem` : `9rem` };
        max-width: 100%;
        min-width: ${ ( { $small } ) => $small ? `4.5rem` : `6rem` };
        overflow: hidden;
        padding: 0;
    }
    > button > img { display: block; height: 100%; max-width: 100%; min-width: 100%; object-fit: cover; }
    > span { align-items: center; color: var(--muted); display: inline-flex; font-size: 0.8125rem; gap: 0.375rem; min-width: 0; overflow-wrap: anywhere; }
    > span > svg { flex-shrink: 0; height: 1rem; width: 1rem; }
`

const Whole = styled.img`
    display: block;
    height: auto;
    justify-self: center;
    max-height: calc(100dvh - 9rem);
    max-width: 100%;
    object-fit: contain;
`

function Thumbnail( { name, src, open } ) {
    const [ tries, set_tries ] = useState( 0 )
    const timer = useRef( null )
    useEffect( () => () => clearTimeout( timer.current ), [] )
    // Once more a little later: a session from before 2.79 has its images offered by the host's next pass
    const failed = () => {
        if( tries ) return set_tries( 2 )
        timer.current = setTimeout( () => set_tries( 1 ), RETRY_MS )
    }
    // Mostly dropped by the host (Settings › Files), or the connection was gone
    if( tries > 1 ) return <span title="Image not available"><ImageOff aria-hidden="true" strokeWidth={ 1.5 } />{ name }</span>
    return <button aria-label={ `Open ${ name }` } onClick={ open } title={ name } type="button">
        <img alt="" key={ tries } loading="lazy" onError={ failed } src={ src } />
    </button>
}

/**
 * The images sent with a message. A tap shows one whole.
 * @param {Object} props
 * @param {{ name: string, src: string }[]} props.images
 * @param {boolean} [props.small=false] - On a reply's card, where the message is only quoted
 */
export function MessageImages( { images, small = false } ) {
    if( !images.length ) return null
    return <Strip $small={ small } data-images>
        { images.map( ( image, index ) => <Thumbnail key={ `${ index }-${ image.src }` } { ...image } open={ () => set_ui( { image } ) } /> ) }
    </Strip>
}

/** One image, whole. An overlay of its own: its message moves to another card when the turn ends. */
export function ImageSheet( { image: { name, src } } ) {
    const close = () => set_ui( { image: null } )
    return <Sheet close={ close } max_height="100dvh" title={ name } width="60rem">
        <Whole alt={ name } onError={ close } src={ src } />
    </Sheet>
}
