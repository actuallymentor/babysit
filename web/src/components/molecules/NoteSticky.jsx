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

const Editor = styled.form`
    display: grid;
    gap: 0.375rem;

    textarea { background: color-mix(in srgb, var(--background) 55%, var(--note)); border: 1px solid color-mix(in srgb, var(--note-text) 25%, transparent); border-radius: 0.375rem; color: var(--note-text); font: inherit; max-height: 30vh; min-height: 3.5rem; padding: 0.375rem 0.5rem; resize: vertical; }
    textarea:focus { border-color: var(--note-text); outline: none; }
    > div { align-items: center; display: flex; font-size: 0.75rem; gap: 0.5rem; justify-content: flex-end; }
    > div small { margin-right: auto; opacity: 0.75; }
    > div small[role="alert"] { font-weight: 600; opacity: 1; }
`

/**
 * The thread's note to self: a post-it under the header with Edit and Clear.
 * Shows two lines until expanded ("Show all", remembered per thread); links
 * are clickable. Mount it with `key={ thread_id }` so per-thread state resets. Hidden without a note unless the editor is open, which the
 * header's note icon, `n` and the ⋯ menu do through `ui.note_edit`. Notes live
 * in the host's web prefs only; the agent never sees them.
 * @param {Object} props
 * @param {string} props.thread_id - Thread
 */
export function NoteSticky( { thread_id } ) {

    const model = use_model()
    const note = note_of( model.prefs, thread_id )
    const editing = use_store( state => state.ui.note_edit === thread_id )
    // The open edit, `{ base, text }`: base is the note it started from. Kept across
    // an update reload (use_draft); closing the editor drops it
    const [ edit, set_edit ] = use_draft( `note:${ thread_id }`, null )
    // Until the open effect seeds it, the editor shows the saved note (no blank first frame)
    const draft = edit?.text ?? note?.text ?? ``
    const set_draft = text => set_edit( current => ( { base: current?.base ?? note?.text ?? ``, text } ) )
    const draft_ref = useRef( draft )
    draft_ref.current = draft
    const field = useRef( null )
    const text = useRef( null )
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

    // Opening the editor focuses the field; closing it (save, Escape, elsewhere)
    // drops the edit, so the next one starts from the saved note again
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

    const stop = () => set_ui( { note_edit: null } )

    // Leaving the thread mid-edit must not reopen the editor on the next visit
    useEffect( () => () => set_ui( ui => ui.note_edit === thread_id ? { note_edit: null } : {} ), [ thread_id ] )
    const save = async event => {
        event?.preventDefault()
        // Untouched: nothing to save (and nothing to delete)
        if( draft.trim() === started_with.trim() || draft.trim() === ( note?.text || `` ) ) return stop()
        if( draft.trim().length > cap ) return set_refused( true )
        // A refused save (toast already shown) keeps the draft open
        // Closes only the editor it was saved from, and only if nothing was typed meanwhile
        const sent = draft
        if( await set_note( thread_id, sent ) && get_state().ui.note_edit === thread_id && draft_ref.current === sent ) stop()
    }

    if( !note && !editing ) return null

    return <Note aria-label="Note to self" data-note-sticky>
        <Head>
            <StickyNote aria-hidden="true" strokeWidth={ 1.75 } />Note to self
            { !editing && <span>
                { note.at && <time>{ ago( note.at ) } ago</time> }
                { note.at && `·` }
                <button onClick={ () => set_ui( { note_edit: thread_id } ) } type="button">Edit</button>
                <button onClick={ () => set_note( thread_id, `` ) } title="Delete the note" type="button">Clear</button>
            </span> }
        </Head>
        { editing
            ? <Editor noValidate onSubmit={ save }>
                <textarea aria-label="Note to self" data-note maxLength={ cap } onChange={ event => set_draft( event.target.value ) } onKeyDown={ event => {
                    // Keep Escape away from the global shortcuts
                    if( event.key === `Escape` ) {
                        event.stopPropagation()
                        stop()
                    }
                    if( event.key === `Enter` && ( event.metaKey || event.ctrlKey ) ) save( event )
                } } placeholder="What still needs doing? Only you see this." ref={ field } value={ draft } />
                <div>
                    { refused && draft.trim().length > cap
                        ? <small role="alert">Notes on this host hold { cap } characters{ cap < MAX_NOTE_CHARACTERS && live ? ` (update Babysit on the host for ${ MAX_NOTE_CHARACTERS })` : `` }</small>
                        : <small>{ draft.length }/{ cap } · ⌘↵ saves</small> }
                    <Head as="div"><button onClick={ stop } type="button">Cancel</button><button type="submit">Save</button></Head>
                </div>
            </Editor>
            : <>
                { /* A link reached by keyboard on a hidden line expands the note */ }
                <p data-clamped={ open ? undefined : `` } onFocus={ event => !open && overflows && event.target.matches( `:focus-visible` ) && expand( true ) } ref={ text }><NoteText text={ note.text } /></p>
                { ( open || overflows ) && <More aria-expanded={ open } onClick={ () => expand( !open ) } type="button">{ open ? `Show less` : `Show all` }</More> }
            </> }
    </Note>

}
