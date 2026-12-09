import styled from 'styled-components'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { use_clock } from '../../hooks/use_clock.js'
import { select_prefs, set_ui, use_store } from '../../modules/store.js'
import { time_left } from '../../modules/format.js'

/**
 * A loop's countdown, or null when none runs: the host publishes `loop_at`
 * only while the loop can fire (ready, not paused, frozen or blocked).
 * @param {Object} session - Normalized session
 * @param {number} now - Epoch ms
 * @returns {{ ms: number, left: number }|null} Ms to go, and the fraction of the wait left
 */
export const loop_countdown = ( session, now ) => {
    const at = Date.parse( session?.queue?.loop_at )
    const wait = session?.queue?.loop_idle_s
    if( !Number.isFinite( at ) || !wait ) return null
    const ms = Math.max( 0, at - now )
    return { ms, left: ms / ( wait * 1_000 ) }
}

// Settings › Lists switch, effective (a local toggle shows before the host echoes it)
const use_shown = () => use_store( state => select_prefs( state ).view.loop_countdown )

/**
 * The row's status glyph, ringed while its loop counts down. Ticks on its own,
 * so the row around it never re-renders for the clock; rows without a
 * countdown render the plain StatusGlyph and never subscribe.
 * @param {Object} props
 * @param {Object} props.session - Normalized session
 * @param {string} props.state - Glyph state
 * @param {boolean} [props.hollow] - Inactive thread
 */
export function LoopGlyph( { session, state, hollow } ) {
    const now = use_clock()
    const timer = use_shown() ? loop_countdown( session, now ) : null
    return <StatusGlyph hollow={ hollow } ring={ timer?.left } state={ state } />
}

// Dropped on narrow rows (the rail, a squeezed sidebar): the ring stays
const Chip = styled.span`
    color: ${ ( { $soon } ) => $soon ? `var(--text)` : `var(--loop)` };
    flex-shrink: 0;
    font-size: 0.75rem;
    font-variant-numeric: tabular-nums;
    font-weight: 700;
    padding-left: 0.375rem;
    white-space: nowrap;

    @container row (max-width: 14rem) { display: none; }
`

/**
 * Time to the loop's next run, `4m`, seconds in the last minute. A click
 * opens the thread with its queue showing, where the wait and Run now live.
 * @param {Object} props
 * @param {Object} props.session - Normalized session
 */
export function LoopChip( { session } ) {
    const now = use_clock()
    const timer = use_shown() ? loop_countdown( session, now ) : null
    if( !timer ) return null
    // The row's link still navigates; this also opens the queue on the loop
    return <Chip $soon={ timer.ms < 60_000 } aria-hidden="true" data-loop-chip onClick={ () => set_ui( { queue_for: session.thread_id } ) } title="Next loop: open the queue">{ time_left( timer.ms ) }</Chip>
}
