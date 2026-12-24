import { useEffect, useState } from 'react'
import { Link, Navigate } from 'react-router-dom'
import { Ban, ChevronLeft, CircleCheck, Hourglass, Link2, Pencil, Power, UserPlus, Users } from 'lucide-react'
import styled from 'styled-components'
import { Badge } from '../atoms/Badge.jsx'
import { Button } from '../atoms/Button.jsx'
import { PageHeading, Section, SectionHeading, Surface } from '../atoms/Layout.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { InviteSheet, UserSheet } from '../organisms/UserSheet.jsx'
import { close, confirm } from '../../modules/actions.js'
import { host_op } from '../../modules/data.js'
import { AGENT_NAMES, ago, countdown } from '../../modules/format.js'
import { host, set_state, submit, toast } from '../../modules/store.js'
import { display_name, use_model } from '../../modules/triage.js'
import { load_users, recent_activity, sessions_by_owner, user_request, user_form } from '../../modules/users.js'

const Page = styled.div`
    margin: 0 auto;
    max-width: 56rem;
    padding: 1rem 1rem 3rem;
    width: 100%;

    > header { align-items: flex-start; display: flex; flex-wrap: wrap; gap: 0.75rem 1rem; justify-content: space-between; }
`

const Back = styled( Link )`
    align-items: center;
    border-radius: 0.5rem;
    color: var(--primary);
    display: inline-flex;
    font-weight: 600;
    gap: 0.25rem;
    margin: -0.25rem 0 0.25rem -0.25rem;
    min-height: 2.75rem;
    padding: 0 0.25rem;
    text-decoration: none;

    svg { height: 1rem; width: 1rem; }
`

// One row per colleague (or session, or event): a calm list inside a surface
const Rows = styled( Surface ).attrs( { as: `ul` } )`
    list-style: none;
    margin: 0;
    padding: 0;

    > li { align-items: center; display: flex; flex-wrap: wrap; gap: 0.5rem 1rem; min-height: 3.25rem; padding: 0.625rem 1rem; }
    > li + li { border-top: 1px solid var(--line); }
    > li > div:first-child { display: grid; flex: 1 1 12rem; gap: 0.125rem; min-width: 0; }
    > li strong { align-items: center; display: flex; font-weight: 600; gap: 0.5rem; }
    > li small { color: var(--muted); font-size: 0.8125rem; }
    > li a { color: inherit; font-weight: 600; text-decoration: none; }
    > li a:hover { color: var(--primary); text-decoration: underline; }
`

const RowActions = styled.div`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem;
`

const Empty = styled.div`
    align-items: center;
    display: grid;
    gap: 0.5rem;
    justify-items: center;
    padding: 2.5rem 1rem;
    text-align: center;

    svg { color: var(--primary); height: 2rem; width: 2rem; }
    h3 { font-size: 1.125rem; margin: 0; }
    p { color: var(--muted); margin: 0; }
`

const Quiet = styled.p`
    color: var(--muted);
    margin: 0;
`

// Status as a small pill: icon plus word, never color alone
const STATUS = {
    active: [ CircleCheck, `Active`, `var(--success)` ],
    invited: [ Hourglass, `Invited`, `var(--warning)` ],
    disabled: [ Ban, `Disabled`, null ],
}

function StatusPill( { status } ) {
    const [ Icon, label, color ] = STATUS[ status ]
    return <Badge $color={ color || undefined } data-status={ status }><Icon aria-hidden="true" strokeWidth={ 1.5 } />{ label }</Badge>
}

// What one row says under the name: sessions, git identity, the invite's clock
const user_details = ( user, live ) => [
    `${ live } live`,
    user.git_email,
    user.status === `invited` && user.invite_expires_at && ( countdown( user.invite_expires_at ) === `due` ? `invite expired` : `invite expires ${ countdown( user.invite_expires_at ) }` ),
].filter( Boolean ).join( ` · ` )

const KIND_WORDS = { user_save: `saved a user`, user_disable: `changed access`, merge_branch: `merged a branch`, ready: `marked ready to merge`, login_add: `added a login`, setting: `changed a Babysit setting`, launch: `launched`, close: `closed`, restart: `restarted` }

/**
 * `/admin`, the admin console: colleagues (status, live sessions, edit,
 * disable, new invite), every colleague's live sessions with Stop, and recent
 * activity. Colleagues never get here; the host refuses their requests anyway.
 */
export function AdminPage() {

    const model = use_model()
    // Unfiltered: the All users toggle shapes the board, never the console
    const { me, users, all_sessions, results } = model
    // null, `new`, or a colleague to edit
    const [ editing, set_editing ] = useState( null )
    // A reset invite waiting on the host: `{ user, request_id }`
    const [ inviting, set_inviting ] = useState( null )

    // Colleagues change with each user request the host finishes: reload then
    const finished_users = results.filter( result => result.kind?.startsWith( `user_` ) && result.state === `done` ).map( result => result.request_id ).join( `,` )
    useEffect( () => {
        if( me?.admin ) load_users().then( found => set_state( { users: found } ) )
    }, [ finished_users, me?.admin ] )

    if( me && !me.admin ) return <Navigate replace to="/" />

    const by_owner = sessions_by_owner( all_sessions )
    const name_of = id => users.find( user => user.id === id )?.name || id
    const colleague_sessions = users.map( user => [ user, by_owner.get( user.id ) || [] ] ).filter( ( [ , live ] ) => live.length )
    const activity = recent_activity( results )

    const toggle_disabled = async user => {
        if( !user.disabled ) {
            const ok = await confirm( { title: `Disable ${ user.name }?`, body: `Their running sessions freeze and their key stops working. Nothing is deleted; enable them again any time.`, action: `Disable`, danger: true } )
            if( !ok ) return
        }
        host( `user_disable`, { id: user.id, disabled: !user.disabled }, `${ user.disabled ? `Enable` : `Disable` } ${ user.name }` ).catch( error => toast( error.message, { error: true } ) )
    }

    const reset_invite = async user => {
        const ok = await confirm( { title: `New invite for ${ user.name }?`, body: `Makes a fresh one-time link. Their current key stops working right away; opening the link makes them a new one.`, action: `Make invite` } )
        if( !ok ) return
        const operation = host_op( `user_save`, user_request( user_form( user ), { invite: true } ) )
        try {
            const sent = await submit( operation, { label: `Invite ${ user.name }` } )
            if( !sent.queued ) set_inviting( { user, request_id: operation.body.request_id } )
        } catch ( error ) {
            toast( error.message, { error: true } )
        }
    }

    return <Page>
        <Back to="/"><ChevronLeft aria-hidden="true" strokeWidth={ 1.5 } />Back</Back>
        <header>
            <PageHeading>
                <h1>Users</h1>
                <p>Invite colleagues and choose what each can use. The host checks every grant.</p>
            </PageHeading>
            <Button onClick={ () => set_editing( `new` ) } type="button"><UserPlus aria-hidden="true" strokeWidth={ 1.5 } />New colleague</Button>
        </header>

        <Section aria-labelledby="users-heading" style={ { marginTop: 0 } }>
            <SectionHeading><h2 id="users-heading">Colleagues</h2>{ users.length > 0 && <span>{ users.length }</span> }</SectionHeading>
            { users.length === 0
                ? <Surface><Empty>
                    <Users aria-hidden="true" strokeWidth={ 1.5 } />
                    <h3>No colleagues yet</h3>
                    <p>Invite someone to work in folders you share with them.</p>
                    <Button onClick={ () => set_editing( `new` ) } type="button"><UserPlus aria-hidden="true" strokeWidth={ 1.5 } />New colleague</Button>
                </Empty></Surface>
                : <Rows aria-label="Colleagues">{ users.map( user => <li data-user={ user.id } key={ user.id }>
                    <div>
                        <strong>{ user.name }<StatusPill status={ user.status } /></strong>
                        <small>{ user_details( user, ( by_owner.get( user.id ) || [] ).length ) }</small>
                    </div>
                    <RowActions>
                        <Button $quiet onClick={ () => set_editing( user ) } type="button"><Pencil aria-hidden="true" strokeWidth={ 1.5 } />Edit</Button>
                        <Button $quiet disabled={ user.disabled } onClick={ () => reset_invite( user ) } title={ user.disabled ? `Enable them first` : `Make a new one-time invite link` } type="button"><Link2 aria-hidden="true" strokeWidth={ 1.5 } />New invite</Button>
                        <Button $quiet onClick={ () => toggle_disabled( user ) } type="button">{ user.disabled ? <CircleCheck aria-hidden="true" strokeWidth={ 1.5 } /> : <Ban aria-hidden="true" strokeWidth={ 1.5 } /> }{ user.disabled ? `Enable` : `Disable` }</Button>
                    </RowActions>
                </li> ) }</Rows> }
        </Section>

        <Section aria-labelledby="sessions-heading">
            <SectionHeading><h2 id="sessions-heading">Live sessions</h2></SectionHeading>
            { colleague_sessions.length === 0
                ? <Quiet>No colleague has a session running.</Quiet>
                : colleague_sessions.map( ( [ user, live ] ) => <div key={ user.id } style={ { display: `grid`, gap: `0.5rem`, marginBottom: `1rem` } }>
                    <h3 style={ { fontSize: `1rem`, margin: 0 } }>{ user.name } <small style={ { color: `var(--muted)`, fontSize: `0.875rem` } }>· { live.length } of { user.grants.session_cap }</small></h3>
                    <Rows aria-label={ `${ user.name }'s sessions` }>{ live.map( session => <li key={ session.session_id }>
                        <div>
                            <strong><StatusGlyph state={ session.status || session.activity } /><Link to={ `/t/${ session.thread_id }` }>{ display_name( session.name, session.title ) }</Link></strong>
                            <small>{ [ AGENT_NAMES[ session.agent ] || session.agent, session.directory, session.ready_to_merge && `ready to merge` ].filter( Boolean ).join( ` · ` ) }</small>
                        </div>
                        <Button $quiet onClick={ () => close( session ) } type="button"><Power aria-hidden="true" strokeWidth={ 1.5 } />Stop</Button>
                    </li> ) }</Rows>
                </div> ) }
        </Section>

        <Section aria-labelledby="activity-heading">
            <SectionHeading><h2 id="activity-heading">Recent activity</h2></SectionHeading>
            { activity.length === 0
                ? <Quiet>Requests from colleagues show up here.</Quiet>
                : <Rows aria-label="Recent activity">{ activity.map( result => <li key={ result.request_id }>
                    <div>
                        <strong>{ name_of( result.user ) } <span style={ { fontWeight: 400 } }>{ KIND_WORDS[ result.kind ] || result.kind }</span></strong>
                        { result.message && <small>{ result.message }</small> }
                    </div>
                    <small>{ result.state === `failed` ? `refused · ` : `` }{ result.at ? ago( result.at ) === `now` ? `just now` : `${ ago( result.at ) } ago` : `` }</small>
                </li> ) }</Rows> }
        </Section>

        { editing && <UserSheet close={ () => set_editing( null ) } user={ editing === `new` ? null : editing } /> }
        { inviting && <InviteSheet close={ () => set_inviting( null ) } request_id={ inviting.request_id } user={ inviting.user } /> }
    </Page>
}
