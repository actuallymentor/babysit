import { LAUNCHES_FILE } from '../agents/completion_capture.js'
import { STATE_READERS } from '../sessions/state_readers.js'

/*
 * Usage index reader, run as one short python process by the dispatcher.
 *
 * It walks the transcript archive (files stay as each agent wrote them) and
 * keeps one row per model reply in a private SQLite file:
 *
 *   turns  ( id, source, at, model, output )     id = the agent's own reply id, at = seconds
 *   files  ( path, size, mtime, offset, carry )  where the next read resumes
 *   links  ( child, parent )                     subagent → the session that spawned it
 *
 * Keying on the reply id is what keeps the counts right: Claude repeats a
 * reply over several records while its usage grows, and resumed or forked
 * conversations copy old replies into new files. The largest count wins and
 * the reply stays with the launch that started first. Copies are only looked
 * for within one person's work: nobody's file can change another's count.
 *
 * stdin, JSON:
 *   archive, index   paths
 *   since            first UTC hour (hours since 1970) to report
 *   seconds          time to spend; the next pass continues where this one stopped
 *   places           [[ agent, dir, babysit_id|null, person ]], dirs relative to the archive
 *   threads          { `<agent>:<native id>` | `launch:<control_id>` | `babysit:<babysit_id>`: thread_id }
 *   started          { same keys as threads: second } when that launch started
 * stdout: { rows: [[ hour, thread_id|null, dir, model, output ]], complete, errors }
 */
export const USAGE_READER = `${ STATE_READERS }
import os, sys, time
from datetime import datetime

job = json.load(sys.stdin)
archive, index = pathlib.Path(job['archive']), job['index']
deadline = time.monotonic() + job['seconds']
errors = []

os.umask(0o077)
VERSION = 1
# Paths in the index are relative to the archive: another archive needs another index
ARCHIVE = str(archive.resolve())


def open_index():
    store = sqlite3.connect(index, timeout=10)
    if store.execute('PRAGMA user_version').fetchone()[0] not in (0, VERSION): raise sqlite3.DatabaseError('older index')
    if store.execute('PRAGMA quick_check(1)').fetchone()[0] != 'ok': raise sqlite3.DatabaseError('damaged index')
    store.execute('CREATE TABLE IF NOT EXISTS origin (archive TEXT)')
    origin = store.execute('SELECT archive FROM origin').fetchone()
    if origin and origin[0] != ARCHIVE: raise sqlite3.DatabaseError('index of another archive')
    if not origin: store.execute('INSERT INTO origin VALUES (?)', (ARCHIVE,))
    return store


# The archive can always rebuild it, so an old or damaged index just goes
try: db = open_index()
# Busy or unreadable right now is no damage: this pass fails, the index stays
except sqlite3.OperationalError: raise
except sqlite3.DatabaseError:
    for suffix in ('', '-wal', '-shm'): pathlib.Path(index + suffix).unlink(missing_ok=True)
    db = open_index()


def started(source):
    # Unknown launches come last: a fork never takes replies from a known parent
    return job['started'].get(json.loads(source)[1], 1 << 40)


db.create_function('started', 1, started, deterministic=True)
db.execute('PRAGMA user_version = %d' % VERSION)
db.executescript('''
    PRAGMA journal_mode = WAL;
    PRAGMA synchronous = OFF;
    CREATE TABLE IF NOT EXISTS files (path TEXT PRIMARY KEY, size INTEGER, mtime INTEGER, offset INTEGER, carry TEXT);
    CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, source TEXT, at INTEGER, model TEXT, output INTEGER) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS turns_at ON turns (at);
    CREATE TABLE IF NOT EXISTS links (child TEXT PRIMARY KEY, parent TEXT);
''')


def second_exact(at):
    # ISO text or epoch milliseconds
    try: return at / 1000 if isinstance(at, (int, float)) else datetime.fromisoformat(str(at).replace('Z', '+00:00')).timestamp()
    except (ValueError, OverflowError, OSError): return None


def second_of(at):
    seconds = second_exact(at)
    return None if seconds is None else int(seconds)


def state_of(file):
    # Size and time that change with every write: fresh SQLite rows sit in a sidecar first
    stats = [file.stat()]
    if file.suffix == '.db':
        sidecars = [pathlib.Path(str(file) + suffix) for suffix in ('-wal', '-journal')]
        stats += [side.stat() for side in sidecars if side.is_file() and not side.is_symlink()]
    return sum(stat.st_size for stat in stats), max(stat.st_mtime_ns for stat in stats)


def add(ident, source, at, model, output):
    ident = person + ':' + ident
    second = second_of(at)
    if second is None or not isinstance(output, int) or output <= 0: return
    db.execute('''INSERT INTO turns VALUES (?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET output = MAX(output, excluded.output),
            source = CASE WHEN started(excluded.source) < started(source) THEN excluded.source ELSE source END''', (ident, source, second, str(model or 'unknown')[:80], output))


def lines(file, offset, wanted):
    # Complete lines only: a half-written last line is read next time.
    # wanted: byte strings, one of which a useful line contains (parsing is the slow part)
    with file.open('rb') as stream:
        stream.seek(offset)
        for raw in stream:
            if not raw.endswith(b'\\n'): break
            offset += len(raw)
            record = None
            if any(mark in raw for mark in wanted):
                try: record = json.loads(raw)
                except ValueError: pass
            yield offset, record if isinstance(record, dict) else None


def spawned_by(source):
    if not isinstance(source, dict): return None
    if isinstance(source.get('parent_thread_id'), str): return source['parent_thread_id']
    return next(filter(None, map(spawned_by, source.values())), None)


def claude(file, base, source_of, offset, carry):
    # projects/<slug>/<session>.jsonl, subagents in projects/<slug>/<session>/subagents/
    parts = file.relative_to(base).parts
    session = parts[parts.index('subagents') - 1] if 'subagents' in parts else file.stem
    for offset, record in lines(file, offset, (b'"usage"',)):
        message = (record or {}).get('message')
        if not isinstance(message, dict) or record.get('type') != 'assistant' or not message.get('id'): continue
        if message.get('model') == '<synthetic>': continue
        add('claude:' + message['id'], source_of(session), record.get('timestamp'), message.get('model'), (message.get('usage') or {}).get('output_tokens'))
    return offset, carry


def codex(file, base, source_of, offset, carry):
    # Totals are cumulative: a reply is the step up from the previous total. A fork goes
    # on from its parent's total, so its first step is only what Codex says the reply took
    for offset, record in lines(file, offset, (b'"session_meta"', b'"turn_context"', b'"token_count"')):
        payload = (record or {}).get('payload')
        if not isinstance(payload, dict): continue
        # A fork's rollout repeats its parent's session_meta: the first one names this file
        if record.get('type') == 'session_meta' and 'session' not in carry:
            carry['session'] = str(payload.get('id'))
            parent = spawned_by(payload.get('source'))
            if parent: db.execute('INSERT OR IGNORE INTO links VALUES (?, ?)', (source_of(carry['session']), source_of(parent)))
            # Copies in a fork are stamped as it is made, give or take; no reply is that quick
            born = second_exact(record.get('timestamp'))
            if born is not None: carry['born'] = born + (1 if parent or payload.get('forked_from_id') else 0)
        elif record.get('type') == 'turn_context' and payload.get('model'): carry['model'] = payload['model']
        elif payload.get('type') == 'token_count':
            info = payload.get('info') or {}
            total = (info.get('total_token_usage') or {}).get('output_tokens')
            if not isinstance(total, int): continue
            before, carry['total'] = carry.get('total'), total
            # Copied into a fork: stamped when the fork was made, or still as in its parent
            if (second_exact(record.get('timestamp')) or 0) <= carry.get('born', -1): continue
            last = (info.get('last_token_usage') or {}).get('output_tokens')
            if before is not None and total >= before: step = total - before
            else: step = min(last, total) if isinstance(last, int) else total
            add('codex:%s:%s:%d' % (carry.get('session', file.stem), record.get('timestamp'), total), source_of(carry.get('session', file.stem)), record.get('timestamp'), carry.get('model'), step)
    return offset, carry


def antigravity(file, base, source_of, offset, carry):
    # brain/<conversation>/.system_generated/logs/transcript_full.jsonl
    session = file.parts[-4]
    for offset, record in lines(file, offset, (b'"PLANNER_RESPONSE"',)):
        if not record or record.get('source') != 'MODEL': continue
        add('antigravity:%s:%s' % (session, record.get('step_index', offset)), source_of(session), record.get('created_at'), record.get('model') or 'gemini', record.get('output_tokens'))
    return offset, carry


def opencode(file, base, source_of, offset, carry):
    with isolated_sqlite(file) as store:
        parents = dict(store.execute('SELECT id, parent_id FROM session').fetchall())
        for child, parent in parents.items():
            if parent: db.execute('INSERT OR IGNORE INTO links VALUES (?, ?)', (source_of(child), source_of(parent)))
        after, waiting = carry.get('time', 0), None
        for ident, session, created, data in store.execute('SELECT id, session_id, time_created, data FROM message WHERE time_created >= ? ORDER BY time_created', (after,)):
            message = json.loads(data)
            if message.get('role') != 'assistant': continue
            # An unfinished reply is read again later, for a day: a crashed one never finishes
            if not (message.get('time') or {}).get('completed'):
                if waiting is None and created > (time.time() - 86400) * 1000: waiting = created
                continue
            tokens = message.get('tokens') or {}
            # A fork copies replies under new ids, their times stay
            add('opencode:%s:%s:%s' % (created, message['time']['completed'], message.get('modelID')), source_of(session), created, message.get('modelID'), (tokens.get('output') or 0) + (tokens.get('reasoning') or 0))
            carry['time'] = created
        if waiting is not None: carry['time'] = min(waiting, carry.get('time', waiting))
    return offset, carry


READERS = {
    'claude': (claude, '**/*.jsonl'),
    'codex': (codex, '**/rollout-*.jsonl'),
    'opencode': (opencode, '**/*.db'),
    'antigravity': (antigravity, 'brain/*/.system_generated/logs/transcript_full.jsonl'),
}

complete = True
pending = 0
LAUNCHES = '${ LAUNCHES_FILE }'
known = {row[0]: row[1:] for row in db.execute('SELECT path, size, mtime, offset, carry FROM files')}
for agent, place, owner, person in job['places']:
    if not complete: break
    base = archive / place
    if agent not in READERS or not base.is_dir() or base.is_symlink(): continue
    read, pattern = READERS[agent]
    # A session's own dir names its launch; a shared volume leaves it to the native id
    source_of = lambda ident, agent=agent, place=place, owner=owner: json.dumps([place, 'babysit:' + owner if owner else agent + ':' + ident])
    # The start hook notes which launch each Claude session ran in, nested ones included
    if agent == 'claude':
        for log in (base / (LAUNCHES + '.old'), base / LAUNCHES):
            try:
                if log.is_symlink() or not log.is_file(): continue
                stat, path = log.stat(), str(log.relative_to(archive))
                # The hook rotates at 4 MB; agents can write here too, so anything huge is not ours
                if known.get(path, ())[:2] == (stat.st_size, stat.st_mtime_ns) or stat.st_size > 16_000_000: continue
                # From the start: rotation swaps the file, and known links are ignored
                for _, record in lines(log, 0, (b'"control_id"',)):
                    if record and isinstance(record.get('session_id'), str) and isinstance(record.get('control_id'), str):
                        db.execute('INSERT OR IGNORE INTO links VALUES (?, ?)', (source_of(record['session_id']), json.dumps([place, 'launch:' + record['control_id']])))
                db.execute('INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?)', (path, stat.st_size, stat.st_mtime_ns, 0, '{}'))
            except OSError as error: errors.append('%s: %s' % (log.name, str(error)[:200]))
    for file in base.glob(pattern):
        path = str(file.relative_to(archive))
        try:
            if file.is_symlink() or not file.is_file() or file.name == LAUNCHES: continue
            now_size, now_mtime = state_of(file)
            size, mtime, offset, carry = known.get(path, (0, 0, 0, '{}'))
            if (size, mtime) == (now_size, now_mtime): continue
            # Only changed files cost time, so every pass gets further than the last
            if time.monotonic() > deadline:
                complete = False
                break
            # A shorter file was rewritten: start over, reply ids keep it from counting twice
            if now_size < size: offset, carry = 0, '{}'
            # One bad file undoes only itself; whole batches share a commit
            db.execute('SAVEPOINT file')
            offset, carry = read(file, base, source_of, offset, json.loads(carry))
            db.execute('INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?)', (path, now_size, now_mtime, offset, json.dumps(carry)))
            db.execute('RELEASE file')
            pending += 1
            if pending % 500 == 0: db.commit()
        except (OSError, ValueError, TypeError, AttributeError, sqlite3.Error) as error:
            if db.in_transaction:
                try:
                    db.execute('ROLLBACK TO file')
                    db.execute('RELEASE file')
                except sqlite3.OperationalError: pass
            # A file that cannot be read is tried again when it changes, not every pass
            if not isinstance(error, OSError): db.execute('INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?)', (path, now_size, now_mtime, offset, carry if isinstance(carry, str) else json.dumps(carry)))
            if len(errors) < 5: errors.append('%s: %s' % (path, str(error)[:200]))

# Older than anything reported
db.execute('DELETE FROM turns WHERE at < ?', (job['since'] * 3600,))
db.commit()

# Work counts for the thread a person started, however deep it was spawned
def parent_of(source):
    # One lookup each: links outlive the turns kept, so there are far more of them
    row = db.execute('SELECT parent FROM links WHERE child = ?', (source,)).fetchone()
    return row and row[0]


def thread_of(source):
    seen = set()
    while source not in seen:
        seen.add(source)
        thread = job['threads'].get(json.loads(source)[1])
        parent = None if thread else parent_of(source)
        if not parent: return thread
        source = parent

totals, resolved = {}, {}
for source, at, model, output in db.execute('SELECT source, at, model, output FROM turns WHERE at >= ?', (job['since'] * 3600,)):
    if source not in resolved:
        resolved[source] = (thread_of(source), json.loads(source)[0])
    key = (at // 3600, *resolved[source], model)
    totals[key] = totals.get(key, 0) + output
print(json.dumps({'rows': [[*key, output] for key, output in totals.items()], 'complete': complete, 'errors': errors}))
`
