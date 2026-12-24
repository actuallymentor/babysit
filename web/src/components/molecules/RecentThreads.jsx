import { Link } from 'react-router-dom'
import styled from 'styled-components'
import { RepoPill } from '../atoms/RepoPill.jsx'
import { use_clock } from '../../hooks/use_clock.js'
import { AGENT_NAMES, ago } from '../../modules/format.js'

const List = styled.ul`
    container: recent-threads / inline-size;
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    list-style: none;
    margin: 0 -0.75rem;
    padding: 0;

    a {
        align-items: center;
        border-radius: 0.5rem;
        color: var(--text);
        display: grid;
        gap: 0.125rem 1rem;
        grid-template-columns: minmax(0, 1fr) 10rem 6rem 8rem 3rem;
        min-height: 2.75rem;
        padding: 0.375rem 0.75rem;
        text-decoration: none;
        transition: background 160ms ease;
    }
    a:hover { background: var(--hover); }
    li + li { border-top: 1px solid var(--line); }

    a > * { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    .soft { color: var(--muted); font-size: 0.875rem; }
    time { font-variant-numeric: tabular-nums; text-align: right; }

    /* Phone, or beside a tablet's sidebar: name and age, then who and where */
    @container recent-threads (max-width: 44rem) {
        a { grid-template-columns: minmax(0, 1fr) fit-content(45%); }
        .agent { display: none; }
        .name { order: 1; }
        time { order: 2; }
        .starter { order: 3; }
        a > [data-repo-pill], a > .no-repo { justify-self: end; max-width: 9rem; order: 4; }
    }
`

// Re-renders only when its own label changes
const Age = ( { at } ) => {
    const label = use_clock( now => ago( at, now ) )
    if( !at ) return <time />
    return <time className="soft" dateTime={ new Date( at ).toISOString() } title={ new Date( at ).toLocaleString() }>{ label }</time>
}

/** Newest threads with who started each; a row opens its thread. */
export function RecentThreads( { threads } ) {
    return <List>{ threads.map( thread => <li key={ thread.thread_id }>
        <Link to={ `/t/${ thread.thread_id }` }>
            <span className="name">{ thread.name || `Untitled thread` }</span>
            { thread.repo ? <RepoPill row={ thread } /> : <span className="no-repo" /> }
            <span className="agent soft">{ AGENT_NAMES[ thread.agent ] || thread.agent }</span>
            <span className="starter soft">by { thread.starter }</span>
            <Age at={ thread.started_at } />
        </Link>
    </li> ) }</List>

}
