/**
 * What fills the disk: `GET /api/disk-map` checked, and cut into blocks. Pure.
 *
 * A node is `{ id, name, bytes, note, path, can_bytes, kids }`, largest first.
 */

const HOUR_MS = 60 * 60_000
// The host says every few seconds that it is still at it
const STOPPED_MS = 2 * 60_000
const MAX_DEPTH = 40

const list = value => Array.isArray( value ) ? value : []
const text = value => typeof value === `string` ? value : ``
const size = value => Number.isFinite( value ) && value > 0 ? value : 0

const node = ( raw, depth = 0 ) => ( {
    id: text( raw?.id ) || text( raw?.path ) || text( raw?.name ),
    name: text( raw?.name ),
    bytes: size( raw?.bytes ),
    note: text( raw?.note ),
    path: text( raw?.path ),
    can_bytes: size( raw?.can_bytes ),
    kids: depth < MAX_DEPTH ? nodes( raw?.kids, depth + 1 ) : [],
} )

const nodes = ( raw, depth ) => list( raw ).map( kid => node( kid, depth ) ).filter( ( { name, bytes } ) => name && bytes )

/**
 * Check the document.
 * @param {Object|null} raw - Body of `/api/disk-map`, null before the first measurement
 * @returns {{ measuring: boolean, measured_at: number|null, checked_at: number|null, error: string|null, disks: Object[] }|null}
 */
export const normalize_disk_map = raw => {

    if( !raw || typeof raw !== `object` ) return null

    return {
        measuring: raw.measuring === true,
        measured_at: Date.parse( raw.measured_at ) || null,
        checked_at: Date.parse( raw.checked_at ) || null,
        error: text( raw.error ) || null,
        disks: list( raw.disks ).map( disk => ( {
            path: text( disk?.path ),
            total_bytes: size( disk?.total_bytes ),
            free_bytes: size( disk?.free_bytes ),
            used_bytes: size( disk?.used_bytes ),
            groups: nodes( disk?.groups, 1 ),
        } ) ).filter( ( { total_bytes } ) => total_bytes ),
    }

}

/** Whether the host is measuring right now; one that went quiet has stopped. */
export const is_measuring = ( map, now = Date.now() ) => Boolean( map?.measuring ) && now - map.checked_at < STOPPED_MS

/** Whether opening the window should measure: never done, stopped halfway, or over an hour ago. */
export const is_due = ( map, now = Date.now() ) => !is_measuring( map, now ) && !( map?.measured_at && !map.measuring && now - map.measured_at < HOUR_MS )

/**
 * Follow a path of node ids as far as it still exists: a new measurement may lack a folder.
 * @param {Object[]} groups - Top level of a disk
 * @param {string[]} ids - One id per level
 * @returns {Object[]} The nodes on the way, outermost first
 */
export const follow = ( groups, ids ) => {
    const [ id, ...deeper ] = ids
    const found = groups.find( entry => entry.id === id )
    return found ? [ found, ...follow( found.kids, deeper ) ] : []
}

// The least square block of a row laid along `side`
const worst_ratio = ( areas, side ) => {
    const total = areas.reduce( ( sum, area ) => sum + area, 0 )
    return Math.max( ...areas.map( area => Math.max( side * side * area / ( total * total ), total * total / ( side * side * area ) ) ) )
}

/**
 * Squarified treemap: fill a box with one block per node, as square as they get.
 * @param {Object[]} parts - Nodes with `bytes`
 * @param {number} width
 * @param {number} height
 * @returns {Array<{ part: Object, x: number, y: number, width: number, height: number }>} Largest first
 */
export const pack_blocks = ( parts, width, height ) => {

    const total = parts.reduce( ( sum, { bytes } ) => sum + bytes, 0 )
    if( !total || width <= 0 || height <= 0 ) return []

    const waiting = [ ...parts ].sort( ( one, two ) => two.bytes - one.bytes ).map( part => ( { part, area: part.bytes / total * width * height } ) )
    const placed = []
    let box = { x: 0, y: 0, width, height }

    while( waiting.length ) {

        // A row along the short side takes blocks for as long as they get squarer
        const side = Math.min( box.width, box.height )
        const row = [ waiting.shift() ]
        const areas = () => row.map( ( { area } ) => area )
        while( waiting.length && worst_ratio( [ ...areas(), waiting[ 0 ].area ], side ) <= worst_ratio( areas(), side ) ) row.push( waiting.shift() )

        const depth = areas().reduce( ( sum, area ) => sum + area, 0 ) / side
        const upright = box.width >= box.height
        let along = 0
        for( const { part, area } of row ) {
            const length = area / depth
            placed.push( upright
                ? { part, x: box.x, y: box.y + along, width: depth, height: length }
                : { part, x: box.x + along, y: box.y, width: length, height: depth } )
            along += length
        }

        box = upright
            ? { ...box, x: box.x + depth, width: Math.max( 1e-6, box.width - depth ) }
            : { ...box, y: box.y + depth, height: Math.max( 1e-6, box.height - depth ) }

    }

    return placed

}
