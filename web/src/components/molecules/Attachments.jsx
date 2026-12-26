import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { Check, ChevronDown, File as FileIcon, LoaderCircle, Paperclip, X } from 'lucide-react'
import styled, { keyframes } from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { place, use_menu_keys } from './Popover.jsx'
import { disk_size } from '../../modules/format.js'
import { image_url, is_image_name } from '../../modules/images.js'

const turn = keyframes`to { transform: rotate(360deg); }`

// One line, however many: it swipes
const Line = styled.ul`
    display: flex;
    gap: 0.5rem;
    list-style: none;
    margin: 0;
    overflow-x: auto;
    /* Room for a focus ring, which the scrolling would cut */
    padding: 0.125rem;
    scrollbar-width: thin;

    > li { flex: none; position: relative; width: 4.25rem; }
    > li > div {
        align-items: center;
        background: var(--hover);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        color: var(--muted);
        display: flex;
        flex-direction: column;
        font-size: 0.75rem;
        font-weight: 600;
        height: 3.5rem;
        justify-content: center;
        overflow: hidden;
        position: relative;
    }
    > li > div > img { height: 100%; object-fit: cover; object-position: top; width: 100%; }
    > li > div > svg { height: 1.125rem; width: 1.125rem; }
    > li > span { color: var(--muted); display: block; font-size: 0.75rem; line-height: 1.4; overflow: hidden; text-align: center; text-overflow: ellipsis; white-space: nowrap; }

    /* Still on its way: a veil with a spinner */
    > li > div > i { align-items: center; background: color-mix(in srgb, var(--surface) 70%, transparent); color: var(--primary); display: flex; inset: 0; justify-content: center; position: absolute; }
    > li > div > i > svg { animation: ${ turn } 1s linear infinite; height: 1.25rem; width: 1.25rem; }
    @media (prefers-reduced-motion: reduce) { > li > div > i > svg { animation: none; } }

    > li > button {
        align-items: center;
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 50%;
        color: var(--text);
        cursor: pointer;
        display: flex;
        height: 1.25rem;
        justify-content: center;
        padding: 0;
        position: absolute;
        right: 0.125rem;
        top: 0.125rem;
        width: 1.25rem;
    }
    /* The corner takes the tap, not just the small circle */
    > li > button::after { content: ''; height: 2.25rem; position: absolute; right: -0.25rem; top: -0.25rem; width: 2.25rem; }
    > li > button > svg { height: 0.75rem; width: 0.75rem; }
    > li > button:disabled { cursor: not-allowed; opacity: 0.55; }
`

const extension_of = name => name.match( /\.([a-z0-9]{1,5})$/i )?.[ 1 ].toUpperCase()

/**
 * The files of a message: a picture or its type, the name below, × to take one off.
 * @param {Object} props
 * @param {Object} props.files - From use_attachments
 * @param {boolean} props.disabled - While sending
 */
export function FileTiles( { files: { items, uploading, remove }, disabled } ) {
    // One just added shows, however many are in front of it
    const line_ref = useRef( null )
    const count_ref = useRef( 0 )
    useEffect( () => {
        if( items.length > count_ref.current ) line_ref.current.scrollLeft = line_ref.current.scrollWidth
        count_ref.current = items.length
    }, [ items.length ] )

    if( !items.length ) return null
    // data-unsaved: an upload still running can't be carried over, so updates wait for it
    return <Line aria-label="Attached files" data-files data-unsaved={ uploading || undefined } ref={ line_ref }>
        { items.map( item => {
            const busy = !item.id && !item.sha256 && !item.line
            return <li aria-busy={ busy } data-file={ item.name } key={ item.key } title={ item.name }>
                <div>
                    { item.preview
                        ? <img alt="" onError={ event => event.currentTarget.hidden = true } src={ item.preview } />
                        : <><FileIcon aria-hidden="true" strokeWidth={ 1.5 } />{ extension_of( item.name ) }</> }
                    { busy && <i><LoaderCircle aria-hidden="true" strokeWidth={ 2 } /><span className="visually-hidden">Uploading</span></i> }
                </div>
                <span>{ item.name }</span>
                <button aria-label={ `Remove ${ item.name }` } disabled={ disabled } onClick={ () => remove( item ) } type="button"><X aria-hidden="true" strokeWidth={ 2 } /></button>
            </li>
        } ) }
    </Line>
}

// Paperclip and its ▾ read as one control
const Pair = styled.div`
    display: inline-flex;
    flex-shrink: 0;

    > button:nth-of-type(2) { margin-left: -0.375rem; width: 1.5rem; }
`

// In the top layer, so neither a sheet nor a scrolling box can cut it off
const Recent = styled.div`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    bottom: auto;
    box-shadow: 0 8px 24px rgb(0 0 0 / 16%);
    color: var(--text);
    left: auto;
    margin: 0;
    max-width: calc(100vw - 1rem);
    overscroll-behavior-y: contain;
    padding: 0.25rem;
    position: fixed;
    width: 18rem;
    z-index: 70;

    &:focus { outline: none; }
    > b { color: var(--muted); display: block; font-size: 0.6875rem; font-weight: 700; letter-spacing: 0.04em; padding: 0.5rem 0.625rem 0.125rem; text-transform: uppercase; }
    > button { align-items: center; background: none; border: 0; border-radius: 0.5rem; color: var(--text); cursor: pointer; display: flex; font: inherit; font-size: 0.9375rem; gap: 0.625rem; min-height: 2.75rem; padding: 0 0.625rem; text-align: left; width: 100%; }
    > button:hover:not(:disabled), > button:focus-visible { background: var(--hover); outline: none; }
    > button:disabled { cursor: not-allowed; opacity: 0.55; }
    > button > span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > button > small { color: var(--muted); font-size: 0.75rem; }
    > button > svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    > button > img { border-radius: 0.1875rem; flex-shrink: 0; height: 1.75rem; object-fit: cover; width: 1.75rem; }
    > button > i { border: 1.5px solid var(--border); border-radius: 0.25rem; display: grid; flex-shrink: 0; height: 1.125rem; place-items: center; width: 1.125rem; }
    > button > i > svg { height: 0.75rem; stroke-width: 3; width: 0.75rem; }
    > button[aria-checked='true'] > i { background: var(--primary); border-color: var(--primary); color: var(--on-primary); }
    > button:last-child { border-radius: 0 0 0.5rem 0.5rem; border-top: 1px solid var(--line); color: var(--primary); font-weight: 600; justify-content: center; margin-top: 0.25rem; }
    @media (forced-colors: active) { > button:focus-visible { outline: 2px solid Highlight; } }
`

// The recent files, open until Done: several can go along
function RecentMenu( { files: { recent, full, toggle }, trigger_ref, close } ) {
    const menu_ref = useRef( null )
    const [ position, set_position ] = useState( null )

    useLayoutEffect( () => {
        const menu = menu_ref.current
        // Older browsers: a fixed box, which is all right outside a sheet that scrolls
        menu.showPopover?.()
        const update = () => trigger_ref.current && set_position( place( trigger_ref.current.getBoundingClientRect(), menu.scrollHeight, menu.offsetWidth ) )
        update()
        // A tile that comes or goes moves the paperclip; so does a keyboard
        const observer = new ResizeObserver( update )
        observer.observe( menu )
        observer.observe( trigger_ref.current.closest( `form` ) )
        window.addEventListener( `resize`, update )
        window.addEventListener( `scroll`, update, true )
        window.visualViewport?.addEventListener( `resize`, update )
        return () => {
            observer.disconnect()
            window.removeEventListener( `resize`, update )
            window.removeEventListener( `scroll`, update, true )
            window.visualViewport?.removeEventListener( `resize`, update )
        }
    }, [] )

    use_menu_keys( { open: true, close, trigger_ref, menu_ref } )

    const done = () => {
        trigger_ref.current?.focus()
        close()
    }

    return <Recent aria-label="Recent files" popover="manual" ref={ menu_ref } role="menu" style={ position || { visibility: `hidden` } } tabIndex={ -1 }>
        <b aria-hidden="true">Recent</b>
        { recent.map( file => <button aria-checked={ Boolean( file.item ) } data-recent={ file.name } disabled={ full && !file.item } key={ file.sha256 } onClick={ () => toggle( file ) } role="menuitemcheckbox" type="button">
            <i>{ file.item && <Check aria-hidden="true" /> }</i>
            { is_image_name( file.name ) ? <img alt="" onError={ event => event.currentTarget.hidden = true } src={ image_url( file.sha256 ) } /> : <FileIcon aria-hidden="true" strokeWidth={ 1.5 } /> }
            <span>{ file.name }</span>
            <small>{ disk_size( file.size ) }</small>
        </button> ) }
        <button onClick={ done } role="menuitem" type="button">Done</button>
    </Recent>
}

/**
 * Paperclip: straight to the device's files. The ▾ beside it, once there are any, ticks recent ones.
 * @param {Object} props
 * @param {Object} props.files - From use_attachments
 * @param {boolean} [props.shown=true] - The input stays without the buttons: iOS hides the box's tools while a picker is open, and the pick still needs it
 * @param {boolean} [props.disabled=false]
 */
export function AttachButton( { files, shown = true, disabled = false } ) {
    const [ open, set_open ] = useState( false )
    const input_ref = useRef( null )
    const trigger_ref = useRef( null )
    const label = files.any ? `Attach files` : `Attach images`

    return <>
        <input
            accept={ files.any ? undefined : `image/png,image/jpeg,image/webp,image/gif` }
            hidden
            multiple
            onChange={ event => {
                const picked = [ ...event.target.files ]
                event.target.value = ``
                files.add( picked )
            } }
            ref={ input_ref }
            type="file"
        />
        { shown && <Pair data-attach>
            <Button $bare $icon aria-label={ label } disabled={ disabled || files.full } onClick={ () => input_ref.current.click() } title={ label } type="button"><Paperclip aria-hidden="true" strokeWidth={ 1.5 } /></Button>
            { files.recent.length > 0 && <Button $bare $icon aria-expanded={ open } aria-haspopup="menu" aria-label="Recent files" disabled={ disabled } onClick={ () => set_open( !open ) } ref={ trigger_ref } title="Recent files" type="button"><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
            { open && !disabled && files.recent.length > 0 && <RecentMenu close={ () => set_open( false ) } files={ files } trigger_ref={ trigger_ref } /> }
        </Pair> }
    </>
}

const Area = styled.div`
    align-items: center;
    background: color-mix(in srgb, var(--surface) 88%, var(--accent));
    border: 2px dashed var(--primary);
    border-radius: inherit;
    color: var(--primary);
    display: flex;
    font-weight: 600;
    gap: 0.5rem;
    inset: 0;
    justify-content: center;
    /* The box underneath gets the drop */
    pointer-events: none;
    position: absolute;
    z-index: 5;

    > svg { height: 1.25rem; width: 1.25rem; }
`

/** Over a message box while files hang over it. The box is `position: relative`. */
export const DropArea = ( { count } ) => count > 0 && <Area data-drop role="status"><Paperclip aria-hidden="true" strokeWidth={ 1.5 } />Drop { count === 1 ? `the file` : `${ count } files` } to attach</Area>
