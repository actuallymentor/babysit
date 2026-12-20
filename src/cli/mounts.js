import { existsSync } from 'fs'

import { add_mount, read_mounts, remove_mount } from '../mounts/store.js'
import { detect_mode } from '../utils/platform.js'

/**
 * `babysit mounts [list] | add NAME HOST_PATH [CONTAINER_PATH] [--read-only] | remove NAME`
 *
 * Definitions are host-only: inside a session container the command refuses,
 * and the file it edits (~/.babysitrc.yaml) is never mounted there anyway.
 * @param {Object} cmd - Parsed command
 * @param {Object} [deps] - Seams: print, mode, store options
 * @returns {number} Exit code
 */
export const cmd_mounts = ( cmd, { print = console.log, mode = detect_mode(), store = {} } = {} ) => {

    const { mount_verb: verb, mount_name: name } = cmd

    if( verb !== `list` && mode === `container` ) {
        throw new Error( `Named mounts are defined on the host only; run babysit mounts ${ verb } outside a session` )
    }

    if( verb === `add` ) {
        const mount = add_mount( { name, source: cmd.mount_source, target: cmd.mount_target, readonly: cmd.flags.read_only === true }, store )
        print( `Added ${ mount.name }: ${ mount.source } → ${ mount.target }${ mount.readonly ? ` (read-only)` : `` }` )
        print( `Pick it with --mounts ${ mount.name } or the Mounts chips in the web's new-thread sheet.` )
        return 0
    }

    if( verb === `remove` ) {
        const removed = remove_mount( name, store )
        print( removed ? `Removed ${ name }; sessions that had it start without it.` : `No mount named ${ name }.` )
        return removed ? 0 : 1
    }

    const { mounts, problems } = read_mounts( store )
    problems.forEach( problem => print( `! ${ problem }` ) )
    if( !mounts.length ) {
        print( `No named mounts. Offer a host folder with: babysit mounts add NAME HOST_PATH [CONTAINER_PATH] [--read-only]` )
        return problems.length ? 1 : 0
    }

    const width = Math.max( ...mounts.map( mount => mount.name.length ) )
    for( const mount of mounts ) {
        const flags = [ mount.readonly && `read-only`, !existsSync( mount.source ) && `missing on host` ].filter( Boolean )
        print( `${ mount.name.padEnd( width ) }  ${ mount.source } → ${ mount.target }${ flags.length ? `  (${ flags.join( `, ` ) })` : `` }` )
    }
    return problems.length ? 1 : 0

}
