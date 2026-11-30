import { select_stored_session } from './recover.js'
import { thread_id_of } from '../threads/identity.js'
import { rename_thread } from '../web_host/rename.js'

/**
 * `babysit rename <number|id> <name>`: rename a session's thread. Any launch
 * id of the thread (or its list number) selects it; the latest launch and
 * the thread's web name both change, so list, watch and the web agree.
 * @param {Object} cmd - Parsed command { session_id, name }
 * @param {Object} [seams]
 * @param {Function} [seams.select=select_stored_session] - Selector → stored session
 * @param {Function} [seams.rename=rename_thread] - Thread renamer
 * @param {Function} [seams.print=console.log] - Output
 */
export const cmd_rename = async ( cmd, { select = select_stored_session, rename = rename_thread, print = console.log } = {} ) => {

    const session = await select( String( cmd.session_id ) )
    const { name } = await rename( thread_id_of( session ), cmd.name )
    print( `Renamed ${ session.babysit_id } to "${ name }".` )

}
