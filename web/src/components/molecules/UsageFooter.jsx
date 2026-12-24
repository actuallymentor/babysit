import styled from 'styled-components'
import { set_ui, use_store } from '../../modules/store.js'
import { format_percent, tightest_limit, usage_tone } from '../../modules/usage.js'

// One quiet line: name, a 4px bar, the percent; the whole line opens Settings → System
const Line = styled.button`
    align-items: center;
    background: none;
    border: 0;
    border-radius: 0.5rem;
    color: var(--muted);
    container: usage-line / inline-size;
    cursor: pointer;
    display: flex;
    flex: 1 1 4.5rem;
    font: inherit;
    font-size: 0.75rem;
    gap: 0.5rem;
    min-height: 2rem;
    min-width: 0;
    padding: 0 0.5rem;
    text-align: left;
    transition: background 160ms ease, color 160ms ease;

    &:hover { background: var(--hover); color: var(--text); }
    &:focus-visible { box-shadow: inset 0 0 0 3px var(--halo); outline: none; }
    > span:first-child { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* A busy server's pill beside it: the percent alone, the button's label says whose */
    @container usage-line (max-width: 5rem) { > span:first-child { display: none; } }
    > span:last-child { flex-shrink: 0; font-variant-numeric: tabular-nums; white-space: nowrap; }
`

const Bar = styled.span`
    background: var(--line);
    border-radius: 999px;
    flex: 1;
    height: 4px;
    max-width: 4rem;
    min-width: 2rem;
    overflow: hidden;

    /* An 18rem sidebar: the name beats the drawing, the percent still says it */
    @container usage-line (max-width: 8rem) { display: none; }

    &::after {
        background: ${ ( { $tone } ) => $tone };
        border-radius: inherit;
        content: '';
        display: block;
        height: 100%;
        width: var(--pct, 0%);
    }
`

/**
 * Sidebar footer meter: the tightest account limit as one line. Renders
 * nothing without usage data. Click opens Settings → System.
 */
export function UsageFooter() {
    // Narrow selector: re-renders only when usage data changes, not on session heartbeats
    const usage = use_store( state => state.snapshot?.status?.usage || null )
    const tightest = tightest_limit( usage )
    if( !tightest ) return null

    const percent = format_percent( tightest.percent )
    const width_pct = `${ Math.min( 100, Math.max( 0, tightest.percent ) ) }%`
    return <Line aria-label={ `${ tightest.name } ${ percent } used; open usage and host details` } onClick={ () => set_ui( { settings: `system` } ) } title={ `${ tightest.name } ${ percent } · usage and host` } type="button">
        <span>{ tightest.name }</span>
        <Bar $tone={ usage_tone( tightest.percent ) } aria-hidden="true" style={ { '--pct': width_pct } } />
        <span>{ percent }</span>
    </Line>
}
