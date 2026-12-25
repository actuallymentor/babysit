import { useState } from 'react'
import { ImageOff } from 'lucide-react'
import styled from 'styled-components'
import { Sheet } from '../atoms/Sheet.jsx'

// A fixed height: the conversation never jumps when a picture lands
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
    const [ gone, set_gone ] = useState( false )
    // The host keeps files for as long as Settings › Files says
    if( gone ) return <span title="This image is no longer stored"><ImageOff aria-hidden="true" strokeWidth={ 1.5 } />{ name }</span>
    return <button aria-label={ `Open ${ name }` } onClick={ open } title={ name } type="button">
        <img alt="" loading="lazy" onError={ () => set_gone( true ) } src={ src } />
    </button>
}

/**
 * The images sent with a message. A tap shows one whole.
 * @param {Object} props
 * @param {{ name: string, src: string }[]} props.images
 * @param {boolean} [props.small=false] - On a reply's card, where the message is only quoted
 */
export function MessageImages( { images, small = false } ) {
    const [ opened, set_opened ] = useState( null )
    if( !images.length ) return null
    return <>
        <Strip $small={ small } data-images>
            { images.map( ( image, index ) => <Thumbnail key={ `${ index }-${ image.src }` } { ...image } open={ () => set_opened( image ) } /> ) }
        </Strip>
        { opened && <Sheet close={ () => set_opened( null ) } max_height="100dvh" title={ opened.name } width="60rem">
            <Whole alt={ opened.name } src={ opened.src } />
        </Sheet> }
    </>
}
