import { useEffect, useLayoutEffect, useRef, useState } from 'react'
import { StickyNote } from 'lucide-react'
import styled from 'styled-components'
import { note_cap, note_of, set_note } from '../../modules/notes.js'
import { NoteText } from './NoteText.jsx'
import { set_ui, use_store } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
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

// Threads whose note is expanded, for this tab's lifetime
const expanded_threads = new Set()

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
    const [ draft, set_draft ] = useState( `` )
    const field = useRef( null )
    const text = useRef( null )
    const [ open, set_open ] = useState( () => expanded_threads.has( thread_id ) )
    const [ overflows, set_overflows ] = useState( false )

    // Typing stops at the host's cap; an existing longer note is never cut
    const cap = Math.max( note_cap( model.fleet ), note?.text.length || 0 )

    // Remembered per thread; the view keys this component by thread
    const expand = next => {
        next ? expanded_threads.add( thread_id ) : expanded_threads.delete( thread_id )
        set_open( next )
    }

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

    // Opening the editor starts from the current note and focuses the field
    useEffect( () => {
        if( !editing ) return
        set_draft( note?.text || `` )
        requestAnimationFrame( () => field.current?.focus() )
    }, [ editing ] )

    const stop = () => set_ui( { note_edit: null } )

    // Leaving the thread mid-edit must not reopen the editor on the next visit
    useEffect( () => () => set_ui( ui => ui.note_edit === thread_id ? { note_edit: null } : {} ), [ thread_id ] )
    const save = event => {
        event?.preventDefault()
        if( draft.trim() !== ( note?.text || `` ) ) set_note( thread_id, draft )
        stop()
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
            ? <Editor onSubmit={ save }>
                <textarea aria-label="Note to self" data-note maxLength={ cap } onChange={ event => set_draft( event.target.value ) } onKeyDown={ event => {
                    // Keep Escape away from the global shortcuts
                    if( event.key === `Escape` ) {
                        event.stopPropagation()
                        stop()
                    }
                    if( event.key === `Enter` && ( event.metaKey || event.ctrlKey ) ) save( event )
                } } placeholder="What still needs doing? Only you see this." ref={ field } value={ draft } />
                <div>
                    <small>{ draft.length }/{ cap } · ⌘↵ saves</small>
                    <Head as="div"><button onClick={ stop } type="button">Cancel</button><button type="submit">Save</button></Head>
                </div>
            </Editor>
            : <>
                { /* A link reached by keyboard on a hidden line expands the note */ }
                <p data-clamped={ open ? undefined : `` } onFocus={ () => !open && overflows && expand( true ) } ref={ text }><NoteText text={ note.text } /></p>
                { ( open || overflows ) && <More aria-expanded={ open } onClick={ () => expand( !open ) } type="button">{ open ? `Show less` : `Show all` }</More> }
            </> }
    </Note>

}
