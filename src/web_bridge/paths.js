import { join } from 'path'

import { BABYSIT_DIR } from '../utils/paths.js'

export const WEB_BRIDGE_PROTOCOL = 1
export const WEB_BRIDGE_DIR = process.env.BABYSIT_WEB_BRIDGE_DIR
    || join( BABYSIT_DIR, `web-bridge` )

/**
 * Resolve every filesystem capability used by the web bridge.
 * @param {string} [root=WEB_BRIDGE_DIR] - Bridge root override
 * Global host files live in state/host/ and thread documents in state/threads/,
 * so they ride the existing read-only state mount; uploads ride the writable
 * requests mount. No compose change is needed.
 * Artifact files (state/artifacts/<id>/) and frozen public snapshots
 * (state/public/<public_id>/) ride the same read-only state mount.
 * Recordings of voice messages (state/voice/<owner>/<id>.m4a) and sent images
 * (state/images/<owner>/<short hash>) do too, and repository logos (state/logos/<id>).
 * The companion notes its public origin in requests/origin.json (it can only
 * write there); `babysit artifact` reads it to print full links.
 * @returns {{ root: string, access_dir: string, access: string, api_keys: string, state: string, threads: string, host: string, artifacts: string, public: string, voice: string, images: string, logos: string, requests: string, uploads: string, origin: string, inflight: string }}
 */
export const web_bridge_paths = ( root = WEB_BRIDGE_DIR ) => ( {
    root,
    access_dir: join( root, `access` ),
    access: join( root, `access`, `access.json` ),
    api_keys: join( root, `access`, `api-keys.json` ),
    state: join( root, `state` ),
    threads: join( root, `state`, `threads` ),
    host: join( root, `state`, `host` ),
    artifacts: join( root, `state`, `artifacts` ),
    public: join( root, `state`, `public` ),
    voice: join( root, `state`, `voice` ),
    images: join( root, `state`, `images` ),
    logos: join( root, `state`, `logos` ),
    requests: join( root, `requests` ),
    uploads: join( root, `requests`, `uploads` ),
    origin: join( root, `requests`, `origin.json` ),
    inflight: join( root, `inflight` ),
} )

// Account usage of every signed-in agent, in the state directory (account_usage.js)
export const ACCOUNT_USAGE_FILENAME = `account-usage.json`
