import { useState } from 'react'
import { Plus, Trash2 } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { new_request_id } from '../../modules/data.js'
import { patch_prefs, set_ui } from '../../modules/store.js'
import { use_draft } from '../../hooks/use_draft.js'
import { use_model } from '../../modules/triage.js'

// Host limits (protocol.js): 32 prompts, 80-char names, bodies without control
// or bidi characters. The whole list travels in one /api/host request, which
// the web server caps at 17 KiB, so the list gets 16 KiB and the envelope the rest
const MAX_PROMPTS = 32
const MAX_NAME = 80
const MAX_TOTAL_BYTES = 16 * 1_024
const UNSAFE_BODY = /[\u0000-\u0008\u000b-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/u
const UNSAFE_NAME = /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069\u2028\u2029]|\p{Cs}/u
const bytes = text => new TextEncoder().encode( text ).length

const List = styled.div`
    display: grid;
    gap: 0.75rem;

    > small { color: var(--muted); font-size: 0.8125rem; }
`

const Card = styled.fieldset`
    border: 1px solid var(--line);
    border-radius: 0.5rem;
    display: grid;
    gap: 0.5rem;
    margin: 0;
    padding: 0.5rem;

    > div { align-items: center; display: flex; gap: 0.5rem; }
    input, textarea { background: transparent; border: 1px solid var(--border); border-radius: 0.5rem; color: var(--text); font: inherit; min-width: 0; padding: 0.375rem 0.625rem; }
    input { flex: 1; font-weight: 600; min-height: 2.25rem; }
    textarea { line-height: 1.5; min-height: 4.5rem; resize: vertical; width: 100%; }
`

const Footer = styled.div`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem;

    > small { color: var(--danger); flex: 1; font-size: 0.8125rem; min-width: 10rem; }
    > small:empty { visibility: hidden; }
    > div { display: flex; gap: 0.75rem; margin-left: auto; }
`

/** Cards worth saving: an untouched blank one is just dropped. */
const filled = prompts => prompts.filter( prompt => prompt.name.trim() || prompt.body.trim() )

/** What the host would refuse in the edited list, or `` when it can be saved. */
const problem = prompts => {
    if( prompts.length > MAX_PROMPTS ) return `At most ${ MAX_PROMPTS } prompts`
    if( prompts.some( prompt => !prompt.name.trim() ) ) return `Every prompt needs a name`
    if( prompts.some( prompt => !prompt.body.trim() ) ) return `Every prompt needs a body`
    if( prompts.some( prompt => UNSAFE_NAME.test( prompt.name ) || UNSAFE_BODY.test( prompt.body ) ) ) return `Remove control or text-direction characters`
    if( bytes( JSON.stringify( prompts ) ) > MAX_TOTAL_BYTES ) return `Prompts are too long in total (16 KB max)`
    return ``
}

/**
 * Edit the saved prompts the composer quicksends. Edits stay local until Save,
 * which replaces the synced list on the host (every device sees it); the sheet
 * closes only once the host accepts. Last save wins across devices.
 */
export function PromptsSheet() {

    const { fleet, prefs } = use_model()
    // Unsaved edits are kept across an update reload (use_draft) and dropped when the sheet closes
    const [ prompts, set_prompts ] = use_draft( `prompts`, prefs.prompts )
    const [ saving, set_saving ] = useState( false )
    const [ added, set_added ] = useState( null )
    const error = problem( filled( prompts ) )

    const close = () => set_ui( { prompts: false } )
    const change = ( id, field, value ) => set_prompts( current => current.map( prompt => prompt.id === id ? { ...prompt, [ field ]: value } : prompt ) )
    const add = () => {
        const id = new_request_id()
        set_added( id )
        set_prompts( current => [ ...current, { id, name: ``, body: `` } ] )
    }
    const remove = id => set_prompts( current => current.filter( prompt => prompt.id !== id ) )

    const save = async () => {
        if( error || saving ) return
        const clean = filled( prompts ).map( ( { id, name, body } ) => ( { id, name: name.trim(), body } ) )
        // A deleted default falls back to the first prompt (thread and new-thread pills track separately;
        // an unset new-thread pick stays null until the user picks one there)
        const last = clean.some( prompt => prompt.id === prefs.last_prompt ) ? prefs.last_prompt : clean[0]?.id || null
        const last_launch = prefs.last_launch_prompt === null ? null
            : clean.some( prompt => prompt.id === prefs.last_launch_prompt ) ? prefs.last_launch_prompt : clean[0]?.id || null
        const separate_launch = Boolean( fleet?.host_features?.includes( `launch_prompt` ) )
        set_saving( true )
        const accepted = await patch_prefs( {
            prompts: clean,
            ...last !== prefs.last_prompt && { last_prompt: last },
            ...separate_launch && last_launch !== prefs.last_launch_prompt && { last_launch_prompt: last_launch },
        } )
        set_saving( false )
        // Refused: stay open with the edits; the toast says why
        if( accepted ) close()
    }

    return <Sheet close={ close } title="Saved prompts" width="34rem">
        <List>
            { prompts.length === 0 && <small>No saved prompts yet. Add one; the composer's prompt button sends the one you picked last.</small> }
            { prompts.map( ( prompt, index ) => <Card aria-label={ prompt.name || `Prompt ${ index + 1 }` } disabled={ saving } key={ prompt.id }>
                <div>
                    <input aria-label="Prompt name" autoFocus={ prompt.id === added } maxLength={ MAX_NAME } onChange={ event => change( prompt.id, `name`, event.target.value ) } placeholder="Name" value={ prompt.name } />
                    <Button $bare $icon aria-label={ `Delete ${ prompt.name || `prompt` }` } onClick={ () => remove( prompt.id ) } title="Delete" type="button"><Trash2 aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                </div>
                <textarea aria-label="Prompt body" onChange={ event => change( prompt.id, `body`, event.target.value ) } placeholder="What it sends" value={ prompt.body } />
            </Card> ) }
        </List>
        <Footer>
            <Button $quiet disabled={ prompts.length >= MAX_PROMPTS } onClick={ add } type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } />Add prompt</Button>
            <small role="status">{ error }</small>
            <div>
                <Button $quiet onClick={ close } type="button">Cancel</Button>
                <Button disabled={ Boolean( error ) || saving } onClick={ save } type="button">{ saving ? `Saving…` : `Save` }</Button>
            </div>
        </Footer>
    </Sheet>

}
