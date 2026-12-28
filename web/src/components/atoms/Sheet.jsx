import { useEffect, useRef } from 'react'
import { X } from 'lucide-react'
import styled, { keyframes } from 'styled-components'
import { Button } from './Button.jsx'

const rise = keyframes`
    from { opacity: 0; transform: translateY(8px); }
    to { opacity: 1; transform: none; }
`

const Dialog = styled.dialog`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    box-shadow: 0 18px 48px rgb(0 0 0 / 24%);
    color: var(--text);
    max-height: min(${ ( { $max_height } ) => $max_height }, calc(100dvh - 2rem));
    max-width: calc(100vw - 2rem);
    overflow: auto;
    padding: 0;
    /* Keep focused/scrolled controls clear of the sticky footer (and desktop header; phone RepoPicker sets its own scroll-margin-top) */
    scroll-padding-bottom: 5rem;
    @media (min-width: 48rem) { scroll-padding-top: 4rem; }
    width: ${ ( { $width } ) => $width };

    &[open] { animation: ${ rise } 500ms cubic-bezier(0.2, 0.8, 0.2, 1); }
    &::backdrop { background: rgb(0 20 28 / 45%); }

    > header {
        align-items: center;
        background: var(--surface);
        border-bottom: 1px solid var(--line);
        display: flex;
        gap: 0.75rem;
        justify-content: space-between;
        padding: 0.5rem 0.75rem 0.5rem 1.25rem;
        position: sticky;
        top: 0;
        z-index: 4;
    }
    > header h2 { font-size: 1.125rem; margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > header > div { align-items: center; display: flex; flex-shrink: 0; gap: 0.25rem; }
    > section { display: grid; gap: 1rem; grid-template-columns: minmax(0, 1fr); padding: 1.25rem; }

    /* Phone: a bottom sheet, lifted above the soft keyboard (--keyboard, see use_keyboard) */
    @media (max-width: 47.99rem) {
        border-radius: 0.75rem 0.75rem 0 0;
        margin: auto 0 var(--keyboard, 0px);
        max-height: calc(var(--visible, 100dvh) - 2.5rem);
        max-width: 100vw;
        padding-bottom: env(safe-area-inset-bottom);
        width: 100vw;
    }

    /* Anchored: a dropdown at the button that opened it (use_anchor places it), nothing dimmed */
    ${ ( { $anchored } ) => $anchored && `
        box-shadow: 0 8px 24px rgb(0 0 0 / 16%);
        inset: 3.5rem 1rem auto auto;
        margin: 0;

        &[open] { animation-duration: 160ms; }
        &::backdrop { background: transparent; }
        > section { padding: 0.75rem; }
    ` }

    /* Full: a near-fullscreen peek whose body fills the height (the terminal) */
    ${ ( { $full } ) => $full && `
        height: 92dvh;
        max-height: 92dvh;
        overflow: hidden;
        width: 94vw;

        &[open] { display: flex; flex-direction: column; }
        > section { display: flex; flex: 1; flex-direction: column; gap: 0.75rem; min-height: 0; overflow-y: auto; padding: 0.75rem 1rem 1rem; }

        /* Phones: the whole visible screen, clear of the notch, home bar and soft keyboard */
        @media (max-width: 47.99rem) {
            border: 0;
            border-radius: 0;
            height: var(--visible, 100dvh);
            margin: auto 0 var(--keyboard, 0px);
            max-height: var(--visible, 100dvh);
            padding: env(safe-area-inset-top) env(safe-area-inset-right) env(safe-area-inset-bottom) env(safe-area-inset-left);
        }
    ` }
`

/**
 * Soft keyboard on the dialog, for browsers that overlay it without shrinking
 * the layout viewport (iOS; `dvh` ignores it): `--keyboard` is the layout
 * viewport below what is visible (the sheet's bottom margin), `--visible` the
 * visible height (its max height, so a panned page never hides the header).
 * Pinch-zoom shrinks the visual viewport too, so a zoomed page counts as no keyboard.
 * @param {Object} ref - Dialog ref
 */
const use_keyboard = ref => useEffect( () => {

    const viewport = window.visualViewport
    if( !viewport ) return

    let last = null
    const measure = () => {
        const zoomed = viewport.scale > 1.01
        const covered = zoomed ? 0 : Math.max( 0, Math.round( window.innerHeight - viewport.height - viewport.offsetTop ) )
        const visible = zoomed ? null : Math.round( viewport.height )
        const key = `${ covered }/${ visible }`
        if( key === last ) return
        last = key
        ref.current?.style.setProperty( `--keyboard`, `${ covered }px` )
        if( visible ) ref.current?.style.setProperty( `--visible`, `${ visible }px` )
        else ref.current?.style.removeProperty( `--visible` )
    }

    measure()
    viewport.addEventListener( `resize`, measure )
    viewport.addEventListener( `scroll`, measure )
    return () => {
        viewport.removeEventListener( `resize`, measure )
        viewport.removeEventListener( `scroll`, measure )
    }

}, [] )

/**
 * Keep the dialog right under the button that opened it as the window changes size.
 * Never over the button, unlike a menu: a double click must not land on what it opens.
 * In a short window it scrolls instead.
 * @param {Object} ref - Dialog ref
 * @param {Element} [anchor] - The button; none leaves the dialog centered
 */
const use_anchor = ( ref, anchor ) => useEffect( () => {

    if( !anchor ) return
    const { style } = ref.current

    const measure = () => {
        // The button is gone (another layout took over): stay put, or in the corner by the header
        if( !anchor.isConnected ) return
        const { bottom, right } = anchor.getBoundingClientRect()
        const top = bottom + 4
        Object.assign( style, { top: `${ top }px`, right: `${ window.innerWidth - right }px`, maxHeight: `calc(100dvh - ${ top + 8 }px)` } )
    }

    measure()
    window.addEventListener( `resize`, measure )
    return () => {
        window.removeEventListener( `resize`, measure )
        Object.assign( style, { top: ``, right: ``, maxHeight: `` } )
    }

}, [ anchor ] )

/**
 * Modal sheet on the native <dialog>: focus trap, Escape and focus return.
 * A child marked `data-autofocus` gets focus on open (else the first control).
 * Centered on desktop (unless anchored), a bottom sheet on phones.
 * @param {Object} props
 * @param {string} props.title - Heading and accessible name
 * @param {Function} props.close - Called on Escape, backdrop or ×
 * @param {string} [props.width='34rem']
 * @param {string} [props.max_height='52rem']
 * @param {boolean} [props.full=false] - Near-fullscreen (whole screen on phones); the body fills it
 * @param {boolean} [props.away=false] - Off the screen but kept, as it was left: what it asked for is on its way
 * @param {Element} [props.anchor] - Desktop only: open as a dropdown under this button, without the header: the content brings its own way out
 * @param {Object} [props.actions] - Extra header controls, left of ×
 */
export function Sheet( { title, close, width = `34rem`, max_height = `52rem`, full = false, away = false, anchor = null, actions = null, children } ) {
    const ref = useRef( null )
    const close_ref = useRef( close )
    close_ref.current = close
    use_keyboard( ref )
    use_anchor( ref, anchor )

    useEffect( () => {
        const dialog = ref.current
        // Opened from inside a ▾ menu (a shortcut): that menu closes, so return to its trigger
        const in_menu = document.activeElement?.closest?.( `[role="menu"]` )
        const previous = in_menu ? document.querySelector( `[aria-haspopup="menu"][aria-expanded="true"]` ) || document.activeElement : document.activeElement
        dialog.showModal()
        // showModal focuses the first control (×), undoing React's autoFocus:
        // a sheet's preferred control (a confirm's action) takes focus back
        dialog.querySelector( `[data-autofocus]` )?.focus()
        return () => {
            // Put away earlier: the focus went back then, and may be somewhere else by now
            if( !dialog.open ) return
            dialog.close()
            // The opener can be gone (a pill that became a button once prompts were saved):
            // stay inside the sheet underneath, if any, so its keyboard shortcuts still work
            if( previous?.isConnected ) return previous.focus?.()
            const below = [ ...document.querySelectorAll( `dialog[open]` ) ].at( -1 )
            below?.querySelector( `textarea, input, button` )?.focus()
        }
    }, [] )

    useEffect( () => {
        if( away ) ref.current.close()
        else if( !ref.current.open ) ref.current.showModal()
    }, [ away ] )

    // Backdrop clicks land on the dialog element itself, outside its box
    const on_backdrop = event => {
        if( event.target !== ref.current ) return false
        const { left, right, top, bottom } = ref.current.getBoundingClientRect()
        return event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom
    }
    // Only a click that also started there closes: a sheet that shrinks mid-tap never
    // turns a tap on one of its buttons into a dismissal
    const pressed_ref = useRef( false )
    const press = event => {
        pressed_ref.current = on_backdrop( event )
    }
    const dismiss = event => pressed_ref.current && on_backdrop( event ) && close()

    const cancel = event => {
        event.preventDefault()
        close_ref.current()
    }

    return <Dialog $anchored={ Boolean( anchor ) } $full={ full } $max_height={ max_height } $width={ width } aria-label={ title } onCancel={ cancel } onClick={ dismiss } onPointerDown={ press } ref={ ref }>
        { !anchor && <header>
            <h2 title={ title }>{ title }</h2>
            <div>
                { actions }
                <Button $bare $icon aria-label="Close" onClick={ close } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
            </div>
        </header> }
        <section>{ children }</section>
    </Dialog>
}
