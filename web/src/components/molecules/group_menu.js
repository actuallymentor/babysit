import { Layers2, MessagesSquare, Plus, Power } from 'lucide-react'
import { close, ungroup_all } from '../../modules/actions.js'
import { get_state, set_ui } from '../../modules/store.js'
import { select_model } from '../../modules/triage.js'

/**
 * The ⋯ menu of a thread group (sidebar header, board card): message every
 * agent, add one more agent to the same prompt, ungroup, close them all.
 * @param {string} group - Group id
 * @param {Object[]} members - The group's live rows
 * @returns {Object[]} `{ id, label, icon, run, group, danger? }`
 */
export const group_menu = ( group, members ) => {

    const { fleet } = select_model( get_state() )
    const live = members.filter( row => row.session?.live && !row.pending )
    const first = members[ 0 ]?.session
    // The prompt from whichever member kept it (a Starting… row has none yet)
    const prompt = members.find( row => row.session?.first_message )?.session.first_message || ``
    const can_group = Boolean( fleet?.host_kinds?.includes( `group` ) )

    return [

        live.length > 0 && { id: `message-all`, group: `Group`, label: `Message all agents…`, icon: MessagesSquare, run: () => set_ui( { group_message: group } ) },
        // Same repo and prompt, one more agent: it joins this group
        can_group && first && { id: `add-agent`, group: `Group`, label: `Add an agent…`, icon: Plus, run: () => set_ui( { sheet: { repo_key: first.repo_key, group, message: prompt } } ) },
        can_group && { id: `ungroup`, group: `Group`, label: `Ungroup`, icon: Layers2, run: () => ungroup_all( members ) },

        live.length > 0 && { id: `close-all`, group: `end`, label: `Close whole group…`, icon: Power, run: () => close( live.map( row => row.session ) ), danger: true },

    ].filter( Boolean )

}
