import { useState } from 'react'
import { ChevronRight, Copy, RefreshCw } from 'lucide-react'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { use_clock } from '../../hooks/use_clock.js'
import { use_desktop } from '../../hooks/use_media.js'
import { use_disk_map } from '../../hooks/use_disk_map.js'
import { can_measure_disk } from '../../modules/actions.js'
import { write_clipboard } from '../../modules/copy.js'
import { follow, pack_blocks } from '../../modules/disk_map.js'
import { disk_size } from '../../modules/format.js'
import { age_label } from '../../modules/freshness.js'
import { set_ui, toast, use_store } from '../../modules/store.js'

// The box blocks are fitted to: labels need to know their room before anything is drawn
const BOX = { desktop: [ 726, 400 ], phone: [ 350, 430 ] }
const HEAD_PX = 40

// One hue per group, kept while zooming in; what nobody measured stays gray
const HUES = { docker: 200, clones: 235, projects: 305, babysit: 165, home: 270, system: 130 }

const Top = styled.div`
    align-items: baseline;
    display: flex;
    flex-wrap: wrap;
    gap: 0.125rem 0.75rem;

    > b { font-size: 1.125rem; }
    > span { color: var(--muted); }
`

const Measured = styled.small`
    align-items: center;
    color: var(--muted);
    display: inline-flex;
    font-size: 0.8125rem;
    gap: 0.25rem;
    margin-left: auto;
`

// Where in the disk this is; every step but the last goes back up
const Trail = styled.nav`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    font-size: 0.875rem;
    gap: 0.125rem;
    min-height: 1.75rem;

    button { background: none; border: 0; border-radius: 0.375rem; color: var(--primary); cursor: pointer; font: inherit; font-weight: 600; padding: 0.25rem; position: relative; }
    button::before { content: ''; inset: -0.5rem 0; position: absolute; }
    button:hover { text-decoration: underline; }
    button:focus-visible { box-shadow: 0 0 0 3px var(--halo); outline: none; }
    svg { color: var(--muted); flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
    b { padding: 0 0.25rem; }
    small { color: var(--muted); overflow-wrap: anywhere; }
`

const Map = styled.div`
    height: ${ ( { $height } ) => $height }px;
    position: relative;
`

const Block = styled.div`
    background: var(--line);
    border: 0;
    border-radius: 0.5rem;
    color: var(--text);
    display: block;
    font: inherit;
    font-size: 0.875rem;
    overflow: hidden;
    padding: 0;
    position: absolute;
    text-align: left;

    @supports (color: oklch(50% 0.1 200)) {
        &[data-hue] { background: oklch(var(--repo-fill) var(--hue)); color: oklch(var(--repo-ink) var(--hue)); }
    }

    small { font-size: 0.75rem; }

    &:is(button) { cursor: pointer; }
    &:is(button):hover { filter: brightness(1.05); }
    &:is(button):focus-visible { box-shadow: inset 0 0 0 3px var(--primary); outline: none; }
`

// Placed, not left to the flow: a button centers what it holds
const Label = styled.span`
    inset: 0.25rem 0.5rem auto;
    line-height: 1.25;
    position: absolute;

    > * { display: block; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

const Inner = styled.span`
    align-content: start;
    background: color-mix(in srgb, var(--surface) 45%, transparent);
    border-radius: 0.3rem;
    display: grid;
    font-size: 0.75rem;
    grid-template-columns: minmax(0, 1fr);
    line-height: 1.25;
    overflow: hidden;
    padding: 0.25rem 0.375rem;
    position: absolute;
    white-space: nowrap;

    > span { overflow: hidden; text-overflow: ellipsis; }
`

// Blocks too small for their name
const Small = styled.p`
    color: var(--muted);
    display: flex;
    flex-wrap: wrap;
    font-size: 0.8125rem;
    gap: 0.125rem 0.875rem;
    margin: 0;

    span { align-items: center; display: inline-flex; gap: 0.375rem; min-width: 0; overflow-wrap: anywhere; }
    i { background: var(--border); border-radius: 3px; flex-shrink: 0; height: 0.625rem; width: 0.625rem; }
    @supports (color: oklch(50% 0.1 200)) { i[data-hue] { background: oklch(var(--repo-dot) var(--hue)); } }
`

const Hint = styled.div`
    align-items: center;
    background: var(--soft);
    border-radius: 0.5rem;
    display: flex;
    font-size: 0.875rem;
    gap: 0.5rem;
    padding: 0.375rem 0.375rem 0.375rem 0.75rem;

    > span { flex: 1; }
    code { font-family: ui-monospace, Menlo, monospace; font-size: 0.8125rem; }
`

const Muted = styled.p`
    color: var(--muted);
    margin: 0;
`

const PRUNE = `babysit prune`

const copy_command = () => write_clipboard( { text: PRUNE } ).then( () => toast( `Copied` ), () => toast( `Copying needs a secure connection. The command: ${ PRUNE }`, { error: true } ) )

const place = ( { x, y, width, height }, [ box_width ] ) => ( {
    height: `${ height - 3 }px`,
    left: `${ x / box_width * 100 }%`,
    top: `${ y }px`,
    width: `calc(${ width / box_width * 100 }% - 3px)`,
} )

const can_text = part => part.can_bytes ? `up to ${ disk_size( part.can_bytes ) } can go` : ``

// Everything about a folder in one line, for the pointer and screen readers
const describe = part => [ part.name, disk_size( part.bytes ), can_text( part ), part.note, part.path ].filter( Boolean ).join( ` · ` )

const has_room = ( { width, height } ) => width > 84 && height > 34

// More than this is no longer read, only scrolled past
const MAX_SMALL = 8

/** One folder as a block with what is in it; a tap goes inside. */
function FolderBlock( { block, box, hue, open } ) {

    const { part, width, height } = block
    const roomy = has_room( block )
    const inner_box = [ width - 11, height - HEAD_PX - 7 ]
    const inner = roomy && part.kids.length ? pack_blocks( part.kids, ...inner_box ) : []
    const facts = [ disk_size( part.bytes ), width > 190 && ( can_text( part ) || part.note ) ].filter( Boolean ).join( ` · ` )

    return <Block
        aria-label={ describe( part ) }
        as={ part.kids.length ? `button` : `div` }
        data-disk-block={ part.id }
        data-hue={ hue }
        onClick={ part.kids.length ? open : undefined }
        role={ part.kids.length ? undefined : `img` }
        style={ { ...place( block, box ), '--hue': hue } }
        title={ describe( part ) }
        type={ part.kids.length ? `button` : undefined }
    >
        { roomy && <Label data-disk-label><b>{ part.name }</b><small>{ facts }</small></Label> }
        { inner.length > 0 && <span style={ { inset: `${ HEAD_PX }px 4px 3px 4px`, position: `absolute` } }>
            { inner.map( kid => <Inner key={ kid.part.id } style={ place( kid, inner_box ) }>
                { kid.width > 44 && kid.height > 34 && <><span>{ kid.part.name }</span><small>{ disk_size( kid.part.bytes ) }</small></> }
            </Inner> ) }
        </span> }
    </Block>

}

/** One disk: how full it is, where you are in it, and its folders as blocks. */
function Disk( { disk, named, aside } ) {

    const box = BOX[ use_desktop() ? `desktop` : `phone` ]
    const [ ids, set_ids ] = useState( [] )
    const trail = follow( disk.groups, ids )
    const here = trail.at( -1 )
    const blocks = pack_blocks( here ? here.kids : disk.groups, ...box )
    const small = blocks.filter( block => !has_room( block ) )
    const hue_of = part => HUES[ trail[ 0 ]?.id || part.id ]

    return <>
        <Top>
            <b>{ disk_size( disk.used_bytes ) } used</b>
            <span>{ disk_size( disk.free_bytes ) } free of { disk_size( disk.total_bytes ) }{ named && ` · ${ disk.path }` }</span>
            { aside }
        </Top>
        { here && <Trail aria-label="Folder">
            <button onClick={ () => set_ids( [] ) } type="button">Whole disk</button>
            { trail.map( ( step, index ) => <span key={ step.id } style={ { display: `contents` } }>
                <ChevronRight aria-hidden="true" strokeWidth={ 1.5 } />
                { step === here
                    ? <><b>{ step.name }</b><small>{ [ disk_size( step.bytes ), step.note || step.path ].filter( Boolean ).join( ` · ` ) }</small></>
                    : <button onClick={ () => set_ids( ids.slice( 0, index + 1 ) ) } type="button">{ step.name }</button> }
            </span> ) }
        </Trail> }
        <Map $height={ box[ 1 ] } data-disk-map>
            { blocks.map( block => <FolderBlock
                block={ block }
                box={ box }
                hue={ hue_of( block.part ) }
                key={ block.part.id }
                open={ () => set_ids( [ ...trail.map( ( { id } ) => id ), block.part.id ] ) }
            /> ) }
        </Map>
        { small.length > 0 && <Small data-disk-small>
            { small.slice( 0, MAX_SMALL ).map( ( { part } ) => <span key={ part.id }><i aria-hidden="true" data-hue={ hue_of( part ) } style={ { '--hue': hue_of( part ) } } />{ part.name } { disk_size( part.bytes ) }</span> ) }
            { small.length > MAX_SMALL && <span>+ { small.length - MAX_SMALL } smaller</span> }
        </Small> }
    </>

}

/** What is using the disk: folders as blocks by size, and what `babysit prune` would clear. */
export function DiskSheet() {

    const { map, loading, measuring, error, measure } = use_disk_map()
    const can_measure = use_store( can_measure_disk )
    const disks = map?.disks || []
    const age = use_clock( at => map?.measured_at ? age_label( new Date( map.measured_at ).toISOString(), at ) : null )
    const can_bytes = disks.flatMap( disk => disk.groups ).reduce( ( sum, group ) => sum + group.can_bytes, 0 )

    const measured = <Measured role="status">
        { measuring ? `Measuring…` : age && `Measured ${ age }` }
        { can_measure && <Button $bare $icon aria-label="Measure again" disabled={ loading || measuring } onClick={ measure } title="Measure again" type="button"><RefreshCw aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
    </Measured>

    return <Sheet close={ () => set_ui( { disk: false } ) } title="What is using the disk?" width="48rem">
        { error && <Muted role="alert">Could not measure the disk: { error }</Muted> }
        { disks.map( ( disk, index ) => <Disk aside={ index === 0 && measured } disk={ disk } key={ disk.path } named={ disks.length > 1 } /> ) }
        { !disks.length && <Top>
            <Muted>{ loading ? `Loading…` : measuring ? `The first look takes a few minutes on a large disk. Folders appear as they are found.` : `Not measured yet.` }</Muted>
            { measured }
        </Top> }
        { can_bytes > 0 && <Hint>
            <span><b>Up to { disk_size( can_bytes ) } can go.</b> On the server, run <code>{ PRUNE }</code>. It asks before it deletes.</span>
            <Button $bare $icon aria-label="Copy command" onClick={ copy_command } title="Copy command" type="button"><Copy aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </Hint> }
    </Sheet>

}
