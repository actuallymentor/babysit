import { flags_from_modifiers } from '../cli/registry.js'
import { LAUNCH_SWITCHES, MOUNT_NAME } from '../web_bridge/protocol.js'

/**
 * A stored launch as web launch options: mode, every launch switch, ports
 * and named mounts. A restart starts from this and lays the sheet's picks
 * on top, so the dispatcher can check the launch a restart will really make
 * (src/web_host/op.js builds the restart itself from the same base).
 * @param {Object} session - Stored launch record
 * @returns {{ mode: string, ports: string[], mounts: string[] }} Plus one boolean per LAUNCH_SWITCHES key
 */
export const stored_launch_options = session => {

    const current = flags_from_modifiers( session.modifiers )
    // What it asked for, as requested_mounts reads it (src/mounts/store.js)
    const mounts = [ session.mounts_wanted, session.mounts ].find( Array.isArray ) || []

    return {
        mode: current.sandbox ? `sandbox` : current.mudbox ? `mudbox` : `regular`,
        ...Object.fromEntries( LAUNCH_SWITCHES.map( flag => [ flag, Boolean( current[ flag ] ) ] ) ),
        ports: Array.isArray( session.ports ) ? session.ports : [],
        mounts: mounts.filter( name => MOUNT_NAME.test( name ) ),
    }

}
