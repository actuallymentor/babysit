import { AlarmClock } from 'lucide-react'
import styled from 'styled-components'
import { Popover } from './Popover.jsx'
import { snooze_choices } from './thread_menu.js'
import { until_label } from '../../modules/snooze.js'
import { day_time } from '../../modules/format.js'

// Quiet tinted pill, same family as the state glyph; a button, so it opens its own menu
const Chip = styled.button`
    align-items: center;
    background: color-mix(in srgb, var(--accent) 16%, transparent);
    border: 0;
    border-radius: 999px;
    color: var(--primary);
    cursor: pointer;
    display: inline-flex;
    flex-shrink: 0;
    font: inherit;
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
    font-weight: 600;
    gap: 0.25rem;
    line-height: 1.3;
    padding: 0.125rem 0.5rem 0.125rem 0.375rem;
    position: relative;
    white-space: nowrap;

    /* Invisible hit area to ~44px, like Button */
    &::before { content: ''; inset: -0.75rem -0.25rem; position: absolute; }
    svg { flex-shrink: 0; height: 0.75rem; width: 0.75rem; }
    /* Enlarged text in a tablet's sidebar: the thread's title keeps half the row, the menu says the rest */
    > span { overflow: hidden; text-overflow: ellipsis; }
    @container thread-list (max-width: 14rem) { max-width: 5rem; }
    &:hover { background: color-mix(in srgb, var(--accent) 28%, transparent); }
    &:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
`

/**
 * "⏰ Thu 09:00" on a snoozed card or row: when it wakes. Click it to change
 * the time or Unsnooze (the same choices as the menu's Snooze ▸).
 * @param {Object} props
 * @param {Object} props.row - Thread row with `snoozed` (epoch ms)
 */
export function SnoozeChip( { row } ) {
    return <Popover button={ { title: `Snoozed until ${ day_time( row.snoozed ) }` } } items={ () => snooze_choices( row ) } label={ `Snoozed until ${ day_time( row.snoozed ) }: change` } trigger={ Chip }>
        <AlarmClock aria-hidden="true" strokeWidth={ 2 } />
        <span>{ until_label( row.snoozed ) }</span>
    </Popover>
}
