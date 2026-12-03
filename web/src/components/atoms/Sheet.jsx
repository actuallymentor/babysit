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
    max-height: min(52rem, calc(100dvh - 2rem));
    max-width: calc(100vw - 2rem);
    overflow: auto;
    padding: 0;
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
        z-index: 1;
    }
    > header h2 { font-size: 1.125rem; margin: 0; }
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
 * Modal sheet on the native <dialog>: focus trap, Escape and focus return.
 * Centered on desktop, a bottom sheet on phones.
 * @param {Object} props
 * @param {string} props.title - Heading and accessible name
 * @param {Function} props.close - Called on Escape, backdrop or ×
 * @param {string} [props.width='34rem']
 */
export function Sheet( { title, close, width = `34rem`, children } ) {
    const ref = useRef( null )
    const close_ref = useRef( close )
    close_ref.current = close
    use_keyboard( ref )

    useEffect( () => {
        const dialog = ref.current
        const previous = document.activeElement
        dialog.showModal()
        return () => {
            dialog.close()
            previous?.focus?.()
        }
    }, [] )

    // Backdrop clicks land on the dialog element itself, outside its box
    const dismiss = event => {
        if( event.target !== ref.current ) return
        const { left, right, top, bottom } = ref.current.getBoundingClientRect()
        if( event.clientX < left || event.clientX > right || event.clientY < top || event.clientY > bottom ) close()
    }

    const cancel = event => {
        event.preventDefault()
        close_ref.current()
    }

    return <Dialog $width={ width } aria-label={ title } onCancel={ cancel } onClick={ dismiss } ref={ ref }>
        <header>
            <h2>{ title }</h2>
            <Button $bare $icon aria-label="Close" onClick={ close } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </header>
        <section>{ children }</section>
    </Dialog>
}
