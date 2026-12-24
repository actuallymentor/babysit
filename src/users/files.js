import { join } from 'path'

import { BABYSIT_DIR, WEB_PREFS_PATH } from '../utils/paths.js'
import { USER_ID, is_admin } from './store.js'

/**
 * Where each colleague's own host files live. The admin keeps today's paths
 * (`~/.babysit/web-prefs.json`, `~/.babysit/claude-accounts.json`); a
 * colleague gets a folder of their own:
 *
 *   ~/.babysit/users/<id>/web-prefs.json         their web preferences (notify levels inside)
 *   ~/.babysit/users/<id>/claude-accounts.json   their pasted Claude logins (same format as the host's)
 */

export const USERS_DIR = join( BABYSIT_DIR, `users` )

/**
 * A colleague's private folder.
 * @param {string} id - Colleague id (never the admin)
 * @param {string} [root=USERS_DIR] - Users root (tests)
 * @returns {string}
 */
export const user_dir = ( id, root = USERS_DIR ) => {
    if( !USER_ID.test( id || `` ) ) throw new Error( `Invalid user id` )
    return join( root, id )
}

/**
 * A colleague's Claude login registry (the admin's is ACCOUNTS_PATH).
 * @param {string} id - Colleague id
 * @param {string} [root=USERS_DIR] - Users root (tests)
 * @returns {string}
 */
export const user_accounts_path = ( id, root = USERS_DIR ) => join( user_dir( id, root ), `claude-accounts.json` )

/**
 * Whose web prefs file a person reads and writes: admin → the legacy file.
 * @param {string|undefined} user - Requester or thread owner (missing = admin)
 * @param {Object} [options]
 * @param {string} [options.admin_path=WEB_PREFS_PATH] - The admin's prefs file
 * @param {string} [options.root=USERS_DIR] - Users root (tests)
 * @returns {string}
 */
export const prefs_path_for = ( user, { admin_path = WEB_PREFS_PATH, root = USERS_DIR } = {} ) =>
    is_admin( user ) ? admin_path : join( user_dir( user, root ), `web-prefs.json` )
