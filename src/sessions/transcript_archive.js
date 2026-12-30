import { spawn } from 'node:child_process'
import { chmodSync, cpSync, existsSync, mkdirSync, readdirSync, renameSync, rmSync } from 'node:fs'
import { basename, join, resolve } from 'node:path'

import { get_agent } from '../agents/index.js'
import { docker_command_prefix, get_agent_state_mounts } from '../docker/run.js'
import { get_image_name } from '../docker/update.js'
import { read_babysit_config } from '../babysit/config.js'
// Credential-looking state (OpenCode auth.json, OAuth caches) never leaves its volume
import { SECRET_FILE, ship_archive } from './archive_remote.js'
import { write_atomic_json } from '../web_bridge/files.js'
import { log } from '../utils/log.js'
import { run } from '../utils/exec.js'
import { is_host_session, session_original_workspace, session_workspace } from './store.js'
import { owner_of } from '../users/store.js'
import { thread_id_of } from '../threads/identity.js'
import { STATE_READERS } from './state_readers.js'
import { session_host_roots } from '../runtime/host/layout.js'

/*
 * Transcript archive: mirror each agent's native transcripts into a host
 * directory (config `transcript_archive`, default ~/.babysit/transcripts).
 *
 *   <root>/volumes/<volume>/…         persistent agent state, mirrored incrementally
 *   <root>/sandbox/<babysit_id>/<dir>/ sandbox sessions, copied before removal
 *   <root>/host/<babysit_id>/<agent>/  host sessions: only their own files
 *   <root>/sessions/<babysit_id>.json  index: agent, workspace, account, native id
 *
 * Native files carry every message, tool call, tool result and per-turn token
 * usage, subagents included: Claude writes <session>/subagents/agent-*.jsonl,
 * Codex gives every spawned agent its own rollout (parent links in its sqlite
 * state). Files are kept as the agents wrote them, never converted, so format
 * drift costs nothing at archive time.
 */

// Refresh while a session runs, so a crash or reboot loses at most this much
export const ARCHIVE_INTERVAL_MS = 10 * 60_000

// A full first pass over a large shared Claude volume can take a while
const ARCHIVE_TIMEOUT_MS = 10 * 60_000


/*
 * Incremental mirror, run inside the session image (host: by the launch's
 * python after HOST_SELECT_SCRIPT): argv is the destination root, then
 * (source, destination name) pairs. A directory source mirrors its tree under
 * the name; a file source lands in the name dir. A copy carries its source's
 * exact mtime, so an unchanged file costs one stat. SQLite databases go
 * through the backup API against the live file (its locking makes the
 * snapshot consistent, WAL included; the volume is mounted writable only for
 * the -shm lock file), stamped with the newest mtime of the db and its WAL.
 * Unique temp names keep concurrent monitors sharing a volume from colliding.
 */
export const MIRROR_SCRIPT = `
import os, re, shutil, sqlite3, sys, tempfile
root, pairs = sys.argv[1], sys.argv[2:]
secret = re.compile(${ JSON.stringify( SECRET_FILE.source ) }, re.I)
os.umask(0o077)
copied = 0

def stamp(path):
    times = [os.stat(path).st_mtime_ns]
    for suffix in ('-wal', '-journal'):
        if os.path.isfile(path + suffix): times.append(os.stat(path + suffix).st_mtime_ns)
    return max(times)

def is_sqlite(path):
    try:
        with open(path, 'rb') as stream: return stream.read(16) == b'SQLite format 3\\x00'
    except OSError: return False

def backup(source, target):
    # Live first: SQLite's own locking gives a consistent snapshot, WAL included
    try:
        with sqlite3.connect('file:' + source + '?mode=ro', uri=True, timeout=10) as reader, sqlite3.connect(target) as writer:
            reader.backup(writer)
        return
    except sqlite3.Error: pass
    # Unlockable (foreign filesystem, missing -shm): back up a private copy instead
    with tempfile.TemporaryDirectory() as directory:
        private = os.path.join(directory, 'db')
        shutil.copyfile(source, private)
        for suffix in ('-wal', '-journal'):
            if os.path.isfile(source + suffix): shutil.copyfile(source + suffix, private + suffix)
        with sqlite3.connect(private) as reader, sqlite3.connect(target) as writer: reader.backup(writer)

def tree(source_root, name):
    if os.path.isfile(source_root):
        yield os.path.dirname(source_root), [os.path.basename(source_root)], os.path.join(root, name)
        return
    for directory, folders, files in os.walk(source_root):
        folders[:] = [folder for folder in folders if not os.path.islink(os.path.join(directory, folder))]
        relative = os.path.relpath(directory, source_root)
        yield directory, files, os.path.normpath(os.path.join(root, name, relative))

for source_root, name in zip(pairs[::2], pairs[1::2]):
    for directory, files, out in tree(source_root, name):
        for file in files:
            source = os.path.join(directory, file)
            if secret.search(file) or file.endswith(('-wal', '-shm', '-journal')) or os.path.islink(source): continue
            target = os.path.join(out, file)
            try:
                mtime = stamp(source)
                if os.path.exists(target) and os.stat(target).st_mtime_ns == mtime: continue
                os.makedirs(out, exist_ok=True)
                handle, temporary = tempfile.mkstemp(dir=out, prefix='.' + file + '.', suffix='.babysit-partial')
                os.close(handle)
                try:
                    if is_sqlite(source): backup(source, temporary)
                    else: shutil.copyfile(source, temporary)
                    os.utime(temporary, ns=(mtime, mtime))
                    os.replace(temporary, target)
                finally:
                    if os.path.exists(temporary): os.unlink(temporary)
                copied += 1
            except (OSError, sqlite3.Error) as error:
                print('skip', source, error, file=sys.stderr)
print(copied)
`

/*
 * Host selection, prepended to MIRROR_SCRIPT and run with the launch's python:
 * argv is the destination, agent, native id, then the transcript root
 * (session_host_roots()[0]). The host stores are the user's own, so only this
 * conversation's files become mirror pairs, named relative to the transcript
 * root's parent:
 *   claude  projects/<slug>/<id>.jsonl and projects/<slug>/<id>/ (subagents)
 *   codex   the root rollout-...<id>.jsonl and every rollout descending from it
 * Codex descent follows each rollout's session_meta source, whose subagent
 * spawn names its parent_thread_id. Children are spawned after their root,
 * so date dirs older than the root's are skipped; started_at is no bound,
 * a resume resets it.
 */
export const HOST_SELECT_SCRIPT = `
import os, sys
destination, agent, ident, transcripts = sys.argv[1], sys.argv[2], sys.argv[3], pathlib.Path(sys.argv[4])
selected = []

def pick(path):
    # A file lands in its parent's mirror dir; a directory mirrors under its own name
    if path.is_symlink() or not path.exists(): return
    relative = path.relative_to(transcripts.parent)
    selected.extend([str(path), str(relative.parent if path.is_file() else relative)])

def session_meta(file):
    record = next(json_records(file, limit=1), {})
    data = record.get('payload')
    return data if record.get('type') == 'session_meta' and isinstance(data, dict) else {}

def spawned_by(source):
    # {'subagent': {'thread_spawn': {'parent_thread_id': ...}}}; nesting varies by version
    if not isinstance(source, dict): return None
    if isinstance(source.get('parent_thread_id'), str): return source['parent_thread_id']
    return next(filter(None, map(spawned_by, source.values())), None)

def claude():
    for project in transcripts.iterdir():
        if project.is_symlink() or not project.is_dir(): continue
        pick(project / (ident + '.jsonl'))
        pick(project / ident)

def codex():
    roots = [file for file in codex_rollouts(transcripts, ident) if session_meta(file).get('id') == ident]
    if not roots: return
    floor = min(file.parent.relative_to(transcripts).parts for file in roots)
    children = {}
    for file in codex_rollouts(transcripts):
        if file.parent.relative_to(transcripts).parts < floor: continue
        meta = session_meta(file)
        parent = spawned_by(meta.get('source'))
        if parent: children.setdefault(parent, []).append((meta.get('id'), file))
    for file in roots: pick(file)
    family, queue = {ident}, [ident]
    while queue:
        for child, file in children.get(queue.pop(), []):
            pick(file)
            if child and child not in family:
                family.add(child)
                queue.append(child)

if transcripts.is_dir() and not transcripts.is_symlink():
    {'claude': claude, 'codex': codex}.get(agent, lambda: None)()
sys.argv = [sys.argv[0], destination] + selected
`

/**
 * Archive root from the host config, or null when archiving is off.
 * @param {Object} [options] - Config reader seam
 * @returns {string|null}
 */
export const transcript_archive_root = ( { read_config = read_babysit_config } = {} ) => read_config().transcript_archive || null

const is_sandbox = session => Boolean( session.mode?.sandbox || session.sandbox || session.modifiers?.includes( `sandbox` ) )

// Host agents whose own files can be picked out of the shared store (OpenCode: one global SQLite)
const HOST_ARCHIVED = [ `claude`, `codex` ]

// A native id is a glob and path fragment in the host selection
const NATIVE_ID = /^[A-Za-z0-9_-]{1,256}$/

/**
 * A host session's archive dir, relative to the root: `host/<babysit_id>/<agent>`.
 * @param {Object} session - Stored host record
 * @returns {string}
 */
const host_archive_dir = session => join( `host`, session.babysit_id, session.agent )

/**
 * Stream a container path out as tar and unpack it as the current user. A plain
 * `docker cp SRC DEST` writes DEST as the Docker client's user: root under
 * BABYSIT_DOCKER_USE_SUDO, which would leave an archive the user cannot read.
 * @param {string[]} docker - Docker command with any sudo prefix
 * @param {string} source - CONTAINER:PATH
 * @param {string} out - Existing host directory
 * @returns {Promise<void>}
 */
const copy_out_of_container = ( [ command, ...prefix ], source, out ) => new Promise( ( resolve, reject ) => {

    const reader = spawn( command, [ ...prefix, `cp`, source, `-` ], { stdio: [ `ignore`, `pipe`, `ignore` ] } )
    const unpack = spawn( `tar`, [ `-x`, `-C`, out, `--no-same-owner`, `--strip-components=1` ], { stdio: [ `pipe`, `ignore`, `ignore` ] } )
    reader.stdout.pipe( unpack.stdin )
    const timer = setTimeout( () => {
        reader.kill()
        unpack.kill()
    }, ARCHIVE_TIMEOUT_MS )

    let pending = 2
    let failed = null
    const settle = name => code => {
        if( code !== 0 ) failed ||= new Error( `${ name } exited with ${ code }` )
        if( --pending ) return
        clearTimeout( timer )
        failed ? reject( failed ) : resolve()
    }
    reader.on( `error`, reject ).on( `close`, settle( `docker cp` ) )
    unpack.on( `error`, reject ).on( `close`, settle( `tar` ) )

} )

/**
 * Delete credential-looking files from a copied tree.
 * @param {string} directory - Copied state
 */
// The root may be its own mount: across filesystems, copy then remove
const cp_or_move = ( from, to ) => {
    try {
        renameSync( from, to )
    } catch ( error ) {
        if( error.code !== `EXDEV` ) throw error
        cpSync( from, to, { recursive: true } )
        rmSync( from, { recursive: true, force: true } )
    }
}

const remove_secrets = directory => readdirSync( directory, { recursive: true } )
    .filter( path => SECRET_FILE.test( String( path ).split( `/` ).at( -1 ) ) )
    .forEach( path => rmSync( join( directory, String( path ) ), { force: true } ) )

/**
 * Where a session's transcripts land, relative to the archive root. A host
 * session lists its archived transcript root, the copy of
 * session_host_roots()[0], so readers use it like a volume.
 * @param {Object} session - Stored session
 * @param {Array<{ source: string, target: string }>} mounts - Agent state mounts
 * @returns {string[]}
 */
const archived_transcripts = ( session, mounts ) => {
    if( is_host_session( session ) ) return [ join( host_archive_dir( session ), basename( session_host_roots( session )[ 0 ] ) ) ]
    if( is_sandbox( session ) ) return mounts.map( ( { target } ) => join( `sandbox`, session.babysit_id, target.split( `/` ).at( -1 ) ) )
    return mounts.map( ( { source } ) => join( `volumes`, source ) )
}

/**
 * Index entry for one session: enough to find its files and who paid for them.
 * Pure.
 * @param {Object} session - Stored session
 * @param {Array<{ source: string, target: string }>} mounts - Agent state mounts
 * @returns {Object}
 */
export const archive_index_entry = ( session, mounts ) => ( {
    version: 1,
    babysit_id: session.babysit_id,
    name: session.name || null,
    agent: session.agent,
    workspace: session_workspace( session ),
    // Usage statistics: the thread, its owner and repo survive the session record
    owner: owner_of( session ),
    thread_id: thread_id_of( session ),
    original_workspace: session_original_workspace( session ),
    control_id: session.control_id || null,
    started_at: session.started_at || null,
    archived_at: new Date().toISOString(),
    agent_session_id: session.agent_session_id || null,
    claude_account: session.claude_account || null,
    account_switches: session.account_switches || [],
    transcripts: archived_transcripts( session, mounts ),
} )

/**
 * Mirror a host session's own files with the launch's python, no Docker.
 * @param {Object} session - Stored host record
 * @param {string} root - Archive root
 * @param {Function} run_command - Async process runner
 */
const archive_host_session = async ( session, root, run_command ) => {

    const [ transcripts ] = session_host_roots( session )
    const destination = join( root, host_archive_dir( session ) )
    mkdirSync( destination, { recursive: true, mode: 0o700 } )
    const python = session.host_launch?.python || `python3`
    await run_command( python, [
        `-I`, `-c`, `${ STATE_READERS }${ HOST_SELECT_SCRIPT }${ MIRROR_SCRIPT }`,
        destination, session.agent, session.agent_session_id, transcripts,
    ], {}, ARCHIVE_TIMEOUT_MS )

}

/**
 * Mirror one session's transcripts into the archive and refresh its index.
 * Never throws: an archive failure must not disturb the session.
 * @param {Object} session - Stored session (agent, workspace, container_id, mode)
 * @param {Object} [options] - root plus command runner seam
 * @returns {Promise<boolean>} Whether the copy ran
 */
export const archive_session_transcripts = async ( session, {
    root = transcript_archive_root(),
    run_command = run,
    copy_out = copy_out_of_container,
    ship = hot => ship_archive( { hot, remote: read_babysit_config().transcript_remote } ),
} = {} ) => {

    if( !root ) return false
    const agent = get_agent( session.agent )
    if( !agent ) return false

    // Host: the user's own stores, read in place, so only a known conversation
    const host = is_host_session( session )
    if( host && ( !HOST_ARCHIVED.includes( agent.name ) || !NATIVE_ID.test( session.agent_session_id || `` ) ) ) return false

    try {

        const sandbox = is_sandbox( session )
        const mounts = host ? [] : get_agent_state_mounts( agent, session_workspace( session ), {}, session.owner, session.logins?.[ agent.name ] )
        if( !host && !mounts.length ) return false

        mkdirSync( root, { recursive: true, mode: 0o700 } )
        chmodSync( root, 0o700 )
        const [ command, ...prefix ] = host ? [] : docker_command_prefix()

        if( host ) {

            await archive_host_session( session, root, run_command )

        } else if( sandbox ) {

            // No volumes: the state only lives in the container, stopped or not
            if( !session.container_id ) return false
            // docker cp takes everything: stage beside the root (never mounted by
            // --read-transcripts), drop what looks like a credential, then swap in
            const destination = join( root, `sandbox`, session.babysit_id )
            // resolve(): a trailing slash would put `.staging` inside the mounted root
            const staging = join( `${ resolve( root ) }.staging`, session.babysit_id )
            const previous = `${ staging }.previous`
            try {

                rmSync( staging, { recursive: true, force: true } )
                mkdirSync( staging, { recursive: true, mode: 0o700 } )
                let copied = mounts.length > 0
                for( const { target } of mounts ) {
                    const out = join( staging, target.split( `/` ).at( -1 ) )
                    mkdirSync( out, { recursive: true, mode: 0o700 } )
                    const ok = await copy_out( [ command, ...prefix ], `${ session.container_id }:${ target }/.`, out )
                        .then( () => true, error => log.debug( `Transcript copy of ${ target } failed: ${ error.message }` ) )
                    copied = copied && Boolean( ok )
                }

                // A failed or partial pass (container gone) never replaces the last good copy
                if( !copied ) return false
                remove_secrets( staging )

                // Old copy aside first, so a failed publish can put it back
                mkdirSync( join( root, `sandbox` ), { recursive: true, mode: 0o700 } )
                rmSync( previous, { recursive: true, force: true } )
                if( existsSync( destination ) ) cp_or_move( destination, previous )
                try {
                    cp_or_move( staging, destination )
                } catch ( error ) {
                    rmSync( destination, { recursive: true, force: true } )
                    if( existsSync( previous ) ) cp_or_move( previous, destination )
                    throw error
                }

            } finally {
                // Unfiltered state never outlives the pass
                rmSync( staging, { recursive: true, force: true } )
                rmSync( previous, { recursive: true, force: true } )
            }

        } else {

            // No network, files owned by the host user. Writable mounts only so
            // SQLite can take its read lock (-shm); the script never writes there
            mkdirSync( join( root, `volumes` ), { recursive: true, mode: 0o700 } )
            const user = process.getuid ? [ `--user`, `${ process.getuid() }:${ process.getgid() }` ] : []
            const pairs = mounts.flatMap( ( { source }, index ) => [ `/src/${ index }`, source ] )
            await run_command( command, [
                ...prefix, `run`, `--rm`, `--network`, `none`, ...user,
                ...mounts.flatMap( ( { source }, index ) => [ `-v`, `${ source }:/src/${ index }` ] ),
                `-v`, `${ join( root, `volumes` ) }:/archive`,
                `--entrypoint`, `python3`, session.image_id || get_image_name(), `-c`, MIRROR_SCRIPT, `/archive`, ...pairs,
            ], {}, ARCHIVE_TIMEOUT_MS )

        }

        mkdirSync( join( root, `sessions` ), { recursive: true, mode: 0o700 } )
        write_atomic_json( join( root, `sessions`, `${ session.babysit_id }.json` ), archive_index_entry( session, mounts ) )
        ship( root ).catch( error => log.debug( `Transcript ship failed: ${ error.message }` ) )
        return true

    } catch ( error ) {
        log.warn( `Could not archive transcripts for ${ session.babysit_id }: ${ error.message }` )
        return false
    }

}

/**
 * Archive now and every ARCHIVE_INTERVAL_MS until stopped. Runs are never
 * concurrent; stop() awaits the one in flight.
 * @param {Object|Function} session - Stored session, or a getter for the latest record
 * @param {Object} [options] - Archive and interval seams
 * @returns {{ run: Function, stop: Function }}
 */
export const start_transcript_archiver = ( session, {
    archive = archive_session_transcripts,
    interval_ms = ARCHIVE_INTERVAL_MS,
} = {} ) => {

    const current = () => typeof session === `function` ? session() : session
    let running = Promise.resolve()
    const run_once = () => {
        running = running.then( () => archive( current() ) ).catch( () => {} )
        return running
    }

    const timer = setInterval( run_once, interval_ms )
    timer.unref?.()

    return {
        run: run_once,
        stop: async () => {
            clearInterval( timer )
            await running
        },
    }

}
