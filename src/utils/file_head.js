import { closeSync, openSync, readSync } from 'fs'

/**
 * The first `bytes` of a file, without reading the rest (a claude binary is
 * hundreds of MB; a shim marker sits on line 2).
 * @param {string} path - File to read
 * @param {number} [bytes=512] - Head size
 * @returns {string} Latin-1 text, empty when unreadable
 */
export const read_head = ( path, bytes = 512 ) => {

    let fd = null
    try {
        fd = openSync( path, `r` )
        const buffer = Buffer.alloc( bytes )
        const read = readSync( fd, buffer, 0, bytes, 0 )
        return buffer.subarray( 0, read ).toString( `latin1` )
    } catch {
        return ``
    } finally {
        if( fd !== null ) closeSync( fd )
    }

}

/**
 * Line 2 of a file, read from its head only.
 * @param {string} path - File to read
 * @returns {string} The line, empty when absent or unreadable
 */
export const second_line = path => read_head( path ).split( `\n` )[ 1 ] || ``
