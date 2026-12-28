import { Image, Layers2, MessagesSquare, Plus, Power } from 'lucide-react'
import { can_change_logos, close, ungroup_all } from '../../modules/actions.js'
import { get_state, set_ui } from '../../modules/store.js'
import { group_members, select_model } from '../../modules/triage.js'

/**
 * The ⋯ menu of a thread group (sidebar header, board card): message every
 * agent, add one more agent to the same prompt, ungroup, close them all.
 * @param {string} group - Group id
 * @param {Object[]} shown - The group's rows as drawn (a search may hide some)
 * @returns {Object[]} `{ id, label, icon, run, group, danger? }`
 */
export const group_menu = ( group, shown ) => {

    // Act on the whole group, never just what a search or section left in view
    const { fleet, rows, history } = select_model( get_state() )
    const members = group_members( rows, group )
    if( !members.length ) members.push( ...shown )
    // A Starting… row has no thread yet: nothing to ungroup or close
    const started = members.filter( row => !row.pending )
    const live = started.filter( row => row.session?.live )
    // Not while an agent is still starting: it would land after the action, grouped and running
    const settled = started.length > 0 && started.length === members.length
    // Closed members keep the id too: a resume would bring the group back
    const closed = ( history || [] ).filter( thread => thread.group === group && !started.some( row => row.thread_id === thread.thread_id ) )
    const first = members[ 0 ]?.session
    // The prompt from whichever member kept it (a Starting… row has none yet)
    const prompt = members.find( row => row.session?.first_message )?.session.first_message || ``
    const can_group = Boolean( fleet?.host_kinds?.includes( `group` ) )

    return [

        live.length > 0 && { id: `message-all`, group: `Group`, label: `Message all agents…`, icon: MessagesSquare, run: () => set_ui( { group_message: group } ) },
        // Same repo and prompt, one more agent: it joins this group
        can_group && first && { id: `add-agent`, group: `Group`, label: `Add an agent…`, icon: Plus, run: () => set_ui( { sheet: { repo_key: first.repo_key, group, message: prompt } } ) },
        // The one the card shows
        shown[ 0 ]?.repo_key && can_change_logos() && { id: `logo`, group: `Group`, label: `Project logo…`, icon: Image, run: () => set_ui( { logo: { repo_key: shown[ 0 ].repo_key, repo: shown[ 0 ].repo } } ) },
        can_group && settled && { id: `ungroup`, group: `Group`, label: `Ungroup`, icon: Layers2, run: () => ungroup_all( [ ...started, ...closed ] ) },

        settled && live.length > 0 && { id: `close-all`, group: `end`, label: `Close whole group…`, icon: Power, run: () => close( live.map( row => row.session ) ), danger: true },

    ].filter( Boolean )

}
