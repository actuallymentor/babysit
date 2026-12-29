import { Funnel } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { use_repo_hue } from '../atoms/RepoColor.jsx'
import { PanelPopover } from './Popover.jsx'
import { toggle_repo } from '../../modules/repo_filter.js'
import { set_repo_filter, use_store } from '../../modules/store.js'

// Quiet like the All users chip beside it; filled in while a filter hides cards
const Trigger = styled( Button )`
    color: var(--muted);
    font-size: 0.8125rem;
    min-width: 2rem;
    padding: 0 0.5rem;

    &[data-on='true'] { background: var(--soft); border-color: var(--primary); color: var(--text); }
    &[data-on='true'] svg { color: var(--primary); }
`

const List = styled.div`
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    margin: -0.375rem -0.5rem;
`

const Row = styled.label`
    align-items: center;
    border-radius: 0.5rem;
    cursor: pointer;
    display: flex;
    font-size: 0.9375rem;
    gap: 0.625rem;
    min-height: 2.75rem;
    padding: 0 0.5rem;

    &:hover { background: var(--hover); }
    &:has(:focus-visible) { box-shadow: 0 0 0 3px var(--halo); }
    input { accent-color: var(--primary); flex-shrink: 0; height: 1.125rem; margin: 0; outline: none; width: 1.125rem; }
    i { background: var(--border); border-radius: 999px; flex-shrink: 0; height: 0.5rem; width: 0.5rem; }
    @supports (color: oklch(50% 0.1 200)) { i { background: oklch(var(--repo-dot) var(--hue)); } }
    span { flex: 1; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    small { color: var(--muted); font-size: 0.8125rem; font-variant-numeric: tabular-nums; }
`

const All = styled.button`
    background: none;
    border: 0;
    border-top: 1px solid var(--line);
    color: var(--primary);
    cursor: pointer;
    font: inherit;
    font-size: 0.9375rem;
    margin-top: 0.25rem;
    min-height: 2.75rem;
    padding: 0 0.5rem;
    text-align: left;

    &:hover { background: var(--hover); }
    &:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
`

const Repo = ( { repo: { name, threads }, on, first, toggle } ) => {
    const hue = use_repo_hue( name )
    return <Row style={ { '--hue': hue } } title={ name }>
        <input checked={ on } data-autofocus={ first ? `` : undefined } onChange={ toggle } type="checkbox" />
        <i aria-hidden="true" />
        <span>{ name }</span>
        <small aria-label={ `${ threads } ${ threads === 1 ? `thread` : `threads` }` }>{ threads }</small>
    </Row>
}

/**
 * The board's funnel: tick repositories to see only those; none ticked shows
 * all. The number on it is how many are ticked. Kept per device.
 * @param {Object} props
 * @param {{ name: string, threads: number }[]} props.repos - What there is to tick (repo_filter.js)
 */
export function RepoFilter( { repos } ) {
    const ticked = use_store( state => state.repo_filter )
    const on = ticked.length > 0

    // One repository has nothing to choose from
    if( repos.length < 2 && !on ) return null

    return <PanelPopover
        button={ { $quiet: true, 'data-on': on, 'data-repo-filter': `` } }
        icon={ <><Funnel aria-hidden="true" strokeWidth={ 1.5 } />{ on && ticked.length }</> }
        label={ on ? `Filter by repository: ${ ticked.join( `, ` ) }` : `Filter by repository` }
        trigger={ Trigger }
    >
        { close => <List>
            { repos.map( ( repo, index ) => <Repo first={ !index } key={ repo.name } on={ ticked.includes( repo.name ) } repo={ repo } toggle={ () => set_repo_filter( toggle_repo( ticked, repo.name ) ) } /> ) }
            { on && <All onClick={ () => {
                set_repo_filter( [] )
                close()
            } } type="button"
            >Show all repositories</All> }
        </List> }
    </PanelPopover>
}
