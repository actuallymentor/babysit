import styled from 'styled-components'
import { set_ui } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'
import { format_percent, tightest_limit, usage_tone } from '../../modules/usage.js'

// One quiet line: name, a 4px bar, the percent; the whole line opens Settings → System
const Line = styled.button`
    align-items: center;
    background: none;
    border: 0;
    border-radius: 0.5rem;
    color: var(--muted);
    cursor: pointer;
    display: flex;
    flex: 1;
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

    &::after {
        background: ${ ( { $tone } ) => $tone };
        border-radius: inherit;
        content: '';
        display: block;
        height: 100%;
        width: ${ ( { $percent } ) => Math.min( 100, Math.max( 0, $percent ) ) }%;
    }
`

/**
 * Sidebar footer meter: the tightest account limit as one line. Renders
 * nothing without usage data. Click opens Settings → System.
 */
export function UsageFooter() {
    const { usage } = use_model()
    const tightest = tightest_limit( usage )
    if( !tightest ) return null

    const percent = format_percent( tightest.percent )
    return <Line aria-label={ `${ tightest.name } ${ percent } used; open usage and host details` } onClick={ () => set_ui( { settings: `system` } ) } title="Usage and host" type="button">
        <span>{ tightest.name }</span>
        <Bar $percent={ tightest.percent } $tone={ usage_tone( tightest.percent ) } aria-hidden="true" />
        <span>{ percent }</span>
    </Line>
}
