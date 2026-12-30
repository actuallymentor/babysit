import { join } from 'path'

import { get_agent } from '../agents/index.js'
import { docker_command_prefix, get_agent_state_mounts } from '../docker/run.js'
import { run } from '../utils/exec.js'
import { log } from '../utils/log.js'
import { STATE_READERS } from '../sessions/state_readers.js'
import { archive_index_entry } from '../sessions/transcript_archive.js'
import { session_workspace } from '../sessions/store.js'
import { BABYSIT_PROMPT_MARKERS, THREAD_MESSAGE_PREFIX } from '../system_prompt/index.js'
import { append_journal, read_cursor, update_thread_meta, write_cursor } from './journal.js'
import { iso_time, stamp_plan } from './plan.js'

/**
 * Journal ingester: native transcript → thread journal, incrementally.
 *
 *   python (READ_INCREMENT) reads new records from a cursor position and
 *   prints { source, position, records }; JS (reduce_records) turns them
 *   into journal entries, tool rows, the agent's plan and token usage.
 *
 * File access is a seam: `container_python( id )` runs the reader inside a
 * live session container against its state mounts, `host_python()` runs it
 * on the host against the transcript archive (closed threads, backfill).
 * Replays are harmless: every entry carries a source_id and the journal
 * drops ids it already holds.
 *
 * Final replies: the newest assistant text after a person's message stays
 * `pending` in the cursor until something proves the turn ended: the next
 * user message, an explicit end marker (Claude end_turn, Codex
 * task_complete, OpenCode finish=stop) or a `flush` wakeup (turn completed,
 * close). Intermediate "Let me check…" texts never become replies.
 */

const READ_TIMEOUT_MS = 30_000
const MAX_OUTPUT_BYTES = 16 * 1_024 * 1_024
const MAX_TOOLS = 50
const MAX_DIGEST = 24_000
const SAFE_IDENT = /^[a-zA-Z0-9_-]{1,256}$/

// Babysit types its launch prompt as the first user message; it is not the person's
// (Docker and host prompts open with different markers)
const PROMPT_MARKERS = JSON.stringify( BABYSIT_PROMPT_MARKERS )
// A thread message may quote a marker; its host prefix keeps it
const THREAD_PREFIX = JSON.stringify( THREAD_MESSAGE_PREFIX )

/**
 * Reads one agent's native state from a cursor position. Arguments: agent,
 * native id ('' = newest root conversation, OpenCode only), the position
 * JSON for that source (or ''), then the agent's state roots in adapter order.
 */
export const READ_INCREMENT = STATE_READERS + `
import os, sys
agent, ident, raw_position, *roots = (sys.argv[1:] + ['', '', ''])[:3] + sys.argv[4:]
position = json.loads(raw_position) if raw_position else {}
state = pathlib.Path(roots[0]) if roots else pathlib.Path('/nonexistent')
MAX_BYTES = 4194304
MAX_RECORDS = 2000
TEXT = 65536
SKIP = ('<command-', '<local-command', 'Caveat:', '[Request interrupted', '<environment_context', '<user_instructions', '<task-notification', '<system-reminder', '# AGENTS.md instructions', '<turn_aborted')
records = []
out = {'source': None, 'position': position, 'records': records}


def newest(candidates):
    found = [file for file in candidates if file.is_file() and not file.is_symlink()]
    return max(found, key=lambda file: file.stat().st_mtime) if found else None


def human(text):
    text = (text or '').strip()
    if not text or text.startswith(SKIP): return None
    # A message from another thread is never Babysit's prompt, whatever it quotes
    if not text.startswith(${ THREAD_PREFIX }) and any(marker in text[:400] for marker in ${ PROMPT_MARKERS }): return None
    return text[:TEXT]


def texts(content, *kinds):
    if isinstance(content, str): return [content]
    if not isinstance(content, list): return []
    return [block.get('text', '') for block in content if isinstance(block, dict) and block.get('type') in kinds]


def target(value):
    if not isinstance(value, dict): return str(value or '')[:160]
    for key in ('file_path', 'notebook_path', 'filePath', 'path', 'command', 'cmd', 'pattern', 'url', 'query', 'description', 'prompt'):
        found = value.get(key)
        if isinstance(found, list): found = ' '.join(str(part) for part in found)
        if found: return str(found).replace('\\n', ' ')[:160]
    return ''


def lines(file):
    # Whole new lines from the byte cursor; a shrunk file starts over
    offset = position.get('offset', 0)
    size = file.stat().st_size
    if size < offset or position.get('file') != file.name: offset = 0
    with file.open('rb') as stream:
        stream.seek(offset)
        data = stream.read(MAX_BYTES)
    end = data.rfind(b'\\n')
    if end < 0: return
    cursor = offset
    for raw in data[:end + 1].split(b'\\n')[:-1]:
        start = cursor
        cursor += len(raw) + 1
        if len(records) >= MAX_RECORDS:
            cursor = start
            break
        try:
            value = json.loads(raw.decode('utf-8', 'replace'))
        except ValueError:
            continue
        if isinstance(value, dict): yield start, value
        position['offset'] = cursor
    position['offset'] = cursor
    position['file'] = file.name


def claude():
    if not ident: return
    file = newest(state.glob('*/' + ident + '.jsonl'))
    if not file: return
    out['source'] = 'claude:' + ident
    position.setdefault('offset', 0)
    for offset, record in lines(file):
        if record.get('isSidechain') or record.get('isMeta'): continue
        at = record.get('timestamp')
        rid = record.get('uuid') or ('%s:%d' % (file.name, offset))
        message = record.get('message') or {}
        content = message.get('content')
        if record.get('type') == 'user':
            if isinstance(content, list) and any(isinstance(b, dict) and b.get('type') == 'tool_result' for b in content): continue
            text = human('\\n'.join(texts(content, 'text')))
            if text: records.append({'type': 'user', 'id': rid, 'at': at, 'text': text})
            continue
        if record.get('type') != 'assistant' or not isinstance(content, list): continue
        usage = message.get('usage') or {}
        if usage and message.get('id') and message.get('id') != position.get('usage_id'):
            position['usage_id'] = message.get('id')
            records.append({'type': 'usage', 'input': usage.get('input_tokens', 0), 'output': usage.get('output_tokens', 0),
                            'cache_read': usage.get('cache_read_input_tokens', 0), 'cache_write': usage.get('cache_creation_input_tokens', 0)})
        text = '\\n'.join(texts(content, 'text')).strip()
        if text: records.append({'type': 'assistant', 'id': rid, 'at': at, 'text': text[:TEXT], 'final': message.get('stop_reason') == 'end_turn'})
        for block in content:
            if not isinstance(block, dict) or block.get('type') != 'tool_use': continue
            tool_input = block.get('input') or {}
            records.append({'type': 'tool', 'id': block.get('id') or rid, 'at': at, 'name': str(block.get('name') or '')[:80], 'target': target(tool_input)})
            if block.get('name') == 'TodoWrite' and isinstance(tool_input.get('todos'), list):
                records.append({'type': 'plan', 'at': at, 'items': [{'text': str(t.get('content') or t.get('activeForm') or '')[:300], 'status': t.get('status')} for t in tool_input['todos'] if isinstance(t, dict)]})


def codex():
    if not ident: return
    file = newest(codex_rollouts(state, ident))
    if not file: return
    out['source'] = 'codex:' + ident
    position.setdefault('offset', 0)
    for offset, record in lines(file):
        at = record.get('timestamp')
        rid = '%s:%d' % (ident, offset)
        payload = record.get('payload') or {}
        kind = payload.get('type')
        if record.get('type') == 'event_msg':
            item = payload.get('item') or {}
            if kind == 'user_message':
                text = human(payload.get('message'))
                if text: records.append({'type': 'user', 'id': rid, 'at': at, 'text': text})
            elif kind == 'item_completed' and item.get('type') == 'UserMessage':
                text = human('\\n'.join(texts(item.get('content'), 'text', 'input_text')))
                if text: records.append({'type': 'user', 'id': rid, 'at': at, 'text': text})
            elif kind == 'agent_message':
                text = str(payload.get('message') or '').strip()
                if text: records.append({'type': 'assistant', 'id': rid, 'at': at, 'text': text[:TEXT], 'final': False})
            elif kind == 'task_complete':
                records.append({'type': 'final', 'id': rid, 'at': at, 'text': str(payload.get('last_agent_message') or '')[:TEXT]})
            elif kind == 'token_count':
                total = ((payload.get('info') or {}).get('total_token_usage')) or {}
                if total:
                    cached = total.get('cached_input_tokens', 0)
                    records.append({'type': 'usage', 'cumulative': True, 'input': max(0, total.get('input_tokens', 0) - cached),
                                    'output': total.get('output_tokens', 0), 'cache_read': cached, 'cache_write': 0})
        elif record.get('type') == 'response_item':
            if kind == 'function_call':
                try: arguments = json.loads(payload.get('arguments') or '{}')
                except ValueError: arguments = {}
                records.append({'type': 'tool', 'id': payload.get('call_id') or rid, 'at': at, 'name': str(payload.get('name') or '')[:80], 'target': target(arguments)})
                if payload.get('name') == 'update_plan' and isinstance(arguments, dict) and isinstance(arguments.get('plan'), list):
                    records.append({'type': 'plan', 'at': at, 'items': [{'text': str(s.get('step') or '')[:300], 'status': s.get('status')} for s in arguments['plan'] if isinstance(s, dict)]})
            elif kind == 'local_shell_call':
                records.append({'type': 'tool', 'id': payload.get('call_id') or rid, 'at': at, 'name': 'shell', 'target': target((payload.get('action') or {}))})
            elif kind == 'custom_tool_call':
                found = re.search(r'\\*\\*\\* (?:Add|Update|Delete) File: ([^\\n]+)', str(payload.get('input') or ''))
                records.append({'type': 'tool', 'id': payload.get('call_id') or rid, 'at': at, 'name': str(payload.get('name') or '')[:80], 'target': found.group(1).strip()[:160] if found else ''})


def opencode():
    database = newest(state.glob('**/*.db'))
    if not database: return
    with isolated_sqlite(database) as db:
        session = ident or (db.execute('SELECT id FROM session WHERE parent_id IS NULL ORDER BY time_updated DESC LIMIT 1').fetchone() or [''])[0]
        if not session: return
        out['source'] = 'opencode:' + session
        after = (position.get('time', 0), position.get('id', ''))
        rows = db.execute('SELECT id, time_created, data FROM message WHERE session_id = ? ORDER BY time_created, id', (session,)).fetchall()
        for message_id, created, data in rows:
            if (created, message_id) <= after: continue
            message = json.loads(data)
            role = message.get('role')
            # An unfinished assistant message is read again next time
            if role == 'assistant' and not (message.get('time') or {}).get('completed'): break
            at = (message.get('time') or {}).get('created')
            parts = db.execute('SELECT id, data FROM part WHERE message_id = ? ORDER BY time_created, id', (message_id,)).fetchall()
            said = []
            for part_id, raw in parts:
                part = json.loads(raw)
                if part.get('synthetic'): continue
                if part.get('type') == 'text' and part.get('text'): said.append(part.get('text'))
                if part.get('type') == 'tool':
                    tool_input = (part.get('state') or {}).get('input') or {}
                    records.append({'type': 'tool', 'id': part_id, 'at': at, 'name': str(part.get('tool') or '')[:80], 'target': target(tool_input)})
                    if part.get('tool') == 'todowrite' and isinstance(tool_input.get('todos'), list):
                        records.append({'type': 'plan', 'at': at, 'items': [{'text': str(t.get('content') or '')[:300], 'status': t.get('status')} for t in tool_input['todos'] if isinstance(t, dict)]})
            text = '\\n'.join(said).strip()
            if role == 'user':
                text = human(text)
                if text: records.append({'type': 'user', 'id': message_id, 'at': at, 'text': text})
            elif role == 'assistant':
                tokens = message.get('tokens') or {}
                cache = tokens.get('cache') or {}
                records.append({'type': 'usage', 'input': tokens.get('input', 0), 'output': tokens.get('output', 0) + tokens.get('reasoning', 0),
                                'cache_read': cache.get('read', 0), 'cache_write': cache.get('write', 0)})
                if text: records.append({'type': 'assistant', 'id': message_id, 'at': at, 'text': text[:TEXT], 'final': message.get('finish') in ('stop', 'end_turn')})
            position['time'], position['id'] = created, message_id
            if len(records) >= MAX_RECORDS: break


def antigravity():
    # brain/<id>/.system_generated/logs/transcript_full.jsonl, one step per line:
    # USER_INPUT (typed text inside <USER_REQUEST>), PLANNER_RESPONSE (reply,
    # per-call tokens, tool_calls [{name, args}]), tool result steps
    if not ident: return
    file = state / 'brain' / ident / '.system_generated' / 'logs' / 'transcript_full.jsonl'
    if not file.is_file() or file.is_symlink(): return
    out['source'] = 'antigravity:' + ident
    position.setdefault('offset', 0)
    for offset, record in lines(file):
        at = record.get('created_at')
        rid = '%s:%s' % (ident, record.get('step_index', offset))
        content = record.get('content') if isinstance(record.get('content'), str) else ''
        if record.get('type') == 'USER_INPUT':
            found = re.search(r'<USER_REQUEST>\\n?(.*?)\\n?</USER_REQUEST>', content, re.S)
            text = human(found.group(1) if found else content)
            if text: records.append({'type': 'user', 'id': rid, 'at': at, 'text': text})
            continue
        if record.get('source') != 'MODEL' or record.get('type') != 'PLANNER_RESPONSE': continue
        records.append({'type': 'usage', 'input': record.get('input_tokens', 0) or 0, 'output': record.get('output_tokens', 0) or 0,
                        'cache_read': record.get('cache_read_tokens', 0) or 0, 'cache_write': 0})
        calls = record.get('tool_calls') if isinstance(record.get('tool_calls'), list) else []
        if content.strip(): records.append({'type': 'assistant', 'id': rid, 'at': at, 'text': content.strip()[:TEXT], 'final': not calls and record.get('status') == 'DONE'})
        for index, call in enumerate(calls):
            if not isinstance(call, dict): continue
            arguments = call.get('args') if isinstance(call.get('args'), dict) else {}
            records.append({'type': 'tool', 'id': '%s:%d' % (rid, index), 'at': at, 'name': str(call.get('name') or '')[:80],
                            'target': target({**arguments, 'path': arguments.get('Path') or arguments.get('path'), 'command': arguments.get('CommandLine') or arguments.get('command')})})


import re
try:
    {'claude': claude, 'codex': codex, 'opencode': opencode, 'antigravity': antigravity}.get(agent, lambda: None)()
except (OSError, sqlite3.Error, ValueError) as error:
    out['error'] = str(error)[:300]
print(json.dumps(out))
`

// ── File access seams ───────────────────────────────────────────────

/**
 * Run the reader inside a live session container.
 * @param {string} container_id - Running container
 * @param {Object} [options] - `{ run_command }` seam
 * @returns {Function} async ( script, args ) => stdout
 */
export const container_python = ( container_id, { run_command = run } = {} ) => {
    const [ command, ...prefix ] = docker_command_prefix()
    return ( script, args ) => run_command( command, [ ...prefix, `exec`, container_id, `python3`, `-c`, script, ...args ], {}, READ_TIMEOUT_MS )
}

/**
 * Run the reader on the host (transcript archive paths).
 * @param {Object} [options] - `{ run_command, python }` seams
 * @returns {Function} async ( script, args ) => stdout
 */
export const host_python = ( { run_command = run, python = `python3` } = {} ) =>
    ( script, args ) => run_command( python, [ `-I`, `-c`, script, ...args ], {}, READ_TIMEOUT_MS )

/**
 * State roots inside a live container, in adapter order.
 * @param {Object} session - Stored session
 * @returns {string[]}
 */
export const live_roots = session => {
    const agent = get_agent( session.agent )
    return agent ? get_agent_state_mounts( agent, session_workspace( session ), {}, session.owner, session.logins?.[ agent.name ] ).map( mount => mount.target ) : []
}

/**
 * State roots of a session's archived transcripts (`babysit config --transcripts`).
 * @param {Object} session - Stored session
 * @param {string} archive_root - Archive root (e.g. ~/.babysit/transcripts)
 * @returns {string[]}
 */
export const archive_roots = ( session, archive_root ) => {
    const agent = get_agent( session.agent )
    if( !agent ) return []
    const mounts = get_agent_state_mounts( agent, session_workspace( session ), {}, session.owner, session.logins?.[ agent.name ] )
    return archive_index_entry( session, mounts ).transcripts.map( path => join( archive_root, path ) )
}

// ── Reducer ─────────────────────────────────────────────────────────

const PLAN_STATUS = { pending: `pending`, in_progress: `active`, active: `active`, completed: `done`, done: `done` }

const zero_usage = () => ( { input: 0, output: 0, cache_read: 0, cache_write: 0 } )

/**
 * Turn reader records into journal entries. Pure.
 * @param {Object[]} records - Reader records
 * @param {Object} position - Cursor position (its `pending` and `usage` are read and replaced)
 * @param {Object} [options]
 * @param {boolean} [options.flush=false] - The turn is over: a pending text is the reply
 * @returns {{ entries: Object[], tools: Object[], plan: Object[]|null, plans: { at: string|number|null, plan: Object[] }[], position: Object, digest: string }}
 */
export const reduce_records = ( records, position = {}, { flush = false } = {} ) => {

    const entries = []
    const tools = []
    const digest = []
    // Every todo write in order, with its transcript time: ingest stamps only real changes
    const plans = []
    let pending = position.pending || null
    const usage = { ...zero_usage(), ...position.usage }

    const reply = ( { id, at, text } ) => {
        if( text?.trim() ) entries.push( { kind: `reply`, source_id: `reply:${ id }`, turn_id: `reply:${ id }`, at, text } )
        pending = null
    }

    for( const record of records ) {
        switch ( record.type ) {

        case `user`:
            if( pending ) reply( pending )
            entries.push( { kind: `user`, source_id: `user:${ record.id }`, at: record.at, text: record.text } )
            digest.push( `Person: ${ record.text }` )
            break

        case `assistant`:
            digest.push( `Agent: ${ record.text }` )
            if( record.final ) reply( record )
            else pending = { id: record.id, at: record.at, text: record.text }
            break

        case `final`:
            // Codex names its final message; an empty one keeps the last text
            if( record.text ) reply( record )
            else if( pending ) reply( pending )
            break

        case `tool`:
            tools.push( { id: record.id, at: record.at, name: record.name, target: record.target } )
            digest.push( `Tool: ${ record.name } ${ record.target }`.trim() )
            break

        case `plan`:
            plans.push( { at: record.at ?? null, plan: record.items.filter( item => item.text ).map( item => ( { text: item.text, status: PLAN_STATUS[ item.status ] || `pending` } ) ) } )
            break

        case `usage`:
            for( const key of Object.keys( zero_usage() ) ) {
                const value = Number( record[ key ] ) || 0
                usage[ key ] = record.cumulative ? value : usage[ key ] + value
            }
            break

        }
    }

    if( flush && pending ) reply( pending )

    return {
        entries,
        tools,
        plan: plans.at( -1 )?.plan || null,
        plans,
        position: { ...position, pending, usage },
        digest: digest.join( `\n` ).slice( -MAX_DIGEST ),
    }

}

/**
 * Token totals across every source of a thread's cursor.
 * @param {Object} cursor - `{ sources }`
 * @returns {{ tokens: number, input_tokens: number, output_tokens: number }}
 */
export const cursor_tokens = cursor => {
    const sum = Object.values( cursor?.sources || {} ).reduce( ( total, position ) => {
        const usage = position?.usage || {}
        total.input += ( usage.input || 0 ) + ( usage.cache_read || 0 ) + ( usage.cache_write || 0 )
        total.output += usage.output || 0
        return total
    }, { input: 0, output: 0 } )
    return { tokens: sum.input + sum.output, input_tokens: sum.input, output_tokens: sum.output }
}

// ── Ingest ──────────────────────────────────────────────────────────

/**
 * Read what is new from one source (a live container or one archived
 * launch) and journal it.
 * @param {Object} options
 * @param {string} options.thread_id - Thread
 * @param {string} options.agent - claude | codex | opencode | antigravity
 * @param {string} [options.ident] - Native conversation id (required for claude/codex)
 * @param {string[]} options.roots - State roots, adapter order
 * @param {Function} options.run_python - async ( script, args ) => stdout (container_python / host_python)
 * @param {boolean} [options.flush=false] - The turn is over (completion, close, backfill)
 * @param {Object} [options.store] - `{ root }` for the thread store (tests)
 * @param {number} [options.max_rounds=20] - Reads per call; each is capped at 4 MB / 2000 records
 * @returns {Promise<{ entries: Object[], tools: Object[], plan: Object[]|null, digest: string, tokens: Object }>} What was appended
 */
export const ingest_source = async ( { thread_id, agent, ident = ``, roots, run_python, flush = false, store = {}, max_rounds = 20 } ) => {

    const result = { entries: [], tools: [], plan: null, digest: ``, tokens: null }
    const safe_ident = SAFE_IDENT.test( ident || `` ) ? ident : ``
    if( agent !== `opencode` && !safe_ident ) return result

    for( let round = 0; round < max_rounds; round++ ) {

        const cursor = read_cursor( thread_id, store )
        const sources = Object.keys( cursor.sources || {} )
        // Without a native id (OpenCode picks its newest root session) the
        // last source this thread read is the best position to resume from
        const key = safe_ident ? `${ agent }:${ safe_ident }` : sources.filter( source => source.startsWith( `${ agent }:` ) ).at( -1 )
        const known = key ? cursor.sources[ key ] : null

        const output = await run_python( READ_INCREMENT, [ agent, safe_ident, known ? JSON.stringify( known ) : ``, ...roots ] )
        if( output.length > MAX_OUTPUT_BYTES ) throw new Error( `Transcript increment too large` )
        const read = JSON.parse( output )
        if( read.error ) {
            log.debug( `Ingest for ${ thread_id }: ${ read.error }` )
            // The reader hit a file or database error: callers can't trust "nothing new"
            result.error = read.error
        }
        if( !read.source ) break

        // A different session than the remembered one keeps only its own carry-over
        const prior = read.source === key ? known || {} : cursor.sources?.[ read.source ] || {}
        const reduced = reduce_records( read.records || [], { ...read.position, pending: prior.pending || null, usage: prior.usage }, { flush } )

        result.entries.push( ...append_journal( thread_id, reduced.entries, store ) )
        result.tools.push( ...reduced.tools )
        result.plan = reduced.plan || result.plan
        result.digest = `${ result.digest }\n${ reduced.digest }`.trim()
        // The plan lands before the cursor moves: a retry after a failed round never skips a change.
        // Each write folds in order with its transcript time, so a backfill or a repeat keeps the real change's stamp
        if( reduced.plans.length ) update_thread_meta( thread_id, meta => {
            for( const { plan, at } of reduced.plans ) Object.assign( meta, stamp_plan( meta, plan, iso_time( at ) ), { plan_source: `agent` } )
            return meta
        }, store )
        write_cursor( thread_id, read.source, reduced.position, store )

        // A full window means more is waiting
        if( ( read.records || [] ).length < 2_000 ) break

    }

    result.digest = result.digest.slice( -MAX_DIGEST )
    result.tokens = cursor_tokens( read_cursor( thread_id, store ) )

    // Tools live in meta (the plan already does, per round) so closed-thread documents keep them
    if( result.tools.length || result.tokens.tokens ) {
        update_thread_meta( thread_id, meta => {
            if( result.tools.length ) meta.tools = [ ...meta.tools || [], ...result.tools ].slice( -MAX_TOOLS )
            meta.stats = { ...meta.stats, ...result.tokens }
            return meta
        }, store )
    }

    return result

}

/**
 * Dispatcher entry (closed threads, backfill): ingest every launch of a
 * thread from the host transcript archive, oldest first. Idempotent:
 * cursors and source_id dedupe make a rerun append nothing.
 * @param {Object} options
 * @param {string} options.thread_id - Thread
 * @param {Object[]} options.sessions - Launch records, oldest first
 * @param {string} options.archive_root - Archive root (~/.babysit/transcripts)
 * @param {Function} [options.run_python=host_python()] - Reader seam
 * @param {Object} [options.store] - `{ root }` for the thread store (tests)
 * @returns {Promise<{ appended: number }>}
 */
export const ingest_thread = async ( { thread_id, sessions = [], archive_root, run_python = host_python(), store = {} } ) => {

    let appended = 0
    for( const session of sessions ) {
        const roots = archive_roots( session, archive_root )
        if( !roots.length ) continue
        try {
            const result = await ingest_source( { thread_id, agent: session.agent, ident: session.agent_session_id || ``, roots, run_python, flush: true, store } )
            appended += result.entries.length
        } catch ( error ) {
            log.debug( `Archive ingest of ${ session.babysit_id } failed: ${ error.message }` )
        }
    }
    return { appended }

}
