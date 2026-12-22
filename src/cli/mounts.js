import { add_mount, host_view, mount_problem, nested_launch, read_mounts, remove_mount } from '../mounts/store.js'

/**
 * `babysit mounts [list] | add NAME HOST_PATH [CONTAINER_PATH] [--read-only] | remove NAME`
 *
 * Definitions are host-only: inside a session (or a launch from one) the command refuses,
 * and the file it edits (~/.babysitrc.yaml) is never mounted there anyway.
 * @param {Object} cmd - Parsed command
 * @param {Object} [deps] - Seams: print, nested, store options
 * @returns {number} Exit code
 */
export const cmd_mounts = ( cmd, { print = console.log, nested = nested_launch(), store = {} } = {} ) => {

    const { mount_verb: verb, mount_name: name } = cmd

    if( verb !== `list` && nested ) {
        throw new Error( `Named mounts are defined on the host only; run babysit mounts ${ verb } outside a session` )
    }

    if( verb === `add` ) {
        // A repeated --read-only parses as a list; any true counts
        const readonly = [ cmd.flags.read_only ].flat().some( value => value === true || value === `true` )
        const mount = add_mount( { name, source: cmd.mount_source, target: cmd.mount_target, readonly }, store )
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

    // The launch's own health check, so list never calls healthy what a start refuses
    const view = host_view( { protect: { home: store.home, babysit_dir: store.babysit_dir, config_path: store.path, ...store.sockets && { sockets: store.sockets } }, writable_roots: store.writable_roots } )
    const width = Math.max( ...mounts.map( mount => mount.name.length ) )
    for( const mount of mounts ) {
        const notes = [ mount.readonly && `read-only`, mount_problem( mount, view ) ].filter( Boolean )
        print( `${ mount.name.padEnd( width ) }  ${ mount.source } → ${ mount.target }${ notes.length ? `  (${ notes.join( `; ` ) })` : `` }` )
    }
    return problems.length ? 1 : 0

}
