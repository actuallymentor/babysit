import { useEffect, useState } from 'react'
import { FolderGit2, Folders, HardDrive, KeyRound, Laptop, Monitor, PencilLine, Smartphone, UserPlus, X } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Chip } from '../atoms/Chip.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { Switch } from '../atoms/Switch.jsx'
import { CopyField } from '../molecules/CopyField.jsx'
import { host_op } from '../../modules/data.js'
import { DEVICE_KINDS, mounts_of } from '../../modules/launch_options.js'
import { submit, toast } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { AGENT_NAMES } from '../../modules/format.js'
import { empty_user_form, folder_choices, invite_path_of, login_choices, result_of, toggle_name, user_form, user_form_error, user_request } from '../../modules/users.js'

const Form = styled.form`
    display: grid;
    gap: 1.25rem;
    grid-template-columns: minmax(0, 1fr);
`

// Name and git identity: two columns once there is room
const Pair = styled.div`
    display: grid;
    gap: 1rem;
    grid-template-columns: repeat(auto-fit, minmax(min(100%, 13rem), 1fr));
`

const Field = styled.div`
    display: grid;
    gap: 0.375rem;
    grid-template-columns: minmax(0, 1fr);

    > label, > span { font-size: 0.875rem; font-weight: 600; }
    input[type='text'], input[type='email'], input[type='number'] {
        border: 1px solid var(--border);
        border-radius: 0.5rem;
        font: inherit;
        min-height: 2.5rem;
        padding: 0 0.75rem;
        width: 100%;
    }
    input[type='number'] { width: 6rem; }
    input:focus { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); outline: 2px solid transparent; }
    small { color: var(--muted); font-size: 0.8125rem; }
`

const Chips = styled.div`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;

    > button { min-height: 1.75rem; padding: 0 0.625rem; }
`

// A typed .babysitrc name: Enter or comma adds it as a chip
const AddName = styled.input`
    border: 1px dashed var(--border);
    border-radius: 999px;
    font: inherit;
    font-size: 0.8125rem;
    min-height: 1.75rem;
    padding: 0 0.75rem;
    width: 9rem;

    &:focus { border-color: var(--accent); border-style: solid; box-shadow: 0 0 0 5px var(--halo); outline: 2px solid transparent; }
`

// One mount: grant chip, then (once granted) its writable chip
const MountRow = styled.div`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;

    > button { min-height: 1.75rem; padding: 0 0.625rem; }
`

// Save stays in view however long the form gets
const Footer = styled.div`
    align-items: center;
    background: var(--surface);
    border-top: 1px solid var(--line);
    bottom: 0;
    display: flex;
    gap: 0.5rem 1rem;
    justify-content: space-between;
    margin: 0 -1.25rem -1.25rem;
    padding: 0.75rem 1.25rem;
    position: sticky;
    z-index: 1;

    > span { color: var(--muted); font-size: 0.875rem; min-width: 0; }
    > span[role='alert'] { color: var(--danger); }
`

const KIND_ICONS = { adb: Smartphone, ios: Smartphone, mac: Laptop, windows: Monitor }

/**
 * The link a colleague opens once to set their key. Plaintext rides only in
 * this admin-only result; it is shown here and nowhere else.
 * @param {Object} props
 * @param {string} props.name - Who it is for
 * @param {string} props.path - `/invite#…` from the result
 */
export function InviteLink( { name, path } ) {
    return <>
        <Notice>Send this link to { name }. It works once and expires in 7 days; their browser makes their key.</Notice>
        <CopyField label={ `Invite link for ${ name }` } value={ `${ window.location.origin }${ path }` } />
    </>
}

/**
 * Wait on one host request from a component: its receipt once the host
 * answers, null while pending.
 * @param {string|null} request_id
 * @returns {Object|null}
 */
export const use_receipt = request_id => {
    const { results } = use_model()
    const result = result_of( results, request_id )
    return result && [ `done`, `failed` ].includes( result.state ) ? result : null
}

/**
 * Create or edit a colleague: every grant explicit (nothing by default), sent
 * as one `user_save`. Creating returns an invite link, shown here once.
 * @param {Object} props
 * @param {Object|null} props.user - Colleague to edit; null creates one
 * @param {Function} props.close
 */
export function UserSheet( { user, close } ) {

    const { fleet, usage } = use_model()
    const [ form, set_form ] = useState( () => user ? user_form( user ) : empty_user_form() )
    const [ rc_draft, set_rc_draft ] = useState( `` )
    const [ request_id, set_request_id ] = useState( null )
    const [ sending, set_sending ] = useState( false )
    const [ tried, set_tried ] = useState( false )
    const receipt = use_receipt( request_id )

    const folders = folder_choices( fleet )
    const mounts = mounts_of( fleet )
    const logins = login_choices( usage?.agents, form.grants.logins )
    // Every name the host's ~/.babysitrc knows, plus ones typed by hand
    const known_rc = [ ...new Set( [ ...( fleet?.env_groups || [] ).flatMap( group => group.keys ), ...form.grants.rc_names ] ) ]

    const set = patch => set_form( current => ( { ...current, ...patch } ) )
    const grant = patch => set_form( current => ( { ...current, grants: { ...current.grants, ...patch } } ) )
    const flip = ( key, name ) => grant( { [ key ]: toggle_name( form.grants[ key ], name ) } )
    const mount_grant = name => form.grants.mounts.find( mount => mount.name === name )
    const flip_mount = name => grant( { mounts: mount_grant( name ) ? form.grants.mounts.filter( mount => mount.name !== name ) : [ ...form.grants.mounts, { name, writable: false } ] } )
    const flip_writable = name => grant( { mounts: form.grants.mounts.map( mount => mount.name === name ? { ...mount, writable: !mount.writable } : mount ) } )

    const add_rc = () => {
        const name = rc_draft.trim().replace( /,$/, `` )
        if( /^[A-Za-z_][A-Za-z0-9_]*$/.test( name ) && !form.grants.rc_names.includes( name ) ) grant( { rc_names: [ ...form.grants.rc_names, name ] } )
        set_rc_draft( `` )
    }

    const rc_key = event => {
        if( event.key !== `Enter` && event.key !== `,` ) return
        event.preventDefault()
        add_rc()
    }

    const error = user_form_error( form )
    const waiting = Boolean( request_id ) && !receipt
    const invite_path = invite_path_of( receipt )

    const save = async event => {
        event.preventDefault()
        set_tried( true )
        if( error || sending || waiting ) return
        set_sending( true )
        try {
            const operation = host_op( `user_save`, user_request( form ) )
            const sent = await submit( operation, { label: user ? `Save ${ form.name.trim() }` : `Create ${ form.name.trim() }` } )
            if( sent.queued ) return close()
            set_request_id( operation.body.request_id )
        } catch ( failure ) {
            toast( failure.message, { error: true } )
        } finally {
            set_sending( false )
        }
    }

    // Saved an edit: nothing more to show
    const edited = Boolean( user ) && receipt?.state === `done`
    useEffect( () => {
        if( !edited ) return
        toast( `Saved ${ form.name.trim() }` )
        close()
    }, [ edited ] )
    if( edited ) return null

    // Created: the invite link, once
    if( !user && receipt?.state === `done` ) return <Sheet close={ close } title={ `Invite ${ form.name.trim() }` } width="34rem">
        { invite_path
            ? <InviteLink name={ form.name.trim() } path={ invite_path } />
            : <Notice $warning>{ form.name.trim() } was created, but the host sent no invite link. Use Reset invite on their row.</Notice> }
        <Footer><span /><Button data-autofocus onClick={ close } type="button">Done</Button></Footer>
    </Sheet>

    return <Sheet close={ close } max_height="64rem" title={ user ? `Edit ${ user.name }` : `New colleague` } width="40rem">
        <Form data-unsaved noValidate onSubmit={ save }>

            <Pair>
                <Field><label htmlFor="user-name">Name</label><input autoFocus id="user-name" maxLength={ 60 } onChange={ event => set( { name: event.target.value } ) } placeholder="Ada" type="text" value={ form.name } /></Field>
                <Field><label htmlFor="user-git-name">Git name</label><input id="user-git-name" maxLength={ 80 } onChange={ event => set( { git_name: event.target.value } ) } placeholder="Ada Lovelace" type="text" value={ form.git_name } /></Field>
                <Field><label htmlFor="user-git-email">Git email</label><input id="user-git-email" maxLength={ 120 } onChange={ event => set( { git_email: event.target.value } ) } placeholder="ada@example.com" type="email" value={ form.git_email } /></Field>
            </Pair>

            <Field>
                <span id="grant-folders">Folders</span>
                { folders.length
                    ? <Chips aria-labelledby="grant-folders" role="group">{ folders.map( folder => <Chip icon={ folder.root ? Folders : FolderGit2 } key={ folder.path } label={ folder.name } on={ form.grants.folders.includes( folder.path ) } title={ folder.path } toggle={ () => flip( `folders`, folder.path ) } /> ) }</Chips>
                    : <small>No launch roots yet: add one on the host with babysit web roots add.</small> }
                <small>Their threads start only in these, always in their own copy.</small>
            </Field>

            <Field>
                <span id="grant-devices">Devices</span>
                <Chips aria-labelledby="grant-devices" role="group">{ DEVICE_KINDS.map( ( [ key, label ] ) => <Chip icon={ KIND_ICONS[ key ] } key={ key } label={ label } on={ form.grants.devices.includes( key ) } toggle={ () => flip( `devices`, key ) } /> ) }</Chips>
            </Field>

            <div>
                <Switch change={ ports => grant( { ports } ) } checked={ form.grants.ports } hint="Publish container ports on the host" label="Ports" />
                <Switch change={ env => grant( { env } ) } checked={ form.grants.env } hint="Your GitHub login (GH_TOKEN, gh) reaches their sessions; off blocks it even when the rc grant names it" label="Host env" />
            </div>

            <Field>
                <span id="grant-rc">Variables from ~/.babysitrc</span>
                <Chips aria-labelledby="grant-rc" role="group">
                    { known_rc.map( name => <Chip key={ name } label={ name } on={ form.grants.rc_names.includes( name ) } toggle={ () => flip( `rc_names`, name ) } /> ) }
                    <AddName aria-label="Add a variable name" onBlur={ add_rc } onChange={ event => set_rc_draft( event.target.value ) } onKeyDown={ rc_key } placeholder="+ NAME" value={ rc_draft } />
                </Chips>
                <small>Names only; values stay on the host. Anything not picked is left out.</small>
            </Field>

            { mounts.length > 0 && <Field>
                <span id="grant-mounts">Mounts</span>
                { mounts.map( mount => {
                    const held = mount_grant( mount.name )
                    return <MountRow aria-labelledby="grant-mounts" key={ mount.name } role="group">
                        <Chip icon={ HardDrive } label={ mount.name } on={ Boolean( held ) } title={ mount.target || undefined } toggle={ () => flip_mount( mount.name ) } />
                        { held && !mount.readonly && <Chip icon={ PencilLine } label="Writable" on={ held.writable } toggle={ () => flip_writable( mount.name ) } /> }
                        { held && mount.readonly && <small>read-only on the host</small> }
                    </MountRow>
                } ) }
                <small>Read-only unless writable.</small>
            </Field> }

            { /* One grants.logins list, two kinds: the host reads a name as a Claude account or an agent */ }
            <Field>
                <span id="grant-logins">Claude accounts</span>
                <Chips aria-labelledby="grant-logins" role="group">{ logins.accounts.map( name => <Chip icon={ KeyRound } key={ name } label={ name } on={ form.grants.logins.includes( name ) } toggle={ () => flip( `logins`, name ) } /> ) }</Chips>
                <small>Your Claude logins they may use; default is the token in ~/.babysitrc. They can add their own under Settings › Logins.</small>
            </Field>

            <Field>
                <span id="grant-agent-logins">Agent logins</span>
                <Chips aria-labelledby="grant-agent-logins" role="group">{ logins.agents.map( name => <Chip icon={ KeyRound } key={ name } label={ AGENT_NAMES[ name ] || name } on={ form.grants.logins.includes( name ) } toggle={ () => flip( `logins`, name ) } /> ) }</Chips>
                <small>The host's own sign-in for each agent.</small>
            </Field>

            <Field>
                <label htmlFor="user-cap">Running sessions at once</label>
                <input id="user-cap" max={ 50 } min={ 0 } onChange={ event => grant( { session_cap: Math.max( 0, Math.min( 50, Number.parseInt( event.target.value, 10 ) || 0 ) ) } ) } type="number" value={ form.grants.session_cap } />
            </Field>

            { receipt?.state === `failed` && <Notice $error role="alert">{ receipt.message || `The host refused it` }</Notice> }

            <Footer>
                { tried && error ? <span role="alert">{ error }</span> : <span>{ waiting ? `Waiting for the host…` : user ? `Changes apply to their next launch.` : `You get an invite link to send.` }</span> }
                <Button disabled={ sending || waiting } type="submit">{ user ? <PencilLine aria-hidden="true" strokeWidth={ 1.5 } /> : <UserPlus aria-hidden="true" strokeWidth={ 1.5 } /> }{ waiting ? `Saving…` : user ? `Save` : `Create` }</Button>
            </Footer>
        </Form>
    </Sheet>
}

/**
 * A fresh invite for an existing colleague (lost link, expired, new device):
 * one `user_save` with `invite: true`, then the link once.
 * @param {Object} props
 * @param {Object} props.user - The colleague
 * @param {string} props.request_id - The reset request
 * @param {Function} props.close
 */
export function InviteSheet( { user, request_id, close } ) {
    const receipt = use_receipt( request_id )
    const path = invite_path_of( receipt )
    return <Sheet close={ close } title={ `New invite for ${ user.name }` } width="34rem">
        { !receipt && <Notice role="status">Waiting for the host…</Notice> }
        { receipt?.state === `failed` && <Notice $error role="alert">{ receipt.message || `The host refused it` }</Notice> }
        { receipt?.state === `done` && ( path ? <InviteLink name={ user.name } path={ path } /> : <Notice $warning>The host sent no invite link.</Notice> ) }
        <Footer><span>{ receipt?.state === `done` ? `Their old key no longer works. This link makes them a new one.` : `` }</span><Button data-autofocus onClick={ close } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } />Close</Button></Footer>
    </Sheet>
}
