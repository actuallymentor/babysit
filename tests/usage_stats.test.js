import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { Database } from 'bun:sqlite'
import { spawnSync } from 'child_process'
import { appendFileSync, mkdirSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { dirname, join } from 'path'

import { COMPLETION_HELPER_SOURCE, LAUNCHES_FILE } from '../src/agents/completion_capture.js'
import { collect_usage_stats, pack_usage } from '../src/usage_stats/collect.js'

let dir
let archive
beforeEach( () => {
    dir = mkdtempSync( join( tmpdir(), `babysit-usage-` ) )
    archive = join( dir, `archive` )
} )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

const NOW = Date.parse( `2026-12-23T12:00:00Z` )
const ANNA = `u_aaaaaaaaaaaa`
const PEOPLE = [ { id: `admin`, name: `Admin` }, { id: ANNA, name: `Anna` } ]
const CLAUDE = `volumes/babysit-claude-projects`
const uuid = n => `${ String( n ).repeat( 8 ) }-1111-4111-8111-111111111111`

const put = ( path, records ) => {
    const file = join( archive, path )
    mkdirSync( dirname( file ), { recursive: true } )
    appendFileSync( file, records.map( record => `${ JSON.stringify( record ) }\n` ).join( `` ) )
    return file
}
const reply = ( id, output, at = `2026-12-23T10:00:00Z`, model = `claude-opus-5-6` ) => ( { type: `assistant`, timestamp: at, message: { id, model, usage: { input_tokens: 5, output_tokens: output, cache_read_input_tokens: 9_999 } } } )
const launch = ( babysit_id, native, extra = {} ) => {
    mkdirSync( join( archive, `sessions` ), { recursive: true } )
    writeFileSync( join( archive, `sessions`, `${ babysit_id }.json` ), JSON.stringify( { babysit_id, agent: `claude`, agent_session_id: native, workspace: `/dev/app`, transcripts: [ CLAUDE ], ...extra } ) )
}
const collect = async ( { sessions = [] } = {} ) => ( await collect_usage_stats( { archive, index: join( dir, `state`, `index.db` ), sessions, people: PEOPLE, now: () => NOW } ) ).document
const named = ( { models, repos, people, rows } ) => rows.map( ( [ , m, r, p, tokens ] ) => [ models[ m ], repos[ r ] || null, people[ p ]?.name || null, tokens ] )

describe( `usage statistics`, () => {

    it( `counts a Claude reply once, at its largest size, across records, passes and forks`, async () => {

        launch( `b1`, uuid( 1 ) )
        const file = `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`
        put( file, [ reply( `m1`, 3 ), reply( `m1`, 40 ), { type: `user`, message: { usage: 1 } } ] )
        expect( named( await collect() ) ).toEqual( [ [ `claude-opus-5-6`, `app`, `Admin`, 40 ] ] )

        // The same reply grew after the first pass; a fork copied it to another file
        put( file, [ reply( `m1`, 60 ), reply( `m2`, 5 ) ] )
        put( `${ CLAUDE }/-workspace/${ uuid( 2 ) }.jsonl`, [ reply( `m1`, 60 ) ] )
        expect( named( await collect() ) ).toEqual( [ [ `claude-opus-5-6`, `app`, `Admin`, 65 ] ] )

    } )

    it( `keeps a copied reply with the conversation that started first, whichever file is read first`, async () => {

        // The fork is indexed alone first, then its parent shows up
        launch( `fork`, uuid( 1 ), { started_at: `2026-12-23T09:00:00Z`, workspace: `/dev/fork` } )
        put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`, [ reply( `m1`, 10 ), reply( `m2`, 1 ) ] )
        expect( named( await collect() ) ).toEqual( [ [ `claude-opus-5-6`, `fork`, `Admin`, 11 ] ] )

        launch( `parent`, uuid( 2 ), { started_at: `2026-12-23T08:00:00Z`, workspace: `/dev/parent` } )
        put( `${ CLAUDE }/-workspace/${ uuid( 2 ) }.jsonl`, [ reply( `m1`, 10 ) ] )
        expect( named( await collect() ).sort( ( a, b ) => a[3] - b[3] ) ).toEqual( [ [ `claude-opus-5-6`, `fork`, `Admin`, 1 ], [ `claude-opus-5-6`, `parent`, `Admin`, 10 ] ] )

    } )

    it( `rebuilds a damaged or older index`, async () => {

        launch( `b1`, uuid( 1 ) )
        put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`, [ reply( `m1`, 10 ) ] )
        await collect()
        writeFileSync( join( dir, `state`, `index.db` ), `not a database, `.repeat( 500 ) )
        expect( named( await collect() )[0][3] ).toBe( 10 )
        const db = new Database( join( dir, `state`, `index.db` ) )
        db.run( `PRAGMA user_version = 99` )
        db.close()
        expect( named( await collect() )[0][3] ).toBe( 10 )

    } )

    it( `waits for a half-written line and starts over on a rewritten file`, async () => {

        launch( `b1`, uuid( 1 ) )
        const file = put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`, [ reply( `m1`, 10 ) ] )
        const line = JSON.stringify( reply( `m2`, 7 ) )
        appendFileSync( file, line.slice( 0, 60 ) )
        expect( named( await collect() )[0][3] ).toBe( 10 )

        appendFileSync( file, `${ line.slice( 60 ) }\n` )
        expect( named( await collect() )[0][3] ).toBe( 17 )

        writeFileSync( file, `${ JSON.stringify( reply( `m3`, 1 ) ) }\n` )
        utimesSync( file, 1, 1 )
        expect( named( await collect() )[0][3] ).toBe( 18 )

    } )

    it( `gives subagents to their thread, linked nested runs too, and leaves the rest unlinked`, async () => {

        launch( `b1`, uuid( 1 ), { control_id: `c1` } )
        put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }/subagents/agent-a.jsonl`, [ reply( `m1`, 1 ) ] )
        put( `${ CLAUDE }/-workspace/${ uuid( 2 ) }.jsonl`, [ reply( `m2`, 10 ) ] )
        put( `${ CLAUDE }/-workspace/${ uuid( 3 ) }.jsonl`, [ reply( `m3`, 100 ) ] )
        put( `${ CLAUDE }/${ LAUNCHES_FILE }`, [ { session_id: uuid( 2 ), control_id: `c1` } ] )

        expect( named( await collect() ).sort( ( a, b ) => a[3] - b[3] ) ).toEqual( [
            [ `claude-opus-5-6`, `app`, `Admin`, 11 ],
            [ `claude-opus-5-6`, null, `Admin`, 100 ],
        ] )

    } )

    it( `counts for the owner of the thread, and an unclaimed run for the owner of its volume`, async () => {

        const theirs = `${ CLAUDE }-${ ANNA }`
        launch( `b1`, uuid( 1 ) )
        launch( `b2`, uuid( 2 ), { owner: ANNA, workspace: `/dev/other`, transcripts: [ theirs ] } )
        put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`, [ reply( `m1`, 1 ) ] )
        put( `${ theirs }/-workspace/${ uuid( 2 ) }.jsonl`, [ reply( `m2`, 20 ) ] )
        put( `${ theirs }/-workspace/${ uuid( 3 ) }.jsonl`, [ reply( `m3`, 300 ) ] )
        expect( named( await collect() ).sort( ( a, b ) => a[3] - b[3] ).map( row => row.slice( 1 ) ) ).toEqual( [ [ `app`, `Admin`, 1 ], [ `other`, `Anna`, 20 ], [ null, `Anna`, 300 ] ] )

    } )

    it( `reads Codex totals as steps, once per event, and follows spawned agents and models`, async () => {

        const codex = `volumes/codex-app/2026/12/23`
        const total = ( at, output ) => ( { type: `event_msg`, timestamp: at, payload: { type: `token_count`, info: { total_token_usage: { output_tokens: output } } } } )
        launch( `b1`, `root`, { agent: `codex`, transcripts: [ `volumes/codex-app` ] } )
        const parent = [ { type: `session_meta`, timestamp: `2026-12-23T09:59:00Z`, payload: { id: `root`, source: `cli` } }, { type: `turn_context`, payload: { model: `gpt-6.3-astra` } }, total( `2026-12-23T10:00:00Z`, 100 ), total( `2026-12-23T10:00:05Z`, 100 ) ]
        put( `${ codex }/rollout-a-root.jsonl`, [ ...parent, total( `2026-12-23T10:01:00Z`, 130 ) ] )
        // A fork repeats its parent's records before its own
        put( `${ codex }/rollout-b-kid.jsonl`, [ { type: `session_meta`, timestamp: `2026-12-23T10:01:30Z`, payload: { id: `kid`, source: { subagent: { thread_spawn: { parent_thread_id: `root` } } } } }, ...parent, total( `2026-12-23T10:02:00Z`, 107 ) ] )

        expect( named( await collect() ) ).toEqual( [ [ `gpt-6.3-astra`, `app`, `Admin`, 137 ] ] )
        put( `${ codex }/rollout-a-root.jsonl`, [ total( `2026-12-23T10:03:00Z`, 150 ) ] )
        expect( named( await collect() ) ).toEqual( [ [ `gpt-6.3-astra`, `app`, `Admin`, 157 ] ] )

    } )

    it( `counts only a Codex fork's own work: its total goes on from the parent's`, async () => {

        // As Codex 0.17x writes them: the fork repeats no counts, or restamps them to its first second
        const count = ( at, total, last ) => ( { type: `event_msg`, timestamp: at, payload: { type: `token_count`, info: { total_token_usage: { output_tokens: total }, last_token_usage: { output_tokens: last } } } } )
        const meta = ( id, at ) => ( { type: `session_meta`, timestamp: at, payload: { id, source: `exec` } } )
        launch( `b1`, `root`, { agent: `codex`, transcripts: [ `volumes/codex-app` ] } )
        put( `volumes/codex-app/rollout-a-root.jsonl`, [ meta( `root`, `2026-12-23T10:00:00Z` ), count( `2026-12-23T10:01:00Z`, 252, 252 ) ] )
        put( `volumes/codex-app/rollout-b-fork.jsonl`, [ meta( `fork`, `2026-12-23T10:05:00Z` ), count( `2026-12-23T10:06:00Z`, 257, 5 ) ] )
        put( `volumes/codex-app/rollout-c-copy.jsonl`, [ meta( `copy`, `2026-12-23T10:07:00Z` ), count( `2026-12-23T10:07:00Z`, 252, 252 ), count( `2026-12-23T10:08:00Z`, 262, 10 ) ] )
        // Copies restamped a moment after the fork was made
        const late = meta( `late`, `2026-12-23T10:09:00.100Z` )
        late.payload.forked_from_id = `root`
        put( `volumes/codex-app/rollout-d-late.jsonl`, [ late, count( `2026-12-23T10:09:00.103Z`, 100, 100 ), count( `2026-12-23T10:09:00.104Z`, 252, 152 ), count( `2026-12-23T10:09:02Z`, 252, 152 ), count( `2026-12-23T10:09:03Z`, 255, 3 ) ] )
        expect( named( await collect() )[0][3] ).toBe( 252 + 5 + 10 + 3 )

    } )

    it( `keeps a colleague's work theirs when their old entry has no owner, and never trusts a claim across volumes`, async () => {

        const theirs = `${ CLAUDE }-${ ANNA }`
        launch( `old`, uuid( 1 ), { workspace: `/dev/other`, transcripts: [ theirs ] } )
        put( `${ theirs }/-workspace/${ uuid( 1 ) }.jsonl`, [ reply( `m1`, 20 ) ] )
        // The same conversation id in the admin's volume is not hers
        put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`, [ reply( `m2`, 1 ) ] )
        launch( `mine`, uuid( 2 ) )
        expect( named( await collect() ).sort( ( a, b ) => a[3] - b[3] ).map( row => row.slice( 1 ) ) ).toEqual( [ [ null, `Admin`, 1 ], [ `other`, `Anna`, 20 ] ] )

    } )

    it( `counts a copy once per person, never across people`, async () => {

        const theirs = `${ CLAUDE }-${ ANNA }`
        launch( `b1`, uuid( 1 ) )
        launch( `b2`, uuid( 2 ), { owner: ANNA, transcripts: [ theirs ] } )
        put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`, [ reply( `m1`, 10 ) ] )
        put( `${ theirs }/-workspace/${ uuid( 2 ) }.jsonl`, [ reply( `m1`, 500 ) ] )
        expect( named( await collect() ).map( ( [ , , person, tokens ] ) => [ person, tokens ] ).sort() ).toEqual( [ [ `Admin`, 10 ], [ `Anna`, 500 ] ] )

    } )

    it( `sees OpenCode replies that are still in the write-ahead log`, async () => {

        const place = `sandbox/b1/opencode`
        launch( `b1`, `ses_1`, { agent: `opencode`, transcripts: [ place ] } )
        const file = join( archive, place, `opencode.db` )
        mkdirSync( dirname( file ), { recursive: true } )
        const db = new Database( file )
        db.run( `PRAGMA journal_mode = WAL` )
        db.run( `CREATE TABLE session (id TEXT, parent_id TEXT)` )
        db.run( `CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)` )
        db.run( `PRAGMA wal_checkpoint(TRUNCATE)` )
        const at = Date.parse( `2026-12-23T10:00:00Z` )
        const say = ( id, output, after ) => db.run( `INSERT INTO message VALUES (?, ?, ?, ?)`, [ id, `ses_1`, at + after, JSON.stringify( { role: `assistant`, modelID: `gpt-6.2-sol`, time: { completed: at + after + 1 }, tokens: { output } } ) ] )
        say( `a`, 4, 0 )
        expect( named( await collect() )[0][3] ).toBe( 4 )
        say( `b`, 5, 1_000 )
        expect( named( await collect() )[0][3] ).toBe( 9 )
        db.close()

    } )

    it( `skips an odd record, counts the rest of its file and says so`, async () => {

        launch( `b1`, uuid( 1 ) )
        const file = `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`
        const odd = reply( `m2`, 1 )
        odd.message.usage = [ 1 ]
        put( file, [ reply( `m1`, 10 ), odd, reply( `m3`, 2 ** 70 ), reply( `m4`, 5, `2026-12-23T10:00:00.123456789Z` ) ] )
        const { document, errors } = await collect_usage_stats( { archive, index: join( dir, `state`, `index.db` ), sessions: [], people: PEOPLE, now: () => NOW } )
        expect( named( document )[0][3] ).toBe( 15 )
        expect( errors ).toEqual( [ `${ file }: records skipped: 1` ] )
        put( file, [ reply( `m5`, 7 ) ] )
        expect( named( await collect() )[0][3] ).toBe( 22 )

    } )

    it( `prices every agent's tokens its own way, long prompts, effort names and unknown models included`, async () => {

        const at = `2026-12-23T10:00:00Z`
        const M = 1_000_000
        const use = ( id, model, usage ) => ( { type: `assistant`, timestamp: at, message: { id, model, usage } } )
        launch( `b1`, uuid( 1 ) )
        put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`, [
            // 4 + 0.2 + 5 (5 minutes) + 8 (1 hour) + 20; twice in fast mode
            use( `m1`, `claude-opus-5-6`, { input_tokens: M, cache_read_input_tokens: M, cache_creation_input_tokens: 2 * M, cache_creation: { ephemeral_1h_input_tokens: M }, output_tokens: M } ),
            use( `m1`, `claude-opus-5-6`, { input_tokens: M, cache_read_input_tokens: M, cache_creation_input_tokens: 2 * M, cache_creation: { ephemeral_1h_input_tokens: M }, output_tokens: M } ),
            use( `m2`, `claude-opus-5-5`, { input_tokens: M, output_tokens: M, speed: `fast` } ),
            // Up to 100K short, above it everything at the long price
            use( `m3`, `claude-haiku-5-5`, { input_tokens: 100_000, output_tokens: 1_000 } ),
            use( `m4`, `anthropic/Claude-Haiku-4.5-20251001`, { cache_read_input_tokens: M, output_tokens: 1_000 } ),
            use( `m7`, `gemini-3.1-pro-high`, { input_tokens: 100_000, output_tokens: 1_000 } ),
            use( `m5`, `claude-mystery-9`, { input_tokens: M, output_tokens: 7 } ),
        ] )
        put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`, [ use( `m6`, `claude-haiku-5-5`, { input_tokens: 1_000, cache_read_input_tokens: 200_000, output_tokens: 1_000 } ) ] )

        // Codex: input holds the cached part, totals add up
        launch( `b2`, `root`, { agent: `codex`, transcripts: [ `volumes/codex-app` ] } )
        const total = ( second, input, cached, output ) => ( { type: `event_msg`, timestamp: `2026-12-23T10:00:0${ second }Z`, payload: { type: `token_count`, info: { total_token_usage: { input_tokens: input, cached_input_tokens: cached, output_tokens: output } } } } )
        put( `volumes/codex-app/rollout-a-root.jsonl`, [ { type: `session_meta`, timestamp: `2026-12-23T09:59:00Z`, payload: { id: `root` } }, { type: `turn_context`, payload: { model: `gpt-6.2-sol` } }, total( 1, 200_000, 100_000, 1_000 ), total( 2, 500_000, 390_000, 3_000 ) ] )

        // Antigravity: input is only the fresh part
        launch( `b3`, `conv`, { agent: `antigravity`, transcripts: [ `volumes/agy-app` ] } )
        put( `volumes/agy-app/brain/conv/.system_generated/logs/transcript_full.jsonl`, [ { type: `PLANNER_RESPONSE`, source: `MODEL`, step_index: 1, created_at: at, model: `gemini-4-hydrogen-tiered-xhigh`, input_tokens: 10_000, cache_read_tokens: 100_000, output_tokens: 1_000 } ] )

        // OpenCode: input, reads and writes apart, thinking beside the output; a fork's copy is free
        const place = `sandbox/b4/opencode`
        launch( `b4`, `ses_1`, { agent: `opencode`, transcripts: [ place ] } )
        mkdirSync( join( archive, place ), { recursive: true } )
        const db = new Database( join( archive, place, `opencode.db` ) )
        db.run( `CREATE TABLE session (id TEXT, parent_id TEXT)` )
        db.run( `CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)` )
        const data = JSON.stringify( { role: `assistant`, modelID: `gpt-6.1-terra`, time: { completed: 5 }, tokens: { input: 10_000, output: 1_000, reasoning: 1_000, cache: { read: 100_000, write: 10_000 } } } )
        for( const id of [ `a`, `a-copy` ] ) db.run( `INSERT INTO message VALUES (?, ?, ?, ?)`, [ id, `ses_1`, Date.parse( at ), data ] )
        db.close()

        const { models, rows, prices_at } = await collect()
        const cost = Object.fromEntries( rows.map( ( [ , model, , , , dollars ] ) => [ models[ model ], dollars ] ) )
        expect( prices_at ).toMatch( /^\d{4}-\d\d-\d\d$/ )
        expect( cost ).toEqual( {
            'claude-opus-5-6': 37.2,
            'claude-opus-5-5': 48,
            'claude-haiku-5-5': 0.0105 + 0.013,
            'anthropic/Claude-Haiku-4.5-20251001': 0.105,
            'gemini-3.1-pro-high': 0.212,
            'claude-mystery-9': null,
            // 100K fresh, 100K cached, 1K out; then a 300K prompt: 10K fresh, 290K cached, 2K out at the long price
            'gpt-6.2-sol': 0.22 + 0.128,
            'gemini-4-hydrogen-tiered-xhigh': 0.03,
            // 0.01 + 0.005 + 0.0125 + 0.01
            'gpt-6.1-terra': 0.0375,
        } )

    } )

    it( `prices an index from before prices, keeping replies whose transcript is gone`, async () => {

        launch( `b1`, uuid( 1 ) )
        const file = put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`, [ reply( `m1`, 1_000_000 ) ] )
        const gone = put( `${ CLAUDE }/-workspace/${ uuid( 2 ) }.jsonl`, [ reply( `m2`, 1_000_000 ) ] )
        await collect()
        // Back to the shape 2.66 left on disk
        const db = new Database( join( dir, `state`, `index.db` ) )
        for( const column of [ `input`, `cached`, `stored`, `stored_long`, `fast` ] ) db.run( `ALTER TABLE turns DROP COLUMN ${ column }` )
        db.run( `PRAGMA user_version = 1` )
        db.close()
        rmSync( gone )

        const { rows } = await collect()
        expect( file ).toBeTruthy()
        expect( rows.reduce( ( sum, row ) => sum + row[4], 0 ) ).toBe( 2_000_000 )
        // reply() reads 9,999 cached and 5 fresh tokens
        expect( rows.reduce( ( sum, row ) => sum + row[5], 0 ) ).toBeCloseTo( 40 + ( 9_999 * 0.2 + 5 * 4 ) / 1e6, 3 )

    } )

    it( `prices streamed records that fill in later, and unanswered Codex requests each at their own size`, async () => {

        const at = `2026-12-23T10:00:00Z`
        const M = 1_000_000
        const use = usage => ( { type: `assistant`, timestamp: at, message: { id: `m1`, model: `claude-opus-5-6`, usage } } )
        launch( `b1`, uuid( 1 ) )
        put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`, [ use( { cache_creation_input_tokens: M, output_tokens: 1 } ), use( { cache_creation_input_tokens: M, cache_creation: { ephemeral_1h_input_tokens: M }, output_tokens: M, speed: `fast` } ) ] )
        launch( `b2`, `root`, { agent: `codex`, transcripts: [ `volumes/codex-app` ] } )
        const total = ( second, input, output ) => ( { type: `event_msg`, timestamp: `2026-12-23T10:00:0${ second }Z`, payload: { type: `token_count`, info: { total_token_usage: { input_tokens: input, output_tokens: output } } } } )
        put( `volumes/codex-app/rollout-a-root.jsonl`, [ { type: `session_meta`, timestamp: `2026-12-23T09:59:00Z`, payload: { id: `root` } }, { type: `turn_context`, payload: { model: `gpt-6.2-sol` } }, total( 1, 1_000, 0 ), total( 2, 201_000, 100 ), total( 3, 401_000, 100 ), total( 4, 601_000, 200 ) ] )
        const { models, rows } = await collect()
        expect( Object.fromEntries( rows.map( ( [ , model, , , , dollars ] ) => [ models[ model ], dollars ] ) ) ).toEqual( { 'claude-opus-5-6': 56, 'gpt-6.2-sol': 1.204 } )

    } )

    it( `starts a new index for another archive`, async () => {

        launch( `b1`, uuid( 1 ) )
        put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`, [ reply( `m1`, 10 ) ] )
        await collect()
        archive = join( dir, `elsewhere` )
        launch( `b1`, uuid( 1 ) )
        put( `${ CLAUDE }/-workspace/${ uuid( 1 ) }.jsonl`, [ reply( `m2`, 3 ) ] )
        expect( named( await collect() )[0][3] ).toBe( 3 )

    } )

    it( `reads OpenCode and Antigravity, and re-reads an unfinished reply`, async () => {

        // Real time: unfinished replies are awaited for a day
        const at = Date.now() - 60_000
        launch( `b1`, `ses_1`, { agent: `opencode`, transcripts: [ `volumes/oc` ] } )
        launch( `b2`, `conv`, { agent: `antigravity`, transcripts: [ `volumes/agy` ], workspace: `/dev/other` } )
        mkdirSync( join( archive, `volumes/oc` ), { recursive: true } )
        const db = new Database( join( archive, `volumes/oc/opencode.db` ) )
        db.run( `CREATE TABLE session (id TEXT, parent_id TEXT)` )
        db.run( `CREATE TABLE message (id TEXT, session_id TEXT, time_created INTEGER, data TEXT)` )
        db.run( `INSERT INTO session VALUES ('ses_1', NULL), ('ses_2', 'ses_1')` )
        const message = ( id, session, output, completed, created = at ) => db.run( `INSERT INTO message VALUES (?, ?, ?, ?)`, [ id, session, created, JSON.stringify( { role: `assistant`, modelID: `free`, time: { completed }, tokens: { output, reasoning: 2 } } ) ] )
        message( `a`, `ses_2`, 8, 1 )
        // A fork's copy: new id, same times
        message( `a-copy`, `ses_1`, 8, 1 )
        message( `b`, `ses_1`, 1, undefined )
        // A reply that never finishes must not hold up the ones after it
        message( `c`, `ses_1`, 3, 2, at + 1 )
        put( `volumes/agy/brain/conv/.system_generated/logs/transcript_full.jsonl`, [ { source: `MODEL`, type: `PLANNER_RESPONSE`, step_index: 4, created_at: `2026-12-23T10:00:00Z`, output_tokens: 50 } ] )

        expect( named( await collect() ).sort( ( a, b ) => a[3] - b[3] ) ).toEqual( [ [ `free`, `app`, `Admin`, 15 ], [ `gemini`, `other`, `Admin`, 50 ] ] )

        db.run( `UPDATE message SET data = ? WHERE id = 'b'`, [ JSON.stringify( { role: `assistant`, modelID: `free`, time: { completed: 3 }, tokens: { output: 30 } } ) ] )
        db.close()
        utimesSync( join( archive, `volumes/oc/opencode.db` ), 5, 5 )
        expect( named( await collect() ).find( row => row[0] === `free` )[3] ).toBe( 45 )

    } )

    it( `says when archiving is off`, async () => {
        const { document } = await collect_usage_stats( { archive: null, index: join( dir, `x.db` ), sessions: [], people: PEOPLE, now: () => NOW } )
        expect( document ).toMatchObject( { status: `archive_off`, rows: [] } )
    } )

    it( `folds the smallest repos into Other when the document grows too big, keeping the total`, () => {
        const launches = Array.from( { length: 40 }, ( _, i ) => ( { babysit_id: `b${ i }`, owner: `admin`, thread_id: `t${ i }`, workspace: `/dev/repo-${ i }`, transcripts: [] } ) )
        const rows = launches.flatMap( ( { thread_id }, i ) => Array.from( { length: 50 }, ( _, hour ) => [ hour, thread_id, CLAUDE, `m`, i + 1 ] ) )
        const packed = pack_usage( { rows, launches, people: PEOPLE, max_bytes: 12_000 } )
        expect( JSON.stringify( packed ).length ).toBeLessThan( 12_000 )
        expect( packed.repos ).toContain( `Other` )
        expect( packed.repos ).toContain( `repo-39` )
        expect( packed.rows.reduce( ( sum, row ) => sum + row[4], 0 ) ).toBe( rows.reduce( ( sum, row ) => sum + row.at( -1 ), 0 ) )
    } )

    it( `drops whole old hours when even one repo is too much, and says from when it counts`, () => {

        const rows = Array.from( { length: 400 }, ( _, index ) => [ 1000 + Math.floor( index / 4 ), null, CLAUDE, `m${ index % 4 }`, 7 ] )
        const { rows: kept, counted_from } = pack_usage( { rows, launches: [], people: PEOPLE, max_bytes: 3_000 } )
        expect( kept.length ).toBeGreaterThan( 0 )
        expect( kept[0][0] ).toBe( counted_from )
        expect( kept.filter( ( [ hour ] ) => hour === counted_from ) ).toHaveLength( 4 )
        expect( pack_usage( { rows, launches: [], people: PEOPLE } ) ).not.toHaveProperty( `counted_from` )

    } )

    it( `notes every Claude session start in a container, never on the host`, () => {

        const home = join( dir, `home` )
        mkdirSync( join( home, `.claude/projects` ), { recursive: true } )
        const script = join( dir, `capture.py` )
        writeFileSync( script, COMPLETION_HELPER_SOURCE )
        const start = env => spawnSync( `python3`, [ script, `claude` ], { env: { PATH: process.env.PATH, HOME: home, ...env }, timeout: 3_000, input: JSON.stringify( { hook_event_name: `SessionStart`, session_id: uuid( 1 ) } ), encoding: `utf8` } )

        start( { BABYSIT_CONTROL_ID: `c1` } )
        start( { BABYSIT_CONTROL_ID: `c1`, BABYSIT_HOST_SESSION: `b1` } )
        start( {} )

        // A pipe in the way must not hang the session
        const other = join( dir, `piped` )
        mkdirSync( join( other, `.claude/projects` ), { recursive: true } )
        spawnSync( `mkfifo`, [ join( other, `.claude/projects`, LAUNCHES_FILE ) ] )
        const piped = start( { BABYSIT_CONTROL_ID: `c1`, HOME: other } )
        expect( [ piped.signal, piped.status ] ).toEqual( [ null, 0 ] )

        const lines = readFileSync( join( home, `.claude/projects`, LAUNCHES_FILE ), `utf8` ).trim().split( `\n` ).map( line => JSON.parse( line ) )
        expect( lines ).toHaveLength( 1 )
        expect( lines[0] ).toMatchObject( { session_id: uuid( 1 ), control_id: `c1` } )

    } )

} )
