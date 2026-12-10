import { useEffect, useRef } from 'react'
import { StickyNote } from 'lucide-react'
import styled from 'styled-components'
import { MAX_NOTE_CHARACTERS, note_of, set_note } from '../../modules/notes.js'
import { set_ui, use_store } from '../../modules/store.js'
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

    /* A long note scrolls inside the post-it instead of pushing the composer away */
    > p { margin: 0; max-height: 30vh; overflow-wrap: anywhere; overflow-y: auto; white-space: pre-wrap; }
`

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
 * The thread's note to self: a post-it under the header with Edit and Clear. Hidden without a note unless the editor is open, which
 * the ⋯ menu's "Add note…" does through `ui.note_edit`. Notes live in the
 * host's web prefs only; the agent never sees them.
 * @param {Object} props
 * @param {string} props.thread_id - Thread
 */
export function NoteSticky( { thread_id } ) {

    const model = use_model()
    const note = note_of( model.prefs, thread_id )
    const editing = use_store( state => state.ui.note_edit === thread_id )
    // The edit in progress (null = untouched, shows the saved note); kept across an update reload
    const [ edit, set_draft ] = use_draft( `note:${ thread_id }`, null )
    const draft = edit ?? note?.text ?? ``
    const field = useRef( null )

    // Opening the editor focuses the field; closing it (save, Escape, elsewhere)
    // drops the edit, so the next one starts from the saved note again
    useEffect( () => {
        if( !editing ) {
            set_draft( null )
            return
        }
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

    return <Note aria-label="Note to self">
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
                <textarea aria-label="Note to self" data-note maxLength={ MAX_NOTE_CHARACTERS } onChange={ event => set_draft( event.target.value ) } onKeyDown={ event => {
                    // Keep Escape away from the global shortcuts
                    if( event.key === `Escape` ) {
                        event.stopPropagation()
                        stop()
                    }
                    if( event.key === `Enter` && ( event.metaKey || event.ctrlKey ) ) save( event )
                } } placeholder="What still needs doing? Only you see this." ref={ field } value={ draft } />
                <div>
                    <small>{ draft.length }/{ MAX_NOTE_CHARACTERS } · ⌘↵ saves</small>
                    <Head as="div"><button onClick={ stop } type="button">Cancel</button><button type="submit">Save</button></Head>
                </div>
            </Editor>
            : <p>{ note.text }</p> }
    </Note>

}
