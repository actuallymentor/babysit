import { describe, expect, it, beforeEach, afterEach } from 'bun:test'
import { appendFileSync, mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'
import { execFileSync } from 'child_process'

import { host_python, ingest_source as ingest_thread, ingest_thread as ingest_archive, reduce_records } from '../src/threads/ingest.js'
import { read_journal, read_thread_meta } from '../src/threads/journal.js'
import { base_host } from '../src/system_prompt/index.js'
import { iso_time, stamp_plan } from '../src/threads/plan.js'

const run_python = host_python( { run_command: async ( command, args ) => execFileSync( command, args, { encoding: `utf8` } ) } )

let dir
let store
beforeEach( () => {
    dir = mkdtempSync( join( tmpdir(), `babysit-ingest-` ) )
    store = { root: join( dir, `threads` ) }
} )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

const jsonl = ( file, records ) => appendFileSync( file, records.map( record => `${ JSON.stringify( record ) }\n` ).join( `` ) )
const kinds = thread => read_journal( thread, store ).map( entry => [ entry.kind, entry.text ] )

describe( `journal ingester: Claude`, () => {

    const ident = `11111111-2222-3333-4444-555555555555`
    const at = `2026-11-30T10:00:00.000Z`
    const user = ( uuid, content ) => ( { type: `user`, uuid, timestamp: at, message: { role: `user`, content } } )
    const assistant = ( uuid, id, content, extra = {} ) => ( { type: `assistant`, uuid, timestamp: at, message: { id, role: `assistant`, content, usage: { input_tokens: 10, output_tokens: 5, cache_read_input_tokens: 100 }, ...extra } } )

    it( `captures terminal input, skips Docker and host launch prompts, finds final replies across several turns`, async () => {

        const projects = join( dir, `projects` )
        mkdirSync( join( projects, `-workspace` ), { recursive: true } )
        const file = join( projects, `-workspace`, `${ ident }.jsonl` )

        jsonl( file, [
            user( `u0`, `Running inside a Babysit container. Workspace: /workspace.` ),
            // Host launches open with their own marker
            user( `u0h`, base_host( `/home/me/project` ) ),
            user( `u1`, `fix the login bug` ),
            assistant( `a1`, `m1`, [ { type: `text`, text: `Let me look.` } ] ),
            assistant( `a2`, `m1`, [ { type: `tool_use`, id: `t1`, name: `Read`, input: { file_path: `/workspace/login.js` } } ] ),
            user( `r1`, [ { type: `tool_result`, tool_use_id: `t1`, content: `…` } ] ),
            assistant( `a3`, `m2`, [ { type: `text`, text: `Fixed the bug.` } ] ),
            // Typed in the terminal while nobody watched the web
            user( `u2`, `now add a test` ),
            assistant( `a4`, `m3`, [ { type: `tool_use`, id: `t2`, name: `TodoWrite`, input: { todos: [ { content: `write test`, status: `in_progress` }, { content: `run it`, status: `pending` } ] } } ] ),
            assistant( `a5`, `m4`, [ { type: `text`, text: `Test added.` } ] ),
        ] )

        // A periodic wakeup: the last text may still be mid-turn
        await ingest_thread( { thread_id: `t`, agent: `claude`, ident, roots: [ projects ], run_python, store } )
        expect( kinds( `t` ) ).toEqual( [
            [ `user`, `fix the login bug` ],
            [ `reply`, `Fixed the bug.` ],
            [ `user`, `now add a test` ],
        ] )

        // The completion wakeup flushes the pending reply
        const done = await ingest_thread( { thread_id: `t`, agent: `claude`, ident, roots: [ projects ], run_python, store, flush: true } )
        expect( kinds( `t` ).at( -1 ) ).toEqual( [ `reply`, `Test added.` ] )
        expect( done.tokens.output_tokens ).toBe( 20 )

        const meta = read_thread_meta( `t`, store )
        expect( meta.tools.map( tool => [ tool.name, tool.target ] ) ).toEqual( [ [ `Read`, `/workspace/login.js` ], [ `TodoWrite`, `` ] ] )
        expect( meta.plan ).toEqual( [ { text: `write test`, status: `active` }, { text: `run it`, status: `pending` } ] )
        // Stamped with the transcript time of the todo write, not when ingest ran
        expect( meta.plan_at ).toBe( new Date( at ).toISOString() )
        expect( meta.stats.input_tokens ).toBe( 440 )

        // Replay from scratch: nothing duplicates
        rmSync( join( store.root, `t`, `cursor.json` ) )
        await ingest_thread( { thread_id: `t`, agent: `claude`, ident, roots: [ projects ], run_python, store, flush: true } )
        expect( kinds( `t` ) ).toHaveLength( 4 )

    } )

    it( `keeps a thread message that quotes a launch marker; drops the marker elsewhere`, async () => {

        const projects = join( dir, `projects` )
        mkdirSync( join( projects, `-workspace` ), { recursive: true } )
        const file = join( projects, `-workspace`, `${ ident }.jsonl` )
        const quoted = `[From thread "Lead" (00000000) via babysit threads, not the user] it said: Running inside a Babysit container. Fix it.`
        jsonl( file, [
            user( `u0`, `pasted: Running inside a Babysit container. Workspace: /workspace.` ),
            user( `u1`, quoted ),
        ] )

        await ingest_thread( { thread_id: `q`, agent: `claude`, ident, roots: [ projects ], run_python, store, flush: true } )
        expect( kinds( `q` ) ).toEqual( [ [ `user`, quoted ] ] )

    } )

} )

describe( `journal ingester: Codex`, () => {

    it( `reads user messages, task_complete replies and cumulative usage`, async () => {

        const ident = `019a0000-1111-2222-3333-444444444444`
        const sessions = join( dir, `sessions`, `2026`, `11`, `30` )
        mkdirSync( sessions, { recursive: true } )
        const file = join( sessions, `rollout-2026-11-30T10-00-00-${ ident }.jsonl` )
        const event = payload => ( { timestamp: `2026-11-30T10:00:00Z`, type: `event_msg`, payload } )

        jsonl( file, [
            { timestamp: `2026-11-30T10:00:00Z`, type: `session_meta`, payload: { id: ident, source: `cli` } },
            event( { type: `user_message`, message: `<environment_context>…</environment_context>` } ),
            event( { type: `user_message`, message: `rename foo to bar` } ),
            event( { type: `agent_message`, message: `Renaming now.` } ),
            { timestamp: `2026-11-30T10:00:01Z`, type: `response_item`, payload: { type: `function_call`, name: `shell`, call_id: `c1`, arguments: JSON.stringify( { command: [ `rg`, `foo` ] } ) } },
            event( { type: `token_count`, info: { total_token_usage: { input_tokens: 1000, cached_input_tokens: 400, output_tokens: 50 } } } ),
            event( { type: `task_complete`, last_agent_message: `Renamed foo to bar in 3 files.` } ),
            event( { type: `user_message`, message: `thanks` } ),
            event( { type: `agent_message`, message: `You're welcome.` } ),
            event( { type: `token_count`, info: { total_token_usage: { input_tokens: 1200, cached_input_tokens: 500, output_tokens: 60 } } } ),
            event( { type: `task_complete`, last_agent_message: `You're welcome.` } ),
        ] )

        const result = await ingest_thread( { thread_id: `c`, agent: `codex`, ident, roots: [ join( dir, `sessions` ) ], run_python, store } )
        expect( kinds( `c` ) ).toEqual( [
            [ `user`, `rename foo to bar` ],
            [ `reply`, `Renamed foo to bar in 3 files.` ],
            [ `user`, `thanks` ],
            [ `reply`, `You're welcome.` ],
        ] )
        // Cumulative, not summed
        expect( result.tokens ).toEqual( { tokens: 1260, input_tokens: 1200, output_tokens: 60 } )
        expect( read_thread_meta( `c`, store ).tools[ 0 ] ).toMatchObject( { name: `shell`, target: `rg foo` } )

        // New lines only on the next wakeup
        jsonl( file, [ event( { type: `user_message`, message: `one more` } ) ] )
        const next = await ingest_thread( { thread_id: `c`, agent: `codex`, ident, roots: [ join( dir, `sessions` ) ], run_python, store } )
        expect( next.entries.map( entry => entry.text ) ).toEqual( [ `one more` ] )

    } )

} )

describe( `journal ingester: OpenCode`, () => {

    it( `reads completed messages from sqlite and waits for unfinished ones`, async () => {

        const data = join( dir, `opencode` )
        mkdirSync( data, { recursive: true } )
        const database = join( data, `opencode.db` )
        execFileSync( `python3`, [ `-c`, `
import json, sqlite3, sys
db = sqlite3.connect(sys.argv[1])
db.executescript('CREATE TABLE session (id TEXT, parent_id TEXT, time_updated INTEGER); CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT); CREATE TABLE part (id TEXT, message_id TEXT, session_id TEXT, time_created INTEGER, data TEXT);')
db.execute("INSERT INTO session VALUES ('ses_1', NULL, 3)")
rows = [('m1', 1, {'role': 'user'}, [('p1', {'type': 'text', 'text': 'list files'})]),
        ('m2', 2, {'role': 'assistant', 'time': {'completed': 3}, 'finish': 'stop', 'tokens': {'input': 7, 'output': 3, 'reasoning': 1, 'cache': {'read': 2, 'write': 0}}}, [('p2', {'type': 'tool', 'tool': 'bash', 'state': {'input': {'command': 'ls'}}}), ('p3', {'type': 'text', 'text': 'Two files.'})]),
        ('m3', 4, {'role': 'user'}, [('p4', {'type': 'text', 'text': 'and hidden ones?'})]),
        ('m4', 5, {'role': 'assistant', 'time': {}}, [('p5', {'type': 'text', 'text': 'Checking'})])]
for mid, t, msg, parts in rows:
    db.execute('INSERT INTO message VALUES (?, ?, ?, ?)', (mid, 'ses_1', t, json.dumps(msg)))
    for i, (pid, part) in enumerate(parts): db.execute('INSERT INTO part VALUES (?, ?, ?, ?, ?)', (pid, mid, 'ses_1', t * 10 + i, json.dumps(part)))
db.commit()
`, database ] )

        await ingest_thread( { thread_id: `o`, agent: `opencode`, roots: [ data ], run_python, store } )
        expect( kinds( `o` ) ).toEqual( [ [ `user`, `list files` ], [ `reply`, `Two files.` ], [ `user`, `and hidden ones?` ] ] )

        // Unfinished assistant message: re-read next time, not skipped
        execFileSync( `python3`, [ `-c`, `import sqlite3, sys, json; db = sqlite3.connect(sys.argv[1]); db.execute("UPDATE message SET data = ? WHERE id = 'm4'", (json.dumps({'role': 'assistant', 'time': {'completed': 6}, 'finish': 'stop'}),)); db.commit()`, database ] )
        await ingest_thread( { thread_id: `o`, agent: `opencode`, roots: [ data ], run_python, store } )
        expect( kinds( `o` ).at( -1 ) ).toEqual( [ `reply`, `Checking` ] )
        expect( kinds( `o` ) ).toHaveLength( 4 )

    } )

} )

describe( `reduce_records`, () => {

    it( `holds a pending reply across calls and flushes it on the next person message`, () => {
        const first = reduce_records( [ { type: `user`, id: `1`, text: `go` }, { type: `assistant`, id: `2`, text: `working` } ], {} )
        expect( first.entries.map( entry => entry.kind ) ).toEqual( [ `user` ] )
        const second = reduce_records( [ { type: `user`, id: `3`, text: `status?` } ], first.position )
        expect( second.entries.map( entry => [ entry.kind, entry.text ] ) ).toEqual( [ [ `reply`, `working` ], [ `user`, `status?` ] ] )
    } )

    it( `keeps every todo write in order with its time, so a repeat keeps the real change's stamp`, () => {
        const todo = ( at, status ) => ( { type: `plan`, at, items: [ { text: `a`, status: `completed` }, { text: `b`, status } ] } )
        const { plan, plans } = reduce_records( [ todo( `2026-12-01T10:00:00Z`, `in_progress` ), todo( `2026-12-01T11:00:00Z`, `completed` ), todo( `2026-12-01T12:00:00Z`, `completed` ) ] )
        expect( plan ).toEqual( [ { text: `a`, status: `done` }, { text: `b`, status: `done` } ] )
        // Folded like ingest does: the finishing write at 11:00 owns the stamp, the 12:00 repeat doesn't move it
        const meta = plans.reduce( ( current, { plan: next, at } ) => ( { ...current, ...stamp_plan( current, next, iso_time( at ) ) } ), {} )
        expect( meta.plan_at ).toBe( `2026-12-01T11:00:00.000Z` )
    } )

} )

describe( `ingest_thread (dispatcher, archive)`, () => {

    it( `backfills a closed thread from ~/.babysit/transcripts, idempotently`, async () => {
        const ident = `aaaaaaaa-2222-3333-4444-555555555555`
        const archive = join( dir, `transcripts` )
        const folder = join( archive, `volumes`, `babysit-claude-projects`, `-workspace` )
        mkdirSync( folder, { recursive: true } )
        jsonl( join( folder, `${ ident }.jsonl` ), [
            { type: `user`, uuid: `u1`, timestamp: `2026-11-30T10:00:00Z`, message: { role: `user`, content: `ship it` } },
            { type: `assistant`, uuid: `a1`, timestamp: `2026-11-30T10:01:00Z`, message: { id: `m1`, role: `assistant`, content: [ { type: `text`, text: `Shipped.` } ] } },
        ] )
        const sessions = [ { babysit_id: `b1`, agent: `claude`, agent_session_id: ident, pwd: `/w`, modifiers: [] } ]

        expect( await ingest_archive( { thread_id: `closed`, sessions, archive_root: archive, run_python, store } ) ).toEqual( { appended: 2 } )
        expect( await ingest_archive( { thread_id: `closed`, sessions, archive_root: archive, run_python, store } ) ).toEqual( { appended: 0 } )
        expect( kinds( `closed` ) ).toEqual( [ [ `user`, `ship it` ], [ `reply`, `Shipped.` ] ] )
    } )

} )
