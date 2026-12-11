import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { StickyNote } from 'lucide-react'
import styled from 'styled-components'
import { MAX_NOTE_CHARACTERS, note_cap, note_of, set_note } from '../../modules/notes.js'
import { NoteText } from './NoteText.jsx'
import { get_state, set_ui, use_store } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { use_draft } from '../../hooks/use_draft.js'
import { ago } from '../../modules/format.js'

// A post-it: warm fill, no border, sits under the thread header
const Note = styled.section`
    background: var(--note);
    border-radius: 0.5rem;
    color: var(--note-text);
    display: grid;
    font-size: 0.875rem;
    gap: 0.25rem;
    margin-top: 0.25rem;
    padding: 0.5rem 0.75rem;

    /* Two lines by default; expanded, a long note scrolls inside the post-it instead of pushing the composer away */
    > p { margin: 0; max-height: 30vh; overflow-wrap: anywhere; overflow-y: auto; white-space: pre-wrap; }
    > p[data-clamped] { display: -webkit-box; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: 2; }
    > p a { color: inherit; text-decoration: underline; text-underline-offset: 2px; }
    > p { cursor: text; }
`

// "Show all" / "Show less" under a clamped note
const More = styled.button`
    background: none;
    border: 0;
    border-radius: 0.25rem;
    color: inherit;
    cursor: pointer;
    font: inherit;
    font-size: 0.75rem;
    font-weight: 700;
    justify-self: start;
    padding: 0 0.25rem;
    text-decoration: underline;
    text-underline-offset: 2px;

    &:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
`

// Threads whose note is expanded (thread → the text that was open), for this tab's lifetime
const expanded_threads = new Map()

const Head = styled.div`
    align-items: center;
    display: flex;
    font-size: 0.6875rem;
    font-weight: 700;
    gap: 0.375rem;
    letter-spacing: 0.04em;
    text-transform: uppercase;

    > svg { flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
    > span { align-items: center; display: inline-flex; gap: 0.25rem; letter-spacing: 0; margin-left: auto; opacity: 0.85; text-transform: none; }
    button { background: none; border: 0; border-radius: 0.25rem; color: inherit; cursor: pointer; font: inherit; font-weight: 700; padding: 0.125rem 0.25rem; text-decoration: underline; text-underline-offset: 2px; }
    button:hover { background: color-mix(in srgb, var(--note-text) 12%, transparent); }
    button:focus-visible { outline: 2px solid currentColor; outline-offset: 1px; }
`

// Typing pauses this long before the host gets the note
const SAVE_DELAY = 600

// The note edits in place: reads as text, takes a quiet field while you type. A long one scrolls inside the post-it
const Field = styled.textarea`
    background: color-mix(in srgb, var(--background) 55%, var(--note));
    border: 1px solid color-mix(in srgb, var(--note-text) 35%, transparent);
    border-radius: 0.375rem;
    color: inherit;
    font: inherit;
    margin: -0.25rem -0.375rem;
    max-height: 30vh;
    min-height: 1.5rem;
    overflow-wrap: anywhere;
    padding: 0.25rem 0.375rem;
    resize: none;

    &:focus { border-color: var(--note-text); outline: none; }
    &::placeholder { color: inherit; opacity: 0.6; }
    &[data-full] { overflow-y: auto; }
`

/**
 * The thread's note to self: a post-it under the header that saves as you type.
 * Reads as two lines until expanded ("Show all", remembered per thread), links
 * clickable; click the text (or the header's note icon, `n`, ⋯ → Add note) to
 * type in place. A pause saves; leaving the field saves and returns to reading.
 * Emptied, it is deleted only once you leave the field. Mount it with
 * `key={ thread_id }` so per-thread state resets. Notes live in the host's web
 * prefs only; the agent never sees them.
 * @param {Object} props
 * @param {string} props.thread_id - Thread
 */
export function NoteSticky( { thread_id } ) {

    const model = use_model()
    const note = note_of( model.prefs, thread_id )
    const editing = use_store( state => state.ui.note_edit === thread_id )
    // The open edit, `{ base, text }`: base is the note it started from. Kept across
    // an update reload (use_draft); leaving the field drops it
    const [ edit, set_edit ] = use_draft( `note:${ thread_id }`, null )
    // Until the open effect seeds it, the field shows the saved note (no blank first frame)
    const draft = edit?.text ?? note?.text ?? ``
    const set_draft = text => set_edit( current => ( { base: current?.base ?? note?.text ?? ``, text } ) )
    const field = useRef( null )
    const text = useRef( null )
    const timer = useRef( null )
    const [ open, set_open ] = useState( () => Boolean( note ) && expanded_threads.get( thread_id ) === note.text )
    const [ overflows, set_overflows ] = useState( false )

    // The host's cap. An existing longer note still loads (it can only shrink);
    // a changed draft over the cap is held back with a reason, never cut
    // Fresh data arrived this session: until then prefs and fleet are a cached copy at best
    const live = use_store( state => state.received_at > 0 )
    const cap = note_cap( model.fleet, live )
    const waiting = useRef( false )
    const started_with = edit?.base ?? note?.text ?? ``
    const [ refused, set_refused ] = useState( false )

    // Saves run from timers, listeners and unmount: they read the latest render through this
    const latest = useRef( {} )
    latest.current = { draft, note, editing, cap }

    // Remembered per thread; the view keys this component by thread
    const expand = next => {
        next ? expanded_threads.set( thread_id, note?.text ) : expanded_threads.delete( thread_id )
        set_open( next )
    }

    // A changed note starts clamped again, so "Show less" never outlives a long text
    const shown_text = useRef( note?.text )
    useEffect( () => {
        if( shown_text.current !== undefined && shown_text.current !== note?.text ) expand( false )
        shown_text.current = note?.text
    }, [ note?.text ] )

    // "Show all" only when the clamp actually hides something
    useLayoutEffect( () => {
        const element = text.current
        if( !element || open ) return
        const measure = () => set_overflows( element.scrollHeight > element.clientHeight + 1 )
        measure()
        const observer = new ResizeObserver( measure )
        observer.observe( element )
        return () => observer.disconnect()
    }, [ note?.text, open, editing ] )

    /**
     * Store what's typed when it differs from the saved note. An emptied note is
     * only deleted when `leaving`: a select-all slip stays recoverable until then.
     * Resolves true when the host has (or needs) nothing more.
     */
    const save = async ( { leaving = false } = {} ) => {
        clearTimeout( timer.current )
        const { draft: typed, note: saved, cap: limit } = latest.current
        const trimmed = typed.trim()
        if( trimmed === ( saved?.text || `` ) ) return true
        if( !trimmed && !leaving ) return true
        if( trimmed.length > limit ) {
            set_refused( true )
            return false
        }
        set_refused( false )
        // A refusal (toast shown) keeps the draft on screen to try again
        return set_note( thread_id, typed )
    }

    // A pause in typing saves
    const type = event => {
        set_draft( event.target.value )
        clearTimeout( timer.current )
        timer.current = setTimeout( save, SAVE_DELAY )
    }

    // Opening focuses the field; closing drops the edit, so the next one starts from the saved note again
    useEffect( () => {
        if( !editing ) {
            set_edit( null )
            return
        }
        waiting.current = !live
        // An edit brought back by an update reload stays as it was
        if( !edit ) set_edit( { base: note?.text || ``, text: note?.text || `` } )
        set_refused( false )
        requestAnimationFrame( () => field.current?.focus() )
    }, [ editing ] )

    // Prefs landing after the editor opened (cold deep link): an untouched draft takes the note,
    // a typed one keeps the user's words below it, so nothing is replaced unseen
    // Only the first fresh prefs after opening count: later changes are our own saves or their rollbacks
    useEffect( () => {
        if( !editing || !waiting.current || !live ) return
        waiting.current = false
        if( !note?.text || note.text === started_with ) return
        const typed = draft.trim() && draft !== started_with
        set_edit( { base: note.text, text: typed ? `${ note.text }\n\n${ draft }` : note.text } )
    }, [ live, note?.text ] )

    // Hiding the tab or app, or closing it, is a pause: saves what's typed while the page can still send
    useEffect( () => {
        const pause = () => latest.current.editing && save()
        const hidden = () => document.visibilityState === `hidden` && pause()
        document.addEventListener( `visibilitychange`, hidden )
        window.addEventListener( `pagehide`, pause )
        return () => {
            document.removeEventListener( `visibilitychange`, hidden )
            window.removeEventListener( `pagehide`, pause )
        }
    }, [] )

    const stop = () => set_ui( { note_edit: null } )

    // Leaving the thread saves what's typed and never reopens the editor on the next visit
    useEffect( () => () => {
        if( latest.current.editing ) save( { leaving: true } )
        set_ui( ui => ui.note_edit === thread_id ? { note_edit: null } : {} )
    }, [ thread_id ] )

    // Leaving the field saves, then goes back to reading. Another window taking focus isn't leaving:
    // it's a pause, and the field is still yours when you come back
    const leave = async () => {
        if( !document.hasFocus() ) return save()
        const sent = latest.current.draft
        // Refused or over the cap: stays open with the reason. Closes only if nothing was typed meanwhile
        if( await save( { leaving: true } ) && get_state().ui.note_edit === thread_id && latest.current.draft === sent ) stop()
    }

    // Clear deletes outright; its mousedown keeps focus, so no blur-save races it
    const clear = () => {
        clearTimeout( timer.current )
        if( note ) set_note( thread_id, `` )
        set_draft( `` )
        // The blur below reads these before React re-renders: nothing left to save
        latest.current = { ...latest.current, draft: ``, note: null }
        if( editing ) stop()
        field.current?.blur()
    }

    // Grow with the text up to the cap, then scroll; again when the post-it narrows or widens
    const fit = () => {
        const element = field.current
        if( !element ) return
        element.style.height = `auto`
        element.style.height = `${ element.scrollHeight + 2 }px`
        element.toggleAttribute( `data-full`, element.scrollHeight > element.clientHeight )
    }
    useLayoutEffect( fit, [ draft, editing ] )
    useEffect( () => {
        const element = field.current
        if( !element ) return
        let width = element.clientWidth
        const observer = new ResizeObserver( () => {
            if( element.clientWidth === width ) return
            width = element.clientWidth
            fit()
        } )
        observer.observe( element )
        return () => observer.disconnect()
    }, [ editing ] )

    // Escape and ⌘↵ just leave the field: it's saved as you type. Keep Escape away from the global shortcuts
    const keys = event => {
        const done = event.key === `Escape` || event.key === `Enter` && ( event.metaKey || event.ctrlKey )
        if( !done ) return
        event.preventDefault()
        event.stopPropagation()
        field.current?.blur()
    }

    // Clicking the text types in it, unless it was a link or a text selection
    const start_typing = event => !event.target.closest( `a` ) && !window.getSelection()?.toString() && set_ui( { note_edit: thread_id } )

    if( !note && !editing ) return null

    const dirty = draft.trim() !== ( note?.text || `` )
    const when = note?.at && ( ago( note.at ) === `now` ? `just now` : `${ ago( note.at ) } ago` )

    return <Note aria-label="Note to self" data-note-sticky>
        <Head>
            <StickyNote aria-hidden="true" strokeWidth={ 1.75 } />Note to self
            <span>
                { editing && refused && draft.trim().length > cap
                    ? <small role="alert">Notes on this host hold { cap } characters{ cap < MAX_NOTE_CHARACTERS && live ? ` (update Babysit on the host for ${ MAX_NOTE_CHARACTERS })` : `` } ·</small>
                    : editing && draft.length >= cap - 50 && <small>{ draft.length }/{ cap } ·</small> }
                { /* Quiet while typing; "Saved" once a pause has stored it */ }
                { !dirty && when && <time>{ editing ? `Saved` : when } ·</time> }
                { ( note || draft ) && <button onClick={ clear } onMouseDown={ event => event.preventDefault() } title="Delete the note" type="button">Clear</button> }
            </span>
        </Head>
        { editing
            ? <Field aria-label="Note to self" data-note maxLength={ cap } onBlur={ leave } onChange={ type } onKeyDown={ keys } placeholder="What still needs doing? Only you see this." ref={ field } rows={ 1 } value={ draft } />
            : <>
                { /* Click the text to type in it; links stay links. A link reached by keyboard on a hidden line expands the note */ }
                <p data-clamped={ open ? undefined : `` } onClick={ start_typing } onFocus={ event => !open && overflows && event.target.matches( `:focus-visible` ) && expand( true ) } ref={ text } title="Click to edit"><NoteText text={ note.text } /></p>
                { ( open || overflows ) && <More aria-expanded={ open } onClick={ () => expand( !open ) } type="button">{ open ? `Show less` : `Show all` }</More> }
            </> }
    </Note>

}
