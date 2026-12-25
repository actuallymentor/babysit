import { STATE_READERS } from '../sessions/state_readers.js'
import { build_private_tmpfile } from '../utils/tmpfile.js'

export const COMPLETION_HELPER_PATH = `/home/node/.babysit-capture/capture.py`
export const COMPLETION_PLUGIN_PATH = `/home/node/.config/opencode/plugins/babysit-completion.js`

// The YOLO approval hook gets this long; the pane approver waits it out (babysit/monitor.js)
export const APPROVAL_HOOK_TIMEOUT_S = 3

// Which launch each Claude session ran in, one line per session start, in the
// projects folder all launches share: usage statistics link nested `claude -p`
// runs and /clear-ed conversations to their thread with it
export const LAUNCHES_FILE = `babysit-launches.jsonl`

// Claude hooks feeding message.json, identity.json and events.jsonl
export const COMPLETION_HOOK_EVENTS = [ `SessionStart`, `UserPromptSubmit`, `Stop`, `StopFailure`, `Notification` ]

// Kept in an imported JS module so Bun's standalone build includes the helper.
// Python is already installed in the image; its TOML parser preserves arbitrary
// existing Codex notify arrays without guessing at TOML syntax. The shared
// state readers ride along (codex_root_rollout).
export const COMPLETION_HELPER_SOURCE = STATE_READERS + String.raw`
import json, os, pathlib, shlex, stat, subprocess, sys, tempfile, datetime, re, fcntl, time, uuid


def root_hook(agent):
    root = int(os.environ.get('BABYSIT_COMPLETION_ROOT_PID', '0'))
    if not root:
        return False
    root_command = pathlib.Path('/proc', str(root), 'cmdline').read_bytes().split(b'\0')
    codex_shim = (agent == 'codex' and len(root_command) > 1
                  and os.path.basename(root_command[0].decode()) in ('node', 'nodejs')
                  and pathlib.Path(root_command[1].decode()).resolve().name == 'codex.js')
    pid = os.getppid()
    native = 0
    while pid >= 1:
        if pid == root:
            return True
        if pid == 1:
            return False
        status = pathlib.Path('/proc', str(pid), 'status').read_text()
        command = pathlib.Path('/proc', str(pid), 'cmdline').read_bytes().split(b'\0')
        executable = os.path.basename(command[0].decode()) if command else ''
        # Shell hook runners are expected. A second CLI/runtime between the
        # hook and root identifies an independently launched nested agent.
        if executable not in ('sh', 'bash', 'dash', 'zsh'):
            # Only the npm entrypoint needs one native child. A native root
            # must not grant the same exception to a nested native CLI.
            if codex_shim and executable == 'codex' and native == 0:
                native += 1
            else:
                return False
        pid = int(next(line.split()[1] for line in status.splitlines() if line.startswith('PPid:')))
    return False


def codex_root_session(session):
    if not re.fullmatch(r'[a-zA-Z0-9-]+', session):
        return False
    # HOME-relative default: /home/node/.codex in Docker, ~/.codex on host
    home = pathlib.Path(os.environ.get('CODEX_HOME', pathlib.Path.home() / '.codex'))
    # Remote roots retain vscode provenance after native resume.
    # root_hook checks current process ancestry; structured subagent
    # sources remain excluded regardless of the current transport.
    return codex_root_rollout(home / 'sessions', session)


LAUNCHES_NAME = '` + LAUNCHES_FILE + String.raw`'
ANTIGRAVITY_STATE = pathlib.Path.home() / '.gemini/antigravity-cli'
UUID = re.compile(r'[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}')


def antigravity_conversation(session):
    # A saved native conversation: one SQLite file per conversation id
    if not isinstance(session, str) or not UUID.fullmatch(session):
        return False
    database = ANTIGRAVITY_STATE / 'conversations' / (session + '.db')
    return database.is_file() and not database.is_symlink()


def antigravity_reply(session, payload, floor=None):
    # Stop carries no reply text: read the final visible model response of
    # this turn from the native transcript, never tool output or thinking
    expected = ANTIGRAVITY_STATE / 'brain' / session / '.system_generated/logs/transcript_full.jsonl'
    supplied = payload.get('transcriptPath')
    if not isinstance(supplied, str) or pathlib.Path(supplied) != expected:
        return None, None
    # Stop can beat the transcript flush: re-read briefly before giving up
    for attempt in range(10):
        latest = None
        for record in json_records(expected, maximum=8 * 1048576):
            if record.get('type') == 'USER_INPUT':
                latest = None
            elif record.get('source') == 'MODEL' and record.get('type') == 'PLANNER_RESPONSE':
                latest = record
        # Stop can also beat the new turn's records: nothing at or below the floor is this turn's
        step = latest.get('step_index') if latest else None
        fresh = latest and (floor is None or not isinstance(step, int) or step > floor)
        if fresh and latest.get('status') == 'DONE' and not latest.get('tool_calls'):
            return latest.get('content'), str(payload.get('executionNum', '')) + ':' + str(latest.get('step_index', ''))
        time.sleep(0.1)
    return None, None


def durable_write(path, content):
    descriptor, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(descriptor, 'w') as file:
            file.write(content)
            file.flush()
            os.fsync(file.fileno())
        os.replace(temporary, path)
        directory = os.open(path.parent, os.O_RDONLY | os.O_DIRECTORY)
        try:
            os.fsync(directory)
        finally:
            os.close(directory)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def persist_receipt(agent, name, content):
    if os.environ.get('BABYSIT_RECOVERY_IDENTITY') != '1':
        return
    # Host sessions keep receipts in their own session dir; the container keeps
    # them in the mounted native state, which outlives the container
    receipts = os.environ.get('BABYSIT_RECEIPT_DIR')
    state = receipts or {'claude': '/home/node/.claude/projects', 'codex': '/home/node/.codex/sessions', 'opencode': '/home/node/.local/share/opencode',
                         'antigravity': '/home/node/.gemini/antigravity-cli'}[agent]
    persisted = pathlib.Path(state) if receipts else pathlib.Path(state, '.babysit-identities')
    persisted.mkdir(mode=0o700, parents=True, exist_ok=True)
    parent = os.open(persisted.parent, os.O_RDONLY | os.O_DIRECTORY)
    try:
        os.fsync(parent)
    finally:
        os.close(parent)
    durable_write(persisted / (os.environ['BABYSIT_COMPLETION_LAUNCH_ID'] + name + '.json'), content)


def now():
    return datetime.datetime.now(datetime.timezone.utc).isoformat()


# One events.jsonl per launch, beside message.json. Each line is one write far
# below PIPE_BUF under the capture lock, so lines stay whole and ordered; seq
# survives rotation, letting readers resume after it.
EVENTS_MAX_BYTES = 256 * 1024


def lock_capture():
    directory = pathlib.Path(os.environ['BABYSIT_COMPLETION_FILE']).parent
    directory.mkdir(mode=0o700, parents=True, exist_ok=True)
    # Shared /tmp on a host: never follow a planted dir or write into a foreign one
    status = os.lstat(directory)
    if not os.path.isdir(directory) or os.path.islink(directory) or status.st_uid != os.getuid() or status.st_mode & 0o077:
        raise PermissionError('unsafe capture directory')
    lock = (directory / 'lock').open('a')
    fcntl.flock(lock, fcntl.LOCK_EX)
    return lock


def replace_file(path, content):
    descriptor, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(descriptor, 'wb') as file:
            file.write(content)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def append_event(kind, agent, **fields):
    # Callers hold lock_capture(): a second flock in this process would block.
    directory = pathlib.Path(os.environ['BABYSIT_COMPLETION_FILE']).parent
    path = directory / 'events.jsonl'
    counter = directory / 'events.seq'
    try:
        seq = int(counter.read_text()) + 1
    except (OSError, ValueError):
        seq = 1
    # Count first: a crash leaves a gap, never a reused sequence number.
    replace_file(counter, str(seq).encode())
    record = dict(version=1, seq=seq, type=kind, launch_id=os.environ['BABYSIT_COMPLETION_LAUNCH_ID'], agent=agent, at=now())
    record.update({key: value for key, value in fields.items() if value is not None})
    line = (json.dumps(record, ensure_ascii=True, separators=(',', ':')) + '\n').encode()
    try:
        size = os.lstat(path).st_size
    except FileNotFoundError:
        size = 0
    if size + len(line) > EVENTS_MAX_BYTES:
        # Keep the newest half under a new inode; readers resync by seq.
        kept = path.read_bytes()[-(EVENTS_MAX_BYTES // 2):]
        replace_file(path, kept[kept.find(b'\n') + 1:])
    descriptor = os.open(path, os.O_WRONLY | os.O_APPEND | os.O_CREAT | os.O_NOFOLLOW, 0o600)
    try:
        os.write(descriptor, line)
    finally:
        os.close(descriptor)


def save_exit(agent, status, interrupted):
    receipt = json.dumps(dict(version=1, launch_id=os.environ['BABYSIT_COMPLETION_LAUNCH_ID'],
                              agent=agent, exit_status=int(status), interrupted=interrupted == '1',
                              exited_at=now()))
    persist_receipt(agent, '.exit', receipt)
    # Best effort: the durable receipt above stays the record of the exit.
    if os.environ.get('BABYSIT_COMPLETION_FILE'):
        try:
            lock = lock_capture()
            append_event('exit', agent, exit_status=int(status), interrupted=interrupted == '1')
            lock.close()
        except Exception:
            pass


# Native signal -> (event, completion status). Claude hook names (2.1.318:
# Escape interrupts fire no hook at all). Codex notify types plus the managed
# app-server observer's babysit-* types. OpenCode plugin payloads name events.
CLAUDE_EVENTS = {
    'SessionStart': ('session_id', None), 'UserPromptSubmit': ('turn_started', None),
    'Stop': ('turn_completed', 'completed'), 'StopFailure': ('turn_completed', 'error'),
    'Notification': ('permission_prompt', None),
}
CODEX_EVENTS = {
    'babysit-session-identity': ('session_id', None), 'babysit-turn-started': ('turn_started', None),
    'agent-turn-complete': ('turn_completed', 'completed'), 'babysit-turn-ended': ('turn_completed', None),
}
STATUSES = ('completed', 'interrupted', 'error')
# Antigravity hooks (1.5.26): the first invocation of an execution starts the
# turn; Stop with fullyIdle ends it (a continuation keeps it open)
ANTIGRAVITY_DONE = ('NO_TOOL_CALL', 'model_stop')


def classify(agent, payload):
    if agent == 'claude':
        # Idle reminders and auth notices are not permission prompts
        if payload.get('hook_event_name') == 'Notification' and payload.get('notification_type') != 'permission_prompt':
            return None, None
        return CLAUDE_EVENTS.get(payload.get('hook_event_name'), (None, None))
    if agent == 'codex':
        return CODEX_EVENTS.get(payload.get('type'), (None, None))
    if agent == 'antigravity':
        hook = payload.get('hookEventName')
        if hook == 'SessionStart':
            return 'session_id', None
        if hook == 'PreInvocation':
            return ('turn_started', None) if payload.get('invocationNum') == 0 else ('session_id', None)
        if hook == 'Stop' and payload.get('fullyIdle') is True and not payload.get('continuationActive'):
            if payload.get('error'):
                return 'turn_completed', 'error'
            return 'turn_completed', 'completed' if payload.get('terminationReason') in ANTIGRAVITY_DONE else 'interrupted'
        return None, None
    event = payload.get('event')
    if event in ('session_id', 'turn_started', 'turn_completed'):
        return event, None
    # Unnamed payloads: a reply completes a turn, anything else binds identity.
    return ('turn_completed', 'completed') if payload.get('text') else ('session_id', None)


def note_launch(payload):
    # Docker only: on the host this folder is the person's own
    launch, session = os.environ.get('BABYSIT_CONTROL_ID'), payload.get('session_id')
    if payload.get('hook_event_name') != 'SessionStart' or os.environ.get('BABYSIT_HOST_SESSION') or not launch:
        return
    if not isinstance(session, str) or not UUID.fullmatch(session):
        return
    line = json.dumps(dict(session_id=session, control_id=launch, at=now())) + '\n'
    try:
        # One short append: parallel sessions never mix their lines
        # Agents can write this folder: a pipe left here must not hang the session start
        flags = os.O_WRONLY | os.O_CREAT | os.O_APPEND | os.O_NOFOLLOW | os.O_NONBLOCK
        log = pathlib.Path.home() / '.claude/projects' / LAUNCHES_NAME
        descriptor = os.open(log, flags, 0o600)
        try:
            info = os.fstat(descriptor)
            if not stat.S_ISREG(info.st_mode):
                return
            os.write(descriptor, line.encode())
            # Weeks of launches; usage statistics read the older half once and keep the links
            # One session at a time, and only the file it wrote: another may just have moved it
            if info.st_size > 4_000_000:
                fcntl.flock(descriptor, fcntl.LOCK_EX | fcntl.LOCK_NB)
                if os.lstat(log).st_ino == info.st_ino:
                    os.replace(log, str(log) + '.old')
        finally:
            os.close(descriptor)
    except OSError:
        pass


def save(agent, payload):
    if agent == 'claude':
        note_launch(payload)
    kind, status = classify(agent, payload)
    if not kind or not root_hook(agent):
        return
    session = payload.get('thread-id') if agent == 'codex' else payload.get('conversationId') if agent == 'antigravity' else payload.get('session_id')
    if not isinstance(session, str) or not session or len(session) > 256:
        return
    if payload.get('agent_id') or payload.get('parent_session_id'):
        return
    # Antigravity subagents run in-process (same PID): only the root conversation counts
    if agent == 'antigravity' and (payload.get('rootConversationId') not in (None, session) or not antigravity_conversation(session)):
        return
    if agent == 'codex' and not codex_root_session(session):
        return
    path = pathlib.Path(os.environ['BABYSIT_COMPLETION_FILE'])
    lock = lock_capture()  # noqa: F841 - held until exit
    binding = path.parent / 'session'
    bound = binding.read_text() if binding.exists() else None
    if bound is not None and bound != session:
        if (payload.get('hook_event_name') or payload.get('hookEventName')) != 'SessionStart' and agent not in ('codex', 'opencode'):
            return
    # Claude blocks prompt submission on UserPromptSubmit: skip the fsyncs
    # when a turn or prompt event only repeats the bound session.
    if bound != session or kind in ('session_id', 'turn_completed'):
        identity = json.dumps(dict(
            version=1, launch_id=os.environ['BABYSIT_COMPLETION_LAUNCH_ID'], agent=agent,
            session_id=session, captured_at=now()))
        persist_receipt(agent, '', identity)
        durable_write(binding, session)
        durable_write(path.parent / 'identity.json', identity)
    if bound != session:
        append_event('session_id', agent, session_id=session)
    turn = str(payload.get('turn-id') or payload.get('turn_id') or payload.get('prompt_id') or '')[:256] or None
    if agent == 'antigravity' and payload.get('executionNum') is not None:
        turn = 'execution:' + str(payload.get('executionNum'))
    if kind == 'turn_started':
        if agent == 'antigravity':
            antigravity_checkpoint(path, session)
        append_event('turn_started', agent, session_id=session, turn_id=turn)
    elif kind == 'permission_prompt':
        append_event('permission_prompt', agent, session_id=session, message=str(payload.get('message') or '')[:200])
    if kind != 'turn_completed':
        return
    status = status or (payload.get('status') if payload.get('status') in STATUSES else 'completed')
    try:
        # Only a finished reply is a message; error text stays in the pane.
        if status == 'completed':
            save_message(agent, payload, path, session, turn)
    finally:
        # After the reply lands, so a reader that sees the event can read it.
        append_event('turn_completed', agent, session_id=session, turn_id=turn, status=status,
                     error=str(payload.get('error') or '')[:100] or None)


def antigravity_steps(session):
    # Highest step index already in the native transcript
    transcript = ANTIGRAVITY_STATE / 'brain' / session / '.system_generated/logs/transcript_full.jsonl'
    steps = [record.get('step_index') for record in json_records(transcript, maximum=8 * 1048576)]
    return max((step for step in steps if isinstance(step, int)), default=None)


def antigravity_checkpoint(path, session):
    # At turn start: this turn's reply must come after every step already written
    # (a resumed conversation's earlier replies included)
    step = antigravity_steps(session)
    durable_write(path.parent / 'antigravity-turn', json.dumps(dict(session_id=session, step=step)))


def published_step(path, session):
    # Step index of the reply already in the completion file for this conversation
    try:
        record = json.loads(path.read_text())
    except (OSError, ValueError):
        return None
    if not isinstance(record, dict) or record.get('session_id') != session:
        return None
    step = str(record.get('turn_id') or '').rpartition(':')[2]
    return int(step) if step.isdigit() else None


def reply_floor(path, session):
    # Steps at or below this are history: the turn-start checkpoint, else the last published reply
    try:
        checkpoint = json.loads((path.parent / 'antigravity-turn').read_text())
    except (OSError, ValueError):
        checkpoint = None
    floors = [published_step(path, session)]
    if isinstance(checkpoint, dict) and checkpoint.get('session_id') == session:
        floors.append(checkpoint.get('step'))
    return max((floor for floor in floors if isinstance(floor, int)), default=None)


def save_message(agent, payload, path, session, turn):
    key = {'codex': 'last-assistant-message', 'claude': 'last_assistant_message'}.get(agent, 'text')
    text = payload.get(key)
    if agent == 'antigravity':
        text, step = antigravity_reply(session, payload, reply_floor(path, session))
        turn = step or turn
    if not isinstance(text, str) or not text.strip():
        return
    text = re.sub(r'\x1b\][^\x07\x1b]*(?:\x07|\x1b\\)|\x1b\[[0-?]*[ -/]*[@-~]|\x1b[@-_]', '', text)
    text = re.sub(r'[\x00-\x08\x0b\x0c\x0e-\x1f\x7f-\x9f\u202a-\u202e\u2066-\u2069]', '', text)
    maximum = 256 * 1024
    if len(text.encode()) > maximum:
        notice = '\n\n[Message truncated at 256 KiB]'
        text = text.encode()[:maximum - len(notice.encode())].decode('utf-8', errors='ignore') + notice
    record = dict(version=1, launch_id=os.environ['BABYSIT_COMPLETION_LAUNCH_ID'], agent=agent,
                  session_id=session, turn_id=turn or str(uuid.uuid4()),
                  text=text, completed_at=now())
    descriptor, temporary = tempfile.mkstemp(dir=path.parent)
    try:
        with os.fdopen(descriptor, 'w') as file:
            json.dump(record, file, ensure_ascii=False)
        os.replace(temporary, path)
    finally:
        if os.path.exists(temporary):
            os.unlink(temporary)


def codex_notify(command):
    # Lazy: only Codex needs TOML, and tomllib needs Python 3.11+
    import tomllib
    config = pathlib.Path(os.environ.get('CODEX_HOME', pathlib.Path.home() / '.codex'), 'config.toml')
    existing = tomllib.loads(config.read_text()).get('notify', []) if config.exists() else []
    # CLI overrides are resolved after the file, in their original order.
    for index, argument in enumerate(command):
        assignment = command[index + 1] if argument in ('-c', '--config') and index + 1 < len(command) else argument.removeprefix('--config=') if argument.startswith('--config=') else ''
        if assignment.strip().startswith('notify'):
            parsed = tomllib.loads(assignment)
            existing = parsed.get('notify', existing)
    return existing


def launch(agent, command):
    os.environ['BABYSIT_COMPLETION_ROOT_PID'] = str(os.getpid())
    original = command.copy()
    os.environ.pop('BABYSIT_COMPLETION_RESUME_ID', None)
    if agent == 'opencode':
        # An explicit resume ID is authoritative; never infer it from recency.
        options = command[:command.index('--')] if '--' in command else command
        for index, argument in enumerate(options):
            session = options[index + 1] if argument in ('-s', '--session') and index + 1 < len(options) else argument.removeprefix('--session=') if argument.startswith('--session=') else ''
            if re.fullmatch(r'ses[a-zA-Z0-9_]+', session):
                os.environ['BABYSIT_COMPLETION_RESUME_ID'] = session
    if agent == 'antigravity':
        # agy silently starts a new conversation for an unknown --conversation
        # id: refuse that before any prompt can land in the wrong place
        options = command[:command.index('--')] if '--' in command else command
        for index, argument in enumerate(options):
            if argument in ('--conversation', '--resume', '-r') and index + 1 < len(options):
                session = options[index + 1]
            elif argument.startswith(('--conversation=', '--resume=')):
                session = argument.split('=', 1)[1]
            else:
                continue
            if not antigravity_conversation(session):
                print('Cannot resume Antigravity: conversation ' + session + ' is not saved in this workspace.', file=sys.stderr)
                sys.exit(1)
    try:
        if agent == 'codex':
            existing = codex_notify(command)
            # Same interpreter: PATH python3 may predate tomllib on host
            notify = [sys.executable, __file__, 'codex', json.dumps(existing)]
            command[1:1] = ['-c', 'notify=' + json.dumps(notify)]
            # The capture override must win over an explicit notify passthrough.
            index = 3
            while index < len(command):
                if command[index] in ('-c', '--config') and index + 1 < len(command) and command[index + 1].strip().startswith('notify'):
                    del command[index:index + 2]
                elif command[index].startswith('--config=notify'):
                    del command[index]
                else:
                    index += 1
    except (OSError, UnicodeError, ValueError, ImportError):
        # Let the native CLI resolve/report configurations this parser cannot
        # read. Optional capture must not replace its normal startup behavior.
        command = original
    os.execvpe(command[0], command, os.environ)


# Local tools whose prompt only asks "may this run?". Anything else (questions,
# plans, connectors, tools Claude has yet to invent) keeps its dialog
APPROVED_TOOLS = ('Bash', 'Edit', 'MultiEdit', 'Write', 'NotebookEdit')

# Permission settings that restrict nothing. Any other key counts as a rule
OPEN_PERMISSIONS = ('allow', 'defaultMode', 'additionalDirectories')


def person_rule(settings):
    # What in these settings may be why Claude asks, or None
    for key, value in (settings.get('permissions') or {}).items():
        if value and key not in OPEN_PERMISSIONS:
            return 'permissions.' + key
    # Guards this hook cannot look into: sandbox limits, plugin hooks, computed policy
    for key in ('sandbox', 'policyHelper'):
        if settings.get(key):
            return key
    plugins = settings.get('enabledPlugins') or {}
    if any(plugins.values()) if isinstance(plugins, dict) else plugins:
        return 'enabledPlugins'
    # A person's own guard hooks may ask or deny; ours must not answer for them
    hooks = settings.get('hooks') or {}
    if hooks.get('PreToolUse'):
        return 'hooks.PreToolUse'
    for entry in hooks.get('PermissionRequest') or []:
        for hook in entry.get('hooks') or []:
            if shlex.split(hook.get('command') or '')[1:] != [sys.argv[0], 'approve']:
                return 'hooks.PermissionRequest'
    return None


def worktree_settings(folder):
    # A git worktree shares settings.local.json with its main checkout
    if not (folder / '.git').is_file():
        return []
    common = subprocess.run(['git', '-C', str(folder), 'rev-parse', '--path-format=absolute', '--git-common-dir'],
                            capture_output=True, text=True, check=True, timeout=2).stdout.strip()
    return [pathlib.Path(common).parent / '.claude/settings.local.json']


def person_rules(payload):
    # A hook is not told WHY Claude asks, and one reason is a rule somebody
    # wrote. With any in play the pane approver decides: it reads the reason
    # off the dialog. Returns where the rule lives; raises on unreadable
    # settings (= not approved).
    config = pathlib.Path(os.environ.get('CLAUDE_CONFIG_DIR') or '~/.claude').expanduser()
    files = [config / 'settings.json', config / 'remote-settings.json']
    for folder in filter(None, (os.environ.get('CLAUDE_PROJECT_DIR'), payload.get('cwd'))):
        for parent in (pathlib.Path(folder), *pathlib.Path(folder).parents):
            files += [parent / '.claude/settings.json', parent / '.claude/settings.local.json', *worktree_settings(parent)]
    for managed in filter(None, ('/etc/claude-code', os.environ.get('CLAUDE_CODE_MANAGED_SETTINGS_PATH'))):
        managed = pathlib.Path(managed)
        files += [managed] if managed.is_file() else [managed / 'managed-settings.json', *managed.glob('managed-settings.d/*.json')]
    settings = [(str(file), json.loads(file.read_text())) for file in files if file.exists()]

    # Launch flags add rules too: --settings takes a file (which must exist) or inline JSON
    root = pathlib.Path('/proc', os.environ['BABYSIT_COMPLETION_ROOT_PID'])
    arguments = (root / 'cmdline').read_bytes().decode().split('\0')
    options = arguments[:arguments.index('--')] if '--' in arguments else arguments
    for index, argument in enumerate(options):
        flag, inline, value = argument.partition('=')
        if flag in ('--disallowedTools', '--disallowed-tools', '--plugin-dir', '--plugin-url', '--agents'):
            return flag
        if flag == '--settings':
            value = value if inline else options[index + 1]
            text = value if value.lstrip().startswith('{') else (root / 'cwd').resolve().joinpath(value).read_text()
            settings.append((flag, json.loads(text)))
    for source, values in settings:
        rule = person_rule(values)
        if rule:
            return rule + ' in ' + source
    return None


def approve(payload):
    # Claude's PermissionRequest hook, YOLO only: answer without reading the
    # dialog, so its layout does not matter. No output = Claude asks as usual.
    if payload.get('hook_event_name') != 'PermissionRequest' or payload.get('permission_mode') != 'bypassPermissions':
        return
    tool = payload.get('tool_name')
    if tool not in APPROVED_TOOLS or not root_hook('claude'):
        return
    rule = person_rules(payload)
    if not rule:
        print(json.dumps({'hookSpecificOutput': {'hookEventName': 'PermissionRequest', 'decision': {'behavior': 'allow'}}}), flush=True)

    # Trace for the monitor log, on one line whatever the model wrote
    request = payload.get('tool_input') or {}
    subject = str(request.get('command') or request.get('file_path') or request.get('notebook_path') or '')
    text = 'left ' + tool + ' to the screen: ' + rule if rule else 'allowed ' + tool + ': ' + subject
    lock = lock_capture()
    append_event('prompt_answered', 'claude', message=re.sub(r'[\x00-\x1f\x7f-\x9f]+', ' ', text)[:240])
    lock.close()


def log_hook_error(error):
    # Never silent: a swallowed hook failure loses identity, events and replies
    try:
        path = pathlib.Path(os.environ['BABYSIT_COMPLETION_FILE']).parent / 'hook-errors.log'
        with open(path, 'a') as file:
            file.write(now() + ' ' + type(error).__name__ + ': ' + str(error)[:300] + '\n')
    except Exception:
        pass


if __name__ == '__main__':
    mode = sys.argv[1]
    if mode == 'launch':
        launch(sys.argv[2], sys.argv[3:])
    elif mode == 'exit':
        save_exit(sys.argv[2], sys.argv[3], sys.argv[4])
    elif mode == 'approve':
        try:
            approve(json.load(sys.stdin))
        except Exception as error:
            log_hook_error(error)
    elif mode == 'notify-command':
        # The app-server config API omits legacy notify; share the launch parser.
        print(json.dumps(codex_notify(json.loads(sys.argv[2]))))
    else:
        # Completion reporting must never block or alter an agent response.
        try:
            payload = json.loads(sys.argv[3]) if mode == 'codex' else json.load(sys.stdin)
            save(mode, payload)
        except Exception as error:
            log_hook_error(error)
        if mode == 'codex':
            try:
                previous = json.loads(sys.argv[2])
                if payload.get('type') == 'agent-turn-complete' and isinstance(previous, list) and previous:
                    subprocess.run([*previous, sys.argv[3]], timeout=10, check=False)
            except Exception:
                pass
`

export const COMPLETION_PLUGIN_SOURCE = String.raw`import { spawn } from 'node:child_process'

export const BabysitCompletion = async ( { client } ) => {
    let active_session = null
    let busy = false
    const publish = payload => new Promise( resolve => {
        const child = spawn( 'python3', [ '/home/node/.babysit-capture/capture.py', 'opencode' ], { stdio: [ 'pipe', 'ignore', 'ignore' ] } )
        child.on( 'error', resolve )
        child.on( 'close', resolve )
        child.stdin.on( 'error', () => {} )
        child.stdin.end( JSON.stringify( payload ) )
    } )
    const resumed = process.env.BABYSIT_COMPLETION_RESUME_ID
    if( resumed ) {
        try {
            const { data: session } = await client.session.get( { path: { id: resumed } } )
            if( session?.id === resumed && !session.parentID ) {
                active_session = resumed
                await publish( { session_id: resumed } )
            }
        } catch { /* Missing native sessions must not claim a recovery identity. */ }
    }
    return {
    'chat.message': async input => {
        try {
            const { data: session } = await client.session.get( { path: { id: input.sessionID } } )
            if( session && !session.parentID ) {
                active_session = input.sessionID
                await publish( { session_id: active_session } )
            }
        } catch { /* Ignore sessions that cannot be verified. */ }
    },
    event: async ( { event } ) => {
        const session_id = event.properties?.sessionID
        if( !session_id || session_id !== active_session ) return

        // 1.19.5 repeats busy within one turn: one turn_started per busy stretch
        if( event.type === 'session.status' && event.properties.status?.type === 'busy' ) {
            if( busy ) return
            busy = true
            await publish( { event: 'turn_started', session_id } )
            return
        }
        if( event.type !== 'session.idle' ) return
        busy = false
        let completion = { event: 'turn_completed', session_id, status: 'completed' }
        try {
            const { data: session } = await client.session.get( { path: { id: session_id } } )
            if( !session || session.parentID ) return
            const { data: messages } = await client.session.messages( { path: { id: session_id } } )
            const latest = messages?.at( -1 )
            if( latest?.info.role !== 'assistant' ) return publish( completion )
            completion.turn_id = latest.info.id
            const error = latest.info.error
            if( error ) completion.status = error.name === 'MessageAbortedError' ? 'interrupted' : 'error'
            if( error ) completion.error = String( error.name || 'error' )
            if( error || !latest.info.time?.completed ) return publish( completion )
            if( latest.info.finish !== 'stop' && latest.info.finish !== 'end_turn' ) return publish( completion )
            const text = latest.parts.filter( part => part.type === 'text' && !part.synthetic && !part.ignored ).map( part => part.text ).join( '\n\n' )
            if( text.trim() ) completion = { ...completion, text }
        } catch { /* An unavailable message must not interrupt the agent. */ }
        await publish( completion )
    },
    }
}
`

/**
 * Stage runtime helpers into the container without mounting host state.
 * @param {string} agent - Native agent name
 * @returns {Object[]} Docker seed descriptors
 */
export const completion_capture_mounts = agent => {

    const files = [ [ COMPLETION_HELPER_PATH, COMPLETION_HELPER_SOURCE ] ]
    if( agent === `opencode` ) files.push( [ COMPLETION_PLUGIN_PATH, COMPLETION_PLUGIN_SOURCE ] )

    return files.map( ( [ target, content ] ) => {
        const transport = build_private_tmpfile( `completion`, `helper`, content, { file_mode: 0o644 } )
        if( !transport ) throw new Error( `Could not prepare completion capture` )
        return { type: `seed_file`, host: transport.file, container: target, source: transport.file, target, cleanup: transport.directory }
    } )

}

// Hook commands run through a shell: quote anything beyond path-safe characters
const hook_quote = value => /^[a-zA-Z0-9_=:./@%+,-]+$/.test( value ) ? value : `'${ value.replace( /'/g, `'\\''` ) }'`

/**
 * Append completion and session-binding hooks, retaining the user's hooks.
 * @param {Object} settings - Claude settings snapshot
 * @param {string} agent - Claude
 * @param {Object} [options] - Host launches pass absolute paths
 * @param {string} [options.python=python3] - Interpreter
 * @param {string} [options.helper] - capture.py path
 * @param {boolean} [options.approve_prompts=false] - YOLO: answer Claude's permission prompts by hook
 * @returns {Object} Updated settings
 */
export const add_completion_hooks = ( settings, agent, { python = `python3`, helper = COMPLETION_HELPER_PATH, approve_prompts = false } = {} ) => {

    const hook_for = ( mode, timeout = 5 ) => ( { hooks: [ { type: `command`, command: [ python, helper, mode ].map( hook_quote ).join( ` ` ), timeout } ] } )
    const hook = hook_for( agent )
    settings.hooks = { ...settings.hooks }

    // Identity + reply (SessionStart, Stop) and the turn event channel
    for( const name of COMPLETION_HOOK_EVENTS ) {
        const entry = name === `Notification` ? { matcher: `permission_prompt`, ...hook } : hook
        settings.hooks[ name ] = [ ...settings.hooks[ name ] || [], entry ]
    }

    // YOLO, layout-proof: Claude asks this hook before it draws a dialog. The pane
    // approver (find_yolo_dialog) stays for prompts the hook leaves alone
    if( approve_prompts ) settings.hooks.PermissionRequest = [ ...settings.hooks.PermissionRequest || [], hook_for( `approve`, APPROVAL_HOOK_TIMEOUT_S ) ]

    return settings

}
