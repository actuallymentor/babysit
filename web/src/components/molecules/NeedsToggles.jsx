import { Check, Plus } from 'lucide-react'
import styled from 'styled-components'
import { patch_prefs } from '../../modules/store.js'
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
    [ `include_quiet`, `Quiet`, `Quiet threads stay out of Needs you. On: they come back in.` ],
]

/**
 * "+ Loops" and "+ Quiet": bring loops' routine turns and quiet threads into
 * Needs you and the board. Host-synced view prefs, so every device agrees.
 */
export function NeedsToggles() {
    const { view } = use_model().prefs
    const toggle = key => patch_prefs( { view: { ...view, [ key ]: !view[ key ] } } )

    return <Chips>
        { /* State shows as icon and fill, not color alone */ }
        { TOGGLES.map( ( [ key, label, hint ] ) => <Chip aria-pressed={ view[ key ] } key={ key } onClick={ () => toggle( key ) } title={ hint } type="button">
            { view[ key ] ? <Check aria-hidden="true" strokeWidth={ 2.5 } /> : <Plus aria-hidden="true" strokeWidth={ 2.5 } /> }{ label }
        </Chip> ) }
    </Chips>
}
