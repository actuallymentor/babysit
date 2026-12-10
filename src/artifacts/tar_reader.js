import { ArtifactError } from './tree.js'

/**
 * A minimal, strict tar reader for one purpose: unpack the stream a container
 * produced for `babysit artifact <path>` into a tree writer.
 *
 * Understands ustar (prefix + name), GNU `L` long names and PAX `x` headers
 * (`path`, `size`). Accepts regular files (`0`, NUL) and directories (`5`)
 * only; links, devices and fifos fail the whole publish, naming the entry.
 * Every name must sit under the single top-level entry the archiver was
 * given (`root_name`), which is stripped. Caps are the writer's: it throws
 * as soon as a byte or file limit is crossed, mid-stream.
 */

const BLOCK = 512
const MAX_META_BYTES = 64 * 1_024

const refuse = message => {
    throw new ArtifactError( message )
}

const TYPE_NAMES = { 1: `a hard link`, 2: `a symlink`, 3: `a character device`, 4: `a block device`, 6: `a fifo`, 7: `a contiguous file` }

// NUL-terminated ASCII/UTF-8 field
const field = ( header, start, length ) => {
    const slice = header.subarray( start, start + length )
    const end = slice.indexOf( 0 )
    return slice.subarray( 0, end === -1 ? length : end ).toString( `utf8` )
}

// Octal, or GNU base-256 when the high bit of the first byte is set
const number_field = ( header, start, length ) => {
    if( header[ start ] & 0x80 ) {
        let value = header[ start ] & 0x7f
        for( let index = 1; index < length; index++ ) value = value * 256 + header[ start + index ]
        if( !Number.isSafeInteger( value ) ) refuse( `Corrupt archive (size)` )
        return value
    }
    const text = field( header, start, length ).trim()
    if( !text ) return 0
    if( !/^[0-7]+$/.test( text ) ) refuse( `Corrupt archive (number field)` )
    return Number.parseInt( text, 8 )
}

const checksum_ok = header => {
    const stored = number_field( header, 148, 8 )
    let sum = 0
    for( let index = 0; index < BLOCK; index++ ) sum += index >= 148 && index < 156 ? 0x20 : header[ index ]
    return sum === stored
}

// PAX records: "<len> <key>=<value>\n", len counting the whole record
const parse_pax = buffer => {
    const values = {}
    let offset = 0
    while( offset < buffer.length ) {
        const space = buffer.indexOf( 0x20, offset )
        if( space === -1 ) break
        const length = Number.parseInt( buffer.subarray( offset, space ).toString( `ascii` ), 10 )
        if( !Number.isSafeInteger( length ) || length <= 0 || offset + length > buffer.length ) refuse( `Corrupt archive (pax header)` )
        const record = buffer.subarray( space + 1, offset + length - 1 ).toString( `utf8` )
        const equals = record.indexOf( `=` )
        if( equals > 0 ) values[ record.slice( 0, equals ) ] = record.slice( equals + 1 )
        offset += length
    }
    return values
}

/**
 * Strip the archiver's top-level entry and reject anything outside it.
 * @returns {string} Relative path, `` for the top-level entry itself
 */
const relative_name = ( raw, root_name ) => {
    if( raw.includes( `\0` ) ) refuse( `Archive entry name contains NUL` )
    if( raw.startsWith( `/` ) ) refuse( `Archive entry is absolute: ${ raw }` )
    let name = raw
    while( name.startsWith( `./` ) ) name = name.slice( 2 )
    name = name.replace( /\/+$/, `` )
    if( name === root_name ) return ``
    if( !name.startsWith( `${ root_name }/` ) ) refuse( `Unexpected archive entry: ${ raw }` )
    return name.slice( root_name.length + 1 )
}

/**
 * Build a push-style extractor.
 * @param {Object} options
 * @param {string} options.root_name - The single top-level name the archive holds
 * @param {Object} options.writer - From create_tree_writer
 * @returns {{ write: Function, end: Function }} end() → `'file'|'dir'` (what the root was)
 */
export const create_tar_extractor = ( { root_name, writer } ) => {

    if( !root_name || root_name.includes( `/` ) || root_name === `.` || root_name === `..` ) refuse( `Invalid archive root` )

    let pending = Buffer.alloc( 0 )
    let state = `header`
    let remaining = 0
    let padding = 0
    let file = null
    let meta = null
    let next = {}
    let entry_size = 0
    let root_type = null
    let zero_blocks = 0

    const entry_done = size => {
        padding = ( BLOCK - size % BLOCK ) % BLOCK
        state = `padding`
    }

    const header = block => {

        if( block.every( byte => byte === 0 ) ) {
            zero_blocks++
            if( zero_blocks >= 2 ) state = `done`
            return
        }
        if( zero_blocks ) refuse( `Corrupt archive (data after end marker)` )
        if( !checksum_ok( block ) ) refuse( `Corrupt archive (checksum)` )

        const type = String.fromCharCode( block[ 156 ] || 0x30 )
        const magic = block.subarray( 257, 263 ).toString( `latin1` )
        const prefix = magic === `ustar\0` ? field( block, 345, 155 ) : ``
        const header_name = prefix ? `${ prefix }/${ field( block, 0, 100 ) }` : field( block, 0, 100 )
        const own_size = number_field( block, 124, 12 )

        // Metadata for the next entry
        if( [ `x`, `g`, `L`, `K` ].includes( type ) ) {
            if( own_size > MAX_META_BYTES ) refuse( `Corrupt archive (oversized metadata)` )
            meta = { type, chunks: [], size: own_size }
            remaining = own_size
            state = remaining ? `meta` : `header`
            if( !remaining ) finish_meta()
            return
        }

        // PAX / GNU overrides apply to this one entry only
        const size = next.size ?? own_size
        const path = relative_name( next.path ?? header_name, root_name )
        next = {}

        if( type === `5` ) {
            if( root_type === `file` ) refuse( `Unexpected archive layout` )
            root_type = `dir`
            // Directories carry no data: a sized one would stream bytes past the cap
            if( size ) refuse( `Unexpected archive layout` )
            if( path ) writer.directory( path )
            state = `header`
            return
        }

        if( type !== `0` ) refuse( `Refusing to publish: ${ path || root_name } is ${ TYPE_NAMES[ type ] || `an unsupported entry (type ${ JSON.stringify( type ) })` }` )

        // The archived path was a single file: it keeps its own name
        if( !path ) {
            if( root_type ) refuse( `Unexpected archive layout` )
            root_type = `file`
            file = writer.open_file( root_name )
        } else {
            if( root_type === `file` ) refuse( `Unexpected archive layout` )
            root_type = `dir`
            file = writer.open_file( path )
        }
        remaining = entry_size = size
        if( !size ) {
            file.close()
            file = null
            state = `header`
        } else state = `data`

    }

    const finish_meta = () => {
        const buffer = Buffer.concat( meta.chunks )
        if( meta.type === `x` ) {
            const values = parse_pax( buffer )
            if( values.path !== undefined ) next.path = values.path
            if( values.size !== undefined ) {
                if( !/^\d+$/.test( values.size ) ) refuse( `Corrupt archive (pax size)` )
                next.size = Number( values.size )
            }
        } else if( meta.type === `g` ) {
            // A global path would rename every entry; nothing legitimate does that
            if( parse_pax( buffer ).path !== undefined ) refuse( `Unsupported archive (global path)` )
        } else if( meta.type === `L` ) {
            next.path = field( buffer, 0, buffer.length )
        }
        // `K` (long link target) only precedes a link, which is refused anyway
        entry_done( meta.size )
        meta = null
    }

    const step = () => {

        if( state === `done` ) {
            pending = Buffer.alloc( 0 )
            return false
        }

        if( state === `header` ) {
            if( pending.length < BLOCK ) return false
            const block = pending.subarray( 0, BLOCK )
            pending = pending.subarray( BLOCK )
            header( block )
            return true
        }

        if( state === `padding` ) {
            const take = Math.min( padding, pending.length )
            pending = pending.subarray( take )
            padding -= take
            if( padding ) return false
            state = `header`
            return true
        }

        if( !pending.length ) return false
        const take = Math.min( remaining, pending.length )
        const chunk = pending.subarray( 0, take )
        pending = pending.subarray( take )
        remaining -= take

        if( state === `data` ) file.write( chunk )
        if( state === `meta` ) meta.chunks.push( Buffer.from( chunk ) )

        if( !remaining ) {
            if( state === `data` ) {
                file.close()
                file = null
            }
            if( state === `meta` ) finish_meta()
            else entry_done( entry_size )
        }
        return true

    }

    return {

        /** Feed a chunk; throws on any violation. */
        write( chunk ) {
            pending = pending.length ? Buffer.concat( [ pending, chunk ] ) : chunk
            while( step() ) {
                // Each step consumes a header, padding or a data slice
            }
            // Keep only the unconsumed tail; never retain the caller's big chunk
            if( pending.length ) pending = Buffer.from( pending )
        },

        /**
         * The stream ended: it must have ended cleanly.
         * @returns {'file'|'dir'}
         */
        /** Give up mid-stream: close any half-written file. */
        abort() {
            if( file ) file.abort()
            file = null
        },

        end() {
            if( file ) file.abort()
            if( state !== `done` && !( state === `header` && zero_blocks >= 1 ) ) refuse( `Truncated archive` )
            if( !root_type ) refuse( `Nothing to publish` )
            return root_type
        },

    }

}
