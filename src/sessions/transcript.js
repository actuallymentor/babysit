import { join } from 'path'

import { get_agent } from '../agents/index.js'
import { docker_command_prefix, get_agent_state_mounts } from '../docker/run.js'
import { run } from '../utils/exec.js'
import { STATE_READERS } from './state_readers.js'
import { is_host_session, session_workspace } from './store.js'
import { read_private_file } from '../runtime/host/private_fs.js'
import { HOST_ROOTS, host_session_dir, session_host_roots } from '../runtime/host/layout.js'

// Include Docker's start/remove overhead, which can exceed 30 seconds even for
// a tiny read-only probe on a busy daemon. The boot sweep remains bounded.
const PROBE_TIMEOUT_MS = 60_000

// Inspect only native state volumes, without network, credentials or workspace
// writes. A missing conversation must never turn an unattended resume into new work.
// Arguments: agent, native id, then the agent's state roots in adapter order.
export const CHECK_TRANSCRIPT = STATE_READERS + `
import sys
agent, ident, *roots = sys.argv[1:]
state = pathlib.Path(roots[0])
found = False


def document(file):
    if file.is_symlink() or not file.is_file(): return {}
    try:
        if file.stat().st_size > 64 * 1024 * 1024: return {}
        value = json.loads(file.read_text())
        return value if isinstance(value, dict) else {}
    except (OSError, ValueError, UnicodeError): return {}


if agent == 'claude':
    # Claude may prepend queue/title events. Bound individual records, but
    # inspect enough history to find real root conversation data.
    for file in state.glob('*/' + ident + '.jsonl'):
        found = found or any(record.get('sessionId') == ident and record.get('type') in ('user', 'assistant')
                            and not record.get('isSidechain') for record in json_records(file, 256))
elif agent == 'codex':
    found = codex_root_rollout(state, ident)
elif agent == 'opencode':
    for file in state.glob('storage/session/*/' + ident + '.json'):
        record = document(file)
        found = found or record.get('id') == ident and not record.get('parentID')
    for file in state.glob('**/*.db'):
        if found: break
        if file.is_symlink() or not file.is_file(): continue
        try:
            with isolated_sqlite(file) as db:
                found = db.execute('SELECT 1 FROM session WHERE id = ? AND parent_id IS NULL LIMIT 1', (ident,)).fetchone() is not None
        except (sqlite3.Error, OSError): pass
elif agent == 'antigravity':
    # One SQLite file per conversation; source 17 = CORTEX_TRAJECTORY_SOURCE_CLI
    file = state / 'conversations' / (ident + '.db')
    if file.is_file() and not file.is_symlink():
        try:
            with isolated_sqlite(file) as db:
                found = db.execute('SELECT 1 FROM trajectory_meta WHERE cascade_id = ? AND source = 17 LIMIT 1', (ident,)).fetchone() is not None \
                    and db.execute('SELECT 1 FROM steps LIMIT 1').fetchone() is not None
        except (sqlite3.Error, OSError): pass
sys.exit(0 if found else 1)
`

/**
 * Host launches read the user's own native store (`~/.claude/projects` or
 * CLAUDE_CONFIG_DIR) with the launch's python, isolated mode.
 * @param {Object} session - Host launch record
 * @param {Function} run_command - Async process runner
 */
const verify_host_transcript = async ( session, run_command ) => {

    const python = session.host_launch?.python || `python3`
    try {
        await run_command( python, [ `-I`, `-c`, CHECK_TRANSCRIPT, session.agent, session.agent_session_id, ...session_host_roots( session ) ], {}, PROBE_TIMEOUT_MS )
    } catch {
        throw new Error( `Exact conversation could not be read from the host store: ${ session.agent_session_id }` )
    }

}

/** Verify an exact native conversation in existing persistent volumes before resuming. */
export const verify_session_transcript = async ( session, { run_command = run } = {} ) => {

    if( !/^[a-zA-Z0-9_-]{1,256}$/.test( session.agent_session_id || `` ) ) {
        throw new Error( `Missing exact native conversation ID` )
    }
    if( is_host_session( session ) ) return verify_host_transcript( session, run_command )
    if( !/^sha256:[a-f0-9]{64}$/.test( session.image_id || `` ) ) throw new Error( `Missing saved image identity` )
    const agent = get_agent( session.agent )
    if( !agent ) throw new Error( `Unsupported agent: ${ session.agent }` )
    if( session.mode?.sandbox || session.sandbox || session.modifiers?.includes( `sandbox` ) ) throw new Error( `Sandbox conversations are ephemeral` )
    const mounts = get_agent_state_mounts( agent, session_workspace( session ), {}, session.owner, session.logins?.[ agent.name ] )
    const [ command, ...prefix ] = docker_command_prefix()
    await run_command( command, [ ...prefix, `volume`, `inspect`, ...mounts.map( mount => mount.source ) ], {}, 15_000 )
    try {
        await run_command( command, [
            ...prefix, `run`, `--rm`, `--network`, `none`, `--read-only`, `--tmpfs`, `/tmp:rw,nosuid,nodev,size=512m`, `--user`, `0`,
            ...mounts.flatMap( mount => [ `-v`, `${ mount.source }:${ mount.target }:ro` ] ),
            `--entrypoint`, `python3`, session.image_id, `-c`, CHECK_TRANSCRIPT,
            session.agent, session.agent_session_id, ...mounts.map( mount => mount.target ),
        ], {}, PROBE_TIMEOUT_MS )
    } catch {
        throw new Error( `Exact conversation could not be read from its saved volumes: ${ session.agent_session_id }` )
    }

}


const READ_IDENTITY = `
import os, pathlib, stat, sys
root, launch_id, suffix = sys.argv[1:]
path = pathlib.Path(root, '.babysit-identities', launch_id + suffix + '.json')
try:
    descriptor = os.open(path, os.O_RDONLY | os.O_NOFOLLOW | os.O_NONBLOCK)
    try:
        metadata = os.fstat(descriptor)
        if not stat.S_ISREG(metadata.st_mode) or metadata.st_nlink != 1 or metadata.st_size > 4096: sys.exit(1)
        content = os.read(descriptor, 4097)
        if len(content) > 4096: sys.exit(1)
        sys.stdout.buffer.write(content)
    finally:
        os.close(descriptor)
except FileNotFoundError:
    pass
`

/**
 * A host launch's receipt from `sessions/<id>/receipts/` (BABYSIT_RECEIPT_DIR),
 * read in-process with the container reader's limits.
 * @returns {string} Raw content; empty when no receipt was written
 */
const read_host_receipt = ( session, launch_id, suffix, roots ) => {
    try {
        return read_private_file( join( host_session_dir( session.babysit_id, roots ), `receipts`, `${ launch_id }${ suffix }.json` ), { max_bytes: 4_096 } ) ?? ``
    } catch ( error ) {
        throw new Error( `Unreadable durable session receipt: ${ error.message }` )
    }
}

/** Parse and bind a raw receipt to its launch; empty means none was written. */
const valid_receipt = ( output, session, launch_id ) => {

    if( !output.trim() ) return null
    if( Buffer.byteLength( output ) > 4096 ) throw new Error( `Oversized durable session identity` )
    const record = JSON.parse( output )
    if( record?.version !== 1 || record.launch_id !== launch_id || record.agent !== session.agent ) {
        throw new Error( `Invalid durable session receipt` )
    }
    return record

}

/**
 * Recover the last fsynced root binding even when host polling missed /clear.
 * Returns null when no mirror was written; unreadable existing state fails closed.
 * @param {Object} session - Launch with verified owner, immutable image and capture ID
 * @param {Object} [options] - Async command runner seam
 * @returns {Promise<Object|null>} Authoritative native identity
 */
const read_durable_receipt = async ( session, suffix, run_command, roots = HOST_ROOTS ) => {

    const launch_id = session.completion_capture?.launch_id
    if( !/^[a-f0-9-]{36}$/.test( launch_id || `` ) || session.mode?.sandbox || session.sandbox || session.modifiers?.includes( `sandbox` ) ) return null
    if( is_host_session( session ) ) return valid_receipt( read_host_receipt( session, launch_id, suffix, roots ), session, launch_id )
    if( !/^sha256:[a-f0-9]{64}$/.test( session.image_id || `` ) ) throw new Error( `Missing saved image identity` )
    const agent = get_agent( session.agent )
    if( !agent ) throw new Error( `Unsupported agent: ${ session.agent }` )
    const [ mount ] = get_agent_state_mounts( agent, session_workspace( session ), {}, session.owner, session.logins?.[ agent.name ] )
    const [ command, ...prefix ] = docker_command_prefix()
    await run_command( command, [ ...prefix, `volume`, `inspect`, mount.source ], {}, 15_000 )
    const output = await run_command( command, [
        ...prefix, `run`, `--rm`, `--network`, `none`, `--read-only`, `--user`, `0`,
        `-v`, `${ mount.source }:${ mount.target }:ro`,
        `--entrypoint`, `python3`, session.image_id, `-c`, READ_IDENTITY, mount.target, launch_id, suffix,
    ], {}, PROBE_TIMEOUT_MS )
    return valid_receipt( output, session, launch_id )

}

/** Recover the last fsynced root binding, including /clear changes missed by host polling. */
export const refresh_durable_identity = async ( session, { run_command = run, roots } = {} ) => {

    const record = await read_durable_receipt( session, ``, run_command, roots )
    if( !record ) return null
    if( typeof record.session_id !== `string` || !/^[a-zA-Z0-9_-]{1,256}$/.test( record.session_id )
        || typeof record.captured_at !== `string` || !Number.isFinite( Date.parse( record.captured_at ) ) ) {
        throw new Error( `Invalid durable session identity` )
    }
    return record

}

/** Read a native exit receipt; status zero counts as clean only when interrupted is false. */
export const read_durable_exit = async ( session, { run_command = run, roots } = {} ) => {

    const record = await read_durable_receipt( session, `.exit`, run_command, roots )
    if( !record ) return null
    if( !Number.isInteger( record.exit_status ) || record.exit_status < 0 || record.exit_status > 255
        || typeof record.interrupted !== `boolean` || typeof record.exited_at !== `string`
        || !Number.isFinite( Date.parse( record.exited_at ) ) ) {
        throw new Error( `Invalid durable session exit` )
    }
    return record

}
