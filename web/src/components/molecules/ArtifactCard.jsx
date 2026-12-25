import { AppWindow, Check, Download, FileText, Globe, MessageCircleQuestion } from 'lucide-react'
import styled from 'styled-components'
import { edge_to_edge } from '../atoms/Layout.jsx'
import { Button } from '../atoms/Button.jsx'
import { artifact_status, artifacts_on, download_url, kind_size, public_of, tab_url } from '../../modules/artifacts.js'
import { clock } from '../../modules/format.js'
import { set_ui, use_store } from '../../modules/store.js'
import { use_model } from '../../modules/triage.js'

// ── Status chip ─────────────────────────────────────────────────────

const TONES = {
    wanted: [ `var(--note)`, `var(--note-text)`, MessageCircleQuestion ],
    done: [ `color-mix(in srgb, var(--success) 16%, transparent)`, `var(--success)`, Check ],
    public: [ `var(--soft)`, `var(--primary)`, Globe ],
}

const Chip = styled.span`
    align-items: center;
    background: ${ ( { $tone } ) => TONES[ $tone ][ 0 ] };
    border-radius: 999px;
    color: ${ ( { $tone } ) => TONES[ $tone ][ 1 ] };
    display: inline-flex;
    flex-shrink: 0;
    font-size: 0.75rem;
    font-weight: 600;
    gap: 0.25rem;
    line-height: 1.4;
    padding: 0.0625rem 0.5rem;
    white-space: nowrap;

    svg { height: 0.75rem; width: 0.75rem; }
`

/** An artifact's one status (Answers wanted / Submitted / Public): tinted pill, icon + text. */
export function ArtifactStatus( { artifact } ) {
    const status = artifact_status( artifact )
    if( !status ) return null
    const [ tone, label ] = status
    const Icon = TONES[ tone ][ 2 ]
    return <Chip $tone={ tone } data-status={ tone }><Icon aria-hidden="true" strokeWidth={ 1.5 } />{ label }</Chip>
}

/** What an artifact is at a glance: a globe for pages and sites, a sheet for files. */
export const ArtifactIcon = ( { kind } ) => kind === `file` ? <FileText aria-hidden="true" strokeWidth={ 1.5 } /> : <Globe aria-hidden="true" strokeWidth={ 1.5 } />

// ── Stream card ─────────────────────────────────────────────────────

const Item = styled.li`
    align-items: center;
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    display: flex;
    flex-wrap: wrap;
    gap: 0.5rem 0.75rem;
    padding: 0.625rem 0.75rem 0.625rem 1rem;
    ${ edge_to_edge }

    > span:first-child {
        background: var(--soft);
        border-radius: 0.375rem;
        color: var(--primary);
        display: grid;
        flex-shrink: 0;
        height: 1.75rem;
        place-items: center;
        width: 1.75rem;
    }
    > span:first-child svg { height: 1rem; width: 1rem; }
    > div:nth-child(2) { display: grid; flex: 1 1 12rem; gap: 0.125rem; min-width: 0; }
    h3 { font-family: 'Nunito Variable', system-ui, sans-serif; font-size: 0.9375rem; font-weight: 600; line-height: 1.35; margin: 0; overflow-wrap: anywhere; }
    small { align-items: center; color: var(--muted); display: flex; flex-wrap: wrap; font-size: 0.75rem; gap: 0.375rem; }
    time { font-variant-numeric: tabular-nums; }
    > div:last-child { display: flex; flex-wrap: wrap; gap: 0.5rem; justify-content: flex-end; margin-left: auto; }

    /* Gone or not served: the record stays, quietly */
    &[data-state='deleted'], &[data-state='closed'] { background: transparent; border-style: dashed; }
    &[data-state='deleted'] > span:first-child { background: color-mix(in srgb, var(--muted) 12%, transparent); color: var(--muted); }
    &[data-state='deleted'] h3 { color: var(--muted); }
`

/**
 * A published artifact in the thread's stream: title, kind and size, Open
 * (a new tab), Open here (the in-app viewer), Download, and Make public
 * (write role; also on a closed thread, a public copy outlives it). Its live record decides the state: deleted
 * ones stay as a muted line, a closed thread's say how to get them back.
 * @param {Object} props
 * @param {Object} props.entry - Journal entry `{ kind: 'artifact', text, at, meta: { artifact_id, kind, entry, bytes } }`
 * @param {boolean} [props.unseen] - New since the last visit: counted by the jump pill
 */
export function ArtifactCard( { entry, unseen, node } ) {
    const model = use_model()
    const write = use_store( state => state.role ) === `write`
    if( !artifacts_on( model.fleet ) ) return null

    const artifact = model.artifacts.find( candidate => candidate.id === entry.meta?.artifact_id )
    // The journal remembers what was published even once the record is gone
    const shown = artifact || { title: entry.text || `Untitled`, kind: entry.meta?.kind, bytes: entry.meta?.bytes }
    const state = !artifact ? `deleted` : !artifact.serving ? `closed` : `live`
    const { link, outdated } = public_of( artifact, model.public_links )
    const share = link && !outdated ? `Public link` : outdated ? `Update public copy` : `Make public`

    return <Item aria-label={ `Artifact: ${ shown.title }` } data-artifact={ entry.meta?.artifact_id } data-node={ node } data-state={ state } data-unseen={ unseen }>
        <span aria-hidden="true"><ArtifactIcon kind={ shown.kind } /></span>
        <div>
            <h3>{ shown.title }</h3>
            <small>
                <span>{ kind_size( shown ) } · <time>{ clock( entry.at ) }</time></span>
                { state === `deleted` && <span>· Deleted</span> }
                { state === `closed` && <span>· Thread closed — resume to view</span> }
                { artifact && <ArtifactStatus artifact={ artifact } /> }
            </small>
        </div>
        { ( state === `live` || artifact && write ) && <div>
            { /* Open defaults to a new tab; the in-app viewer (and its Submit for asks) stays one tap away */ }
            { state === `live` && <>
                <Button $quiet as="a" href={ tab_url( artifact ) } rel="noopener" target="_blank" title="Open in a new tab">Open</Button>
                <Button $bare $icon aria-label="Open here" onClick={ () => set_ui( { artifact: artifact.id } ) } title="Open here" type="button"><AppWindow aria-hidden="true" strokeWidth={ 1.5 } /></Button>
                <Button $bare $icon aria-label="Download" as="a" download href={ download_url( artifact ) } title="Download"><Download aria-hidden="true" strokeWidth={ 1.5 } /></Button>
            </> }
            { /* Same confirm dialog as the viewer's: review files + expiry, or the live link to copy */ }
            { write && <Button $bare $icon aria-label={ share } data-share onClick={ () => set_ui( { publicize: artifact.id } ) } title={ share } type="button"><Globe aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
        </div> }
    </Item>
}
