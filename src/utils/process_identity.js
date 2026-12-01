import { readFileSync } from 'fs'

// Dependency-free on purpose: the host pane entry imports this before
// ~/.babysitrc or BABYSIT_HOME are resolved (src/index.js)

/** Identify a Linux boot; unavailable identity never proves a lock stale. */
export const get_boot_id = () => {

    try {
        return readFileSync( `/proc/sys/kernel/random/boot_id`, `utf8` ).trim() || null
    } catch {
        return null
    }

}

/** Linux process start ticks distinguish a reused PID from its original owner. */
export const get_process_identity = ( pid = process.pid ) => {

    try {
        const stat = readFileSync( `/proc/${ pid }/stat`, `utf8` )
        return stat.slice( stat.lastIndexOf( `)` ) + 2 ).split( /\s+/ )[ 19 ] || null
    } catch {
        return null
    }

}

/** Process group of a live process (stat field 5), null when unreadable. */
export const get_process_group = ( pid = process.pid ) => {

    try {
        const stat = readFileSync( `/proc/${ pid }/stat`, `utf8` )
        return Number( stat.slice( stat.lastIndexOf( `)` ) + 2 ).split( /\s+/ )[ 2 ] ) || null
    } catch {
        return null
    }

}
