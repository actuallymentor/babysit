import { useEffect, useRef, useState } from 'react'
import styled from 'styled-components'
import { Sheet } from '../atoms/Sheet.jsx'
import { Button } from '../atoms/Button.jsx'
import { use_repo_color } from '../atoms/RepoColor.jsx'
import { RepoLogo } from '../atoms/RepoLogo.jsx'
import { can_change_logos, change_logo, confirm } from '../../modules/actions.js'
import { picture_of } from '../../modules/logos.js'
import { set_ui, toast, use_store } from '../../modules/store.js'
import { select_model } from '../../modules/triage.js'

const Current = styled.div`
    align-items: center;
    display: flex;
    gap: 0.75rem;

    p { margin: 0; min-width: 0; }
    small { color: var(--muted); display: block; font-size: 0.875rem; }
`

const Actions = styled.div`
    display: flex;
    flex-wrap: wrap;
    gap: 0.75rem 0.5rem;
    margin-top: 1.25rem;
`

/**
 * Project logo…: where a project's logo comes from, and what else it can be.
 * It stays open, so whoever changes it sees what it became.
 * @param {Object} props
 * @param {string} props.repo_key - Fleet repo
 * @param {string} props.repo - Its name
 */
export function LogoSheet( { repo_key, repo } ) {

    const source = use_store( state => select_model( state ).fleet?.logo_control?.sources?.[ repo_key ] )
    const logo = use_store( state => select_model( state ).fleet?.logos?.[ repo_key ] )
    const can_change = use_store( can_change_logos )
    const known = use_store( state => Boolean( state.role && select_model( state ).fleet?.logo_control ) )
    const [ busy, set_busy ] = useState( false )
    const input_ref = useRef( null )
    const repo_color = use_repo_color( repo )

    // Turned off meanwhile, here or on another device: closed, or it would be back once they are on
    useEffect( () => {
        // Not right after an update reload: then neither the person nor the fleet is here yet
        if( known && !can_change ) set_ui( { logo: null } )
    }, [ known, can_change ] )

    const change = async ( op, picked = null ) => {
        set_busy( true )
        try {
            const png = picked && await picture_of( picked )
            // Babysit has the only copy
            const action = picked ? `Replace` : `Remove`
            if( source === `own` && !await confirm( { title: `${ action } your image?`, body: `Babysit deletes its copy.`, action, danger: true } ) ) return
            await change_logo( { op, repo_key, ...logo && { logo }, ...png && { png } } )
        } catch ( error ) {
            toast( `Logo not changed: ${ error.message }`, { error: true } )
        } finally {
            set_busy( false )
        }
    }

    const [ title, detail ] = {
        own: [ `Your own image`, `Kept by Babysit, not in the repository` ],
        found: [ `Found in the repository`, `Picked by an agent` ],
        looking: [ `Looking for a logo…`, `An agent goes through the repository's images` ],
        letter: [ `The first letter`, `No logo is looked for` ],
        none: [ `No logo found`, `An agent looks again when the repository's images change` ],
    }[ source ] || [ `No logo yet`, `An agent looks for one while a thread runs in this project` ]

    if( !can_change ) return null

    return <Sheet close={ () => set_ui( { logo: null } ) } title={ `Logo of ${ repo }` } width="28rem">
        <Current data-logo-source { ...repo_color }>
            <RepoLogo repo={ repo } repo_key={ repo_key } />
            <p>{ title }<small>{ detail }</small></p>
        </Current>
        { /* data-unsaved: an update reload waits until the host has it */ }
        <Actions data-unsaved={ busy || undefined }>
            <Button disabled={ busy } onClick={ () => input_ref.current.click() } type="button">Upload image…</Button>
            { source === `found` && logo && <Button $quiet disabled={ busy } onClick={ () => change( `ignore` ) } type="button">Not this image</Button> }
            { source !== `letter` && <Button $quiet disabled={ busy } onClick={ () => change( `letter` ) } type="button">Use the letter</Button> }
            { source !== `found` && <Button $quiet disabled={ busy || source === `looking` } onClick={ () => change( `find` ) } type="button">{ source === `none` ? `Try all images again` : `Find in repository` }</Button> }
        </Actions>
        <input accept="image/*" aria-label="Logo image" hidden onChange={ event => {
            const [ picked ] = event.target.files
            // The same file again is a change too
            event.target.value = ``
            if( picked ) change( `upload`, picked )
        } } ref={ input_ref } type="file"
        />
    </Sheet>

}
