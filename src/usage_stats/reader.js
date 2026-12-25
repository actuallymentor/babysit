import { LAUNCHES_FILE } from '../agents/completion_capture.js'
import { STATE_READERS } from '../sessions/state_readers.js'
import { CACHE_WRITE, CACHE_WRITE_LONG, FAST } from './prices.js'

/*
 * Usage index reader, run as one short python process by the dispatcher.
 *
 * It walks the transcript archive (files stay as each agent wrote them) and
 * keeps one row per model reply in a private SQLite file:
 *
 *   turns  ( id, source, at, model, output,      id = the agent's own reply id, at = seconds
 *            input, cached, stored, stored_long, fast )   what the reply cost to ask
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
 *   prices           see prices.js; applied on the way out, so new prices need no new index
 * stdout: { rows: [[ hour, thread_id|null, dir, model, output, dollars|null ]], complete, errors }
 */
export const USAGE_READER = `${ STATE_READERS }
import os, re, sys, time
from datetime import datetime

job = json.load(sys.stdin)
archive, index = pathlib.Path(job['archive']), job['index']
deadline = time.monotonic() + job['seconds']
errors = []

os.umask(0o077)
VERSION = 2
# Paths in the index are relative to the archive: another archive needs another index
ARCHIVE = str(archive.resolve())


def open_index():
    store = sqlite3.connect(index, timeout=10)
    if store.execute('PRAGMA user_version').fetchone()[0] == 1:
        # Counted before there were prices: read every file again, but keep the replies
        # whose files are gone since (those count as output only)
        columns = ''.join('ALTER TABLE turns ADD COLUMN %s INTEGER DEFAULT 0;' % name for name in ('input', 'cached', 'stored', 'stored_long', 'fast'))
        store.executescript('BEGIN; %s DELETE FROM files; PRAGMA user_version = 2; COMMIT;' % columns)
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
    CREATE TABLE IF NOT EXISTS turns (id TEXT PRIMARY KEY, source TEXT, at INTEGER, model TEXT, output INTEGER, input INTEGER, cached INTEGER, stored INTEGER, stored_long INTEGER, fast INTEGER) WITHOUT ROWID;
    CREATE INDEX IF NOT EXISTS turns_at ON turns (at);
    CREATE TABLE IF NOT EXISTS links (child TEXT PRIMARY KEY, parent TEXT);
''')


def second_exact(at):
    # ISO text or epoch milliseconds
    try:
        if isinstance(at, (int, float)): return at / 1000
        # Python before 3.11 only reads fractions of 3 or 6 digits
        text = re.sub(r'\\.(\\d+)', lambda found: '.' + found[1][:6].ljust(6, '0'), str(at))
        return datetime.fromisoformat(text.replace('Z', '+00:00')).timestamp()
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


def count(value):
    return value if isinstance(value, int) and value > 0 else 0


def add(ident, source, at, model, output, input=0, cached=0, stored=0, stored_long=0, fast=0):
    # input: fresh prompt tokens only; cached: read from the cache;
    # stored: written to it, of which stored_long for an hour
    ident = person + ':' + ident
    second = second_of(at)
    # A request that got no answer was still sent: it costs, and writes nothing
    tokens = [*map(count, (output, input, cached, stored, stored_long))]
    if second is None or not any(tokens): return
    db.execute('''INSERT INTO turns VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
        ON CONFLICT (id) DO UPDATE SET output = MAX(output, excluded.output), input = MAX(input, excluded.input), cached = MAX(cached, excluded.cached),
            stored = MAX(stored, excluded.stored), stored_long = MAX(stored_long, excluded.stored_long), fast = MAX(fast, excluded.fast),
            model = CASE model WHEN 'unknown' THEN excluded.model ELSE model END,
            source = CASE WHEN started(excluded.source) < started(source) THEN excluded.source ELSE source END''', (ident, source, second, str(model or 'unknown')[:80], *tokens, count(fast)))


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
                except (ValueError, RecursionError): pass
            yield offset, record if isinstance(record, dict) else None


# What a record of an unexpected shape raises
ODD = (ValueError, TypeError, AttributeError, LookupError, OverflowError, RecursionError)


def each(file, offset, wanted, take):
    # One odd record costs only itself, never the rest of its file
    odd = 0
    for offset, record in lines(file, offset, wanted):
        try:
            if record: take(record, offset)
        except ODD: odd += 1
    if odd: note(file, 'records skipped: %d' % odd)
    return offset


def note(file, text):
    if len(errors) < 5: errors.append('%s: %s' % (file.relative_to(archive), str(text)[:200]))


def spawned_by(source):
    if not isinstance(source, dict): return None
    if isinstance(source.get('parent_thread_id'), str): return source['parent_thread_id']
    return next(filter(None, map(spawned_by, source.values())), None)


def claude(file, base, source_of, offset, carry):
    # projects/<slug>/<session>.jsonl, subagents in projects/<slug>/<session>/subagents/
    parts = file.relative_to(base).parts
    session = parts[parts.index('subagents') - 1] if 'subagents' in parts else file.stem
    def take(record, _):
        message = record.get('message')
        if not isinstance(message, dict) or record.get('type') != 'assistant' or not message.get('id'): return
        if message.get('model') == '<synthetic>': return
        usage = message.get('usage') or {}
        stored, long = count(usage.get('cache_creation_input_tokens')), count((usage.get('cache_creation') or {}).get('ephemeral_1h_input_tokens'))
        add('claude:' + message['id'], source_of(session), record.get('timestamp'), message.get('model'), usage.get('output_tokens'),
            usage.get('input_tokens'), usage.get('cache_read_input_tokens'), stored, long, int(usage.get('speed') == 'fast'))
    return each(file, offset, (b'"usage"',), take), carry


TOKENS = ('output_tokens', 'input_tokens', 'cached_input_tokens', 'cache_write_input_tokens')


def codex(file, base, source_of, offset, carry):
    # Totals are cumulative: a reply is the step up from the previous total. A fork goes
    # on from its parent's total, so its first step is only what Codex says the reply took
    def take(record, _):
        payload = record.get('payload')
        if not isinstance(payload, dict): return
        # A fork's rollout repeats its parent's session_meta: the first one names this file
        if record.get('type') == 'session_meta' and 'session' not in carry:
            carry['session'] = str(payload.get('id'))
            parent = spawned_by(payload.get('source'))
            if parent: db.execute('INSERT OR IGNORE INTO links VALUES (?, ?)', (source_of(carry['session']), source_of(parent)))
            # Copies in a fork are stamped as it is made, give or take; no reply is that quick
            born = second_exact(record.get('timestamp'))
            carry['fork'] = bool(parent or payload.get('forked_from_id'))
            if born is not None: carry['born'] = born + (1 if carry['fork'] else 0)
        elif record.get('type') == 'turn_context' and payload.get('model'): carry['model'] = payload['model']
        elif payload.get('type') == 'token_count':
            info = payload.get('info') or {}
            total, last = info.get('total_token_usage') or {}, info.get('last_token_usage') or {}
            if not isinstance(total.get('output_tokens'), int): return
            total = [count(total.get(kind)) for kind in TOKENS]
            before, carry['total'] = carry.get('total'), total
            # Copied into a fork: stamped when the fork was made, or still as in its parent
            if (second_exact(record.get('timestamp')) or 0) <= carry.get('born', -1): return
            # The same totals again: nothing new was asked
            if total == before: return
            # A fork's first own step never trusts copied totals: they can stop short of the parent's
            told = isinstance(last.get('output_tokens'), int)
            first, carry['going'] = carry.get('fork') and told and not carry.get('going'), True
            if before is not None and not first and total[0] >= before[0]: step = [max(0, now - then) for now, then in zip(total, before)]
            elif told: step = [min(count(last.get(kind)), now) for kind, now in zip(TOKENS, total)]
            # A fork that does not say: its total is mostly the parent's
            else: step = [0] * 4 if carry.get('fork') else total
            # Codex counts cached and stored tokens as input too
            output, input, cached, stored = step
            # Unanswered requests share an output total: their input tells them apart
            ident = 'codex:%s:%s:%d' % (carry.get('session', file.stem), record.get('timestamp'), total[0])
            if not output: ident += ':%d' % total[1]
            add(ident, source_of(carry.get('session', file.stem)), record.get('timestamp'), carry.get('model'), output, input - cached - stored, cached, stored)
    return each(file, offset, (b'"session_meta"', b'"turn_context"', b'"token_count"'), take), carry


def antigravity(file, base, source_of, offset, carry):
    # brain/<conversation>/.system_generated/logs/transcript_full.jsonl
    session = file.parts[-4]
    def take(record, at):
        if record.get('source') != 'MODEL' or record.get('type') != 'PLANNER_RESPONSE': return
        add('antigravity:%s:%s' % (session, record.get('step_index', at)), source_of(session), record.get('created_at'), record.get('model') or 'gemini', record.get('output_tokens'),
            record.get('input_tokens'), record.get('cache_read_tokens'))
    return each(file, offset, (b'"PLANNER_RESPONSE"',), take), carry


def opencode(file, base, source_of, offset, carry):
    with isolated_sqlite(file) as store:
        parents = dict(store.execute('SELECT id, parent_id FROM session').fetchall())
        for child, parent in parents.items():
            if parent: db.execute('INSERT OR IGNORE INTO links VALUES (?, ?)', (source_of(child), source_of(parent)))
        after, waiting = carry.get('time', 0), None
        for ident, session, created, data in store.execute('SELECT id, session_id, time_created, data FROM message WHERE time_created >= ? ORDER BY time_created', (after,)):
            try:
                message = json.loads(data)
                if message.get('role') != 'assistant': continue
                # An unfinished reply is read again later, for a day: a crashed one never finishes
                if not (message.get('time') or {}).get('completed'):
                    if waiting is None and created > (time.time() - 86400) * 1000: waiting = created
                    continue
                tokens = message.get('tokens') or {}
                cache = tokens.get('cache') or {}
                # A fork copies replies under new ids, their times stay
                add('opencode:%s:%s:%s' % (created, message['time']['completed'], message.get('modelID')), source_of(session), created, message.get('modelID'), (tokens.get('output') or 0) + (tokens.get('reasoning') or 0),
                    tokens.get('input'), cache.get('read'), cache.get('write'))
                carry['time'] = created
            except ODD: note(file, 'a reply skipped')
        if waiting is not None: carry['time'] = min(waiting, carry.get('time', waiting))
    return offset, carry


READERS = {
    'claude': (claude, '**/*.jsonl'),
    'codex': (codex, '**/rollout-*.jsonl'),
    'opencode': (opencode, '**/*.db'),
    'antigravity': (antigravity, 'brain/*/.system_generated/logs/transcript_full.jsonl'),
}

complete = True
saved = time.monotonic()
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
            # (a database reads on by time, and shrinks with every checkpoint)
            if now_size < size and file.suffix != '.db': offset, carry = 0, '{}'
            # One bad file undoes only itself; a killed pass loses seconds, not the batch
            db.execute('SAVEPOINT file')
            offset, carry = read(file, base, source_of, offset, json.loads(carry))
            db.execute('INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?)', (path, now_size, now_mtime, offset, json.dumps(carry)))
            db.execute('RELEASE file')
            if time.monotonic() - saved > 5:
                db.commit()
                saved = time.monotonic()
        except Exception as error:
            if db.in_transaction:
                try:
                    db.execute('ROLLBACK TO file')
                    db.execute('RELEASE file')
                except sqlite3.OperationalError: pass
            # Broken content is tried again when it changes; busy or unreadable, next pass
            if not isinstance(error, (OSError, sqlite3.OperationalError)): db.execute('INSERT OR REPLACE INTO files VALUES (?, ?, ?, ?, ?)', (path, now_size, now_mtime, offset, carry if isinstance(carry, str) else json.dumps(carry)))
            note(file, error)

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

# Agents add effort and dates to a name: gemini-4-neon-high, claude-haiku-4-5-20251001
DRESSED = re.compile(r'(-20\\d{6}|-20\\d\\d-\\d\\d-\\d\\d|-tiered|-minimal|-low|-medium|-high|-xhigh|-max|-preview|-customtools|\\[1m\\])+$')
def price_of(model):
    name = model.rsplit('/', 1)[-1].lower()
    # OpenRouter writes claude-opus-4.6
    if name.startswith('claude'): name = name.replace('.', '-')
    return job['prices'].get(name) or job['prices'].get(DRESSED.sub('', name))


def dollars(price, output, input, cached, stored, stored_long, fast):
    fresh, reread, written, *long = price
    for over, *more in long:
        if input + cached + stored > over: fresh, reread, written = more
    cost = (input + max(0, stored - stored_long) * ${ CACHE_WRITE } + stored_long * ${ CACHE_WRITE_LONG }) * fresh + cached * reread + output * written
    return cost / 1e6 * (${ FAST } if fast else 1)


totals, resolved, prices = {}, {}, {}
for source, at, model, *tokens in db.execute('SELECT source, at, model, output, input, cached, stored, stored_long, fast FROM turns WHERE at >= ?', (job['since'] * 3600,)):
    if source not in resolved:
        resolved[source] = (thread_of(source), json.loads(source)[0])
    key = (at // 3600, *resolved[source], model)
    if model not in prices: prices[model] = price_of(model)
    sums = totals.setdefault(key, [0, 0 if prices[model] else None])
    sums[0] += tokens[0]
    if prices[model]: sums[1] += dollars(prices[model], *tokens)
print(json.dumps({'rows': [[*key, *sums] for key, sums in totals.items()], 'complete': complete, 'errors': errors}))
`
