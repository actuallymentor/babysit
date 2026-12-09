import { useNavigate } from 'react-router-dom'
import { CircleAlert, CircleCheck, MessageCircleQuestion } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { patch_prefs, set_ui } from '../../modules/store.js'
import { effective_muted, muted_for } from '../../modules/muted.js'
import { use_model } from '../../modules/triage.js'
import { ago } from '../../modules/format.js'

const Group = styled.section`
    display: grid;
    gap: 0.25rem;

    h3 { align-items: center; display: flex; font-size: 0.9375rem; gap: 0.5rem; margin: 0 0 0.25rem; }
    h3 svg { color: var(--primary); height: 1rem; width: 1rem; }
    ul { display: grid; gap: 0.125rem; list-style: none; margin: 0; padding: 0; }
    button { background: none; border: 0; border-radius: 0.5rem; color: var(--text); cursor: pointer; display: grid; gap: 0.125rem; padding: 0.5rem; text-align: left; width: 100%; }
    button:hover { background: var(--hover); }
    button small { color: var(--muted); font-size: 0.8125rem; }
`

/**
 * What happened since the last brief you saw: finished threads, open asks,
 * stuck ones. Unseen briefs roll up; "Mark seen" starts the next one.
 */
export function BriefPanel() {

    const { brief, prefs, fleet } = use_model()
    // A muted reply (Settings → Muted replies) is no preview: the finished entry stays, its text goes
    const muted = muted_for( effective_muted( prefs, fleet ) )
    const navigate = useNavigate()
    const close = () => set_ui( { brief: false } )
    const open = thread_id => {
        close()
        navigate( `/t/${ thread_id }` )
    }
    const seen = () => {
        patch_prefs( { brief_seen_at: new Date().toISOString() } )
        close()
    }

    const groups = brief ? [
        { key: `finished`, icon: CircleCheck, title: `Finished`, items: brief.finished.map( item => ( { thread_id: item.thread_id, title: item.name, text: muted( item.tldr ) ? `` : item.tldr, at: item.at } ) ) },
        { key: `asks`, icon: MessageCircleQuestion, title: `Open asks`, items: brief.asks.map( item => ( { thread_id: item.thread_id, title: item.repo_name || item.agent || `Note`, text: item.text, at: item.created_at } ) ) },
        { key: `stuck`, icon: CircleAlert, title: `Stuck`, items: brief.stuck.map( item => ( { thread_id: item.thread_id, title: item.name, text: item.reason, at: item.at } ) ) },
    ] : []
    const empty = groups.every( group => !group.items.length )

    return <Sheet close={ close } title="Brief" width="34rem">
        { brief?.since && <p style={ { color: `var(--muted)`, margin: 0 } }>Since { ago( brief.since ) } ago</p> }
        { !brief && <Notice>The brief appears once the host dispatcher publishes it.</Notice> }
        { brief && empty && <Notice>Nothing new since your last brief.</Notice> }
        { groups.filter( group => group.items.length ).map( ( { key, icon: Icon, title, items } ) => <Group aria-label={ title } key={ key }>
            <h3><Icon aria-hidden="true" strokeWidth={ 1.5 } />{ title } · { items.length }</h3>
            <ul>{ items.map( ( item, index ) => <li key={ `${ item.thread_id }-${ index }` }>
                <button onClick={ () => open( item.thread_id ) } type="button"><strong>{ item.title }</strong>{ item.text && <small>{ item.text }</small> }</button>
            </li> ) }</ul>
        </Group> ) }
        <div style={ { display: `flex`, gap: `0.75rem`, justifyContent: `flex-end` } }>
            <Button $quiet onClick={ close } type="button">Later</Button>
            <Button disabled={ !brief } onClick={ seen } type="button">Mark seen</Button>
        </div>
    </Sheet>

}
