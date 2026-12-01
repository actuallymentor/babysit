import { Link } from 'react-router-dom'
import styled from 'styled-components'
import { Monogram } from '../atoms/Monogram.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { glyph_state } from '../../modules/triage.js'
import { ago } from '../../modules/format.js'

const Card = styled( Link )`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    color: inherit;
    display: grid;
    gap: 0.5rem;
    padding: 0.75rem 0.875rem;
    text-decoration: none;
    transition: transform 160ms ease, box-shadow 160ms ease;

    &:hover { box-shadow: 0 4px 14px rgb(0 0 0 / 8%); transform: translateY(-1px); }
    > div { align-items: center; display: flex; gap: 0.5rem; min-width: 0; }
    strong { font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    time { color: var(--muted); flex-shrink: 0; font-size: 0.75rem; margin-left: auto; white-space: nowrap; }
    p { color: var(--muted); display: -webkit-box; font-size: 0.875rem; margin: 0; overflow: hidden; -webkit-box-orient: vertical; -webkit-line-clamp: ${ ( { $lines } ) => $lines }; }
    small { color: var(--muted); font-size: 0.75rem; }
`

/**
 * A thread as a card (board columns, inbox deck): glyph with words, agent,
 * title (the slug is the tooltip), repo, and the most useful line (open ask, else summary, else preview).
 * @param {Object} props
 * @param {Object} props.row - Thread row
 * @param {number} [props.lines=2] - Preview lines
 */
export function ThreadCard( { row, lines = 2, ...props } ) {
    const text = row.open_asks?.[ 0 ]?.text || row.session?.summary || row.session?.preview || row.session?.title
    return <Card $lines={ lines } data-thread={ row.thread_id } to={ `/t/${ row.thread_id }` } { ...props }>
        <div>
            <StatusGlyph labelled state={ glyph_state( row ) } />
            <time>{ ago( row.recent_at ) }</time>
        </div>
        <div>
            { row.session && <Monogram agent={ row.session.agent } /> }
            <strong title={ row.title !== row.name ? row.name : undefined }>{ row.title || row.name }</strong>
        </div>
        { text && <p>{ text }</p> }
        <small>{ row.repo }</small>
    </Card>
}
