import { Check, Plus } from 'lucide-react'
import styled from 'styled-components'
import { patch_prefs, set_all_users, use_store } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'

const Chips = styled.span`
    align-items: center;
    display: inline-flex;
    gap: 0.25rem;
    letter-spacing: 0;
    margin-left: auto;
    text-transform: none;
`

// Small outline pill; pressed = soft fill in the brand color
const Chip = styled.button`
    background: ${ ( { 'aria-pressed': pressed } ) => pressed ? `var(--soft)` : `transparent` };
    border: 1px solid ${ ( { 'aria-pressed': pressed } ) => pressed ? `transparent` : `var(--line)` };
    border-radius: 999px;
    color: ${ ( { 'aria-pressed': pressed } ) => pressed ? `var(--primary)` : `var(--muted)` };
    cursor: pointer;
    font-family: 'Nunito Variable', system-ui, sans-serif;
    font-size: 0.6875rem;
    font-weight: 700;
    line-height: 1.4;
    padding: 0.0625rem 0.45rem;
    position: relative;
    transition: background 160ms ease, color 160ms ease;

    /* Taller invisible hit area than the 1.1rem face */
    &::before { content: ''; inset: -0.5rem -0.125rem; position: absolute; }
    &:hover { color: var(--primary); }
    display: inline-flex; align-items: center; gap: 0.125rem;
    svg { height: 0.625rem; width: 0.625rem; }
`

const TOGGLES = [
    [ `include_loops`, `Loops`, `Loops reach Needs you only when they ask, get stuck or log out. On: their finished runs too.` ],
]

/**
 * "+ Loops": bring loops' routine turns into Needs you and the board.
 * (The Quiet drawer and its toggle are gone; parked threads show inactive.) Host-synced view prefs, so every device agrees.
 */
export function NeedsToggles() {
    const { view } = use_model().prefs
    const toggle = key => patch_prefs( { view: { ...view, [ key ]: !view[ key ] } } )

    return <Chips data-chips="loops">
        { /* State shows as icon and fill, not color alone */ }
        { TOGGLES.map( ( [ key, label, hint ] ) => <Chip aria-pressed={ view[ key ] } key={ key } onClick={ () => toggle( key ) } title={ hint } type="button">
            { view[ key ] ? <Check aria-hidden="true" strokeWidth={ 2.5 } /> : <Plus aria-hidden="true" strokeWidth={ 2.5 } /> }{ label }
        </Chip> ) }
    </Chips>
}

/**
 * Admin only, once colleagues exist: "All users" shows everyone's threads
 * (on by default); off keeps only the admin's own. Per device.
 */
export function AllUsersToggle() {
    const shown = use_store( state => Boolean( state.me?.admin && state.users.length ) )
    const on = use_store( state => state.all_users )
    if( !shown ) return null
    return <Chips data-chips="users">
        <Chip aria-pressed={ on } onClick={ () => set_all_users( !on ) } title={ on ? `Showing every user's threads: show only yours` : `Showing only your threads: show every user's` } type="button">
            { on ? <Check aria-hidden="true" strokeWidth={ 2.5 } /> : <Plus aria-hidden="true" strokeWidth={ 2.5 } /> }All users
        </Chip>
    </Chips>
}
