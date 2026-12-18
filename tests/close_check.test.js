import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { execFileSync } from 'child_process'
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { get_agent } from '../src/agents/index.js'
import {
    CLOSE_CHECK_IDLE_MS, FACTS_REFRESH_MS, build_close_prompt, create_close_checker, fact_reasons,
    parse_close_answer, parse_probe, session_probe, source_refs, verdict_of,
} from '../src/threads/close_check.js'
import { append_journal } from '../src/threads/journal.js'
import { mutate_queue } from '../src/threads/queue.js'
import { create_thread_runtime } from '../src/threads/runtime.js'
import { MONITOR_CAPABILITIES } from '../src/web_bridge/bridge.js'

let dir
beforeEach( () => {
    dir = mkdtempSync( join( tmpdir(), `babysit-close-check-` ) )
} )
afterEach( () => rmSync( dir, { recursive: true, force: true } ) )

// Real git, no global config: a fixed identity and no signing
const GIT_ENV = { ...Object.fromEntries( Object.entries( process.env ).filter( ( [ key ] ) => !key.startsWith( `GIT_` ) ) ), GIT_CONFIG_GLOBAL: `/dev/null`, GIT_CONFIG_NOSYSTEM: `1`, GIT_AUTHOR_NAME: `t`, GIT_AUTHOR_EMAIL: `t@t`, GIT_COMMITTER_NAME: `t`, GIT_COMMITTER_EMAIL: `t@t` }
const git = ( cwd, ...args ) => execFileSync( `git`, args, { cwd, env: GIT_ENV, stdio: [ `ignore`, `pipe`, `pipe` ] } ).toString().trim()
const commit = ( cwd, file, text = file ) => {
    writeFileSync( join( cwd, file ), text )
    git( cwd, `add`, file )
    git( cwd, `commit`, `-qm`, file )
}

/**
 * A source repo with a pushed main and a local branch never pushed, and a
 * clone of it built like Babysit's (clone.js): origin re-pointed at the
 * remote, every source branch, remote ref and tag fetched in, own branch.
 */
const source_and_clone = () => {
    const remote = join( dir, `remote.git` )
    const source = join( dir, `source` )
    const clone = join( dir, `clone` )
    git( dir, `init`, `-q`, `--bare`, `-b`, `main`, remote )
    git( dir, `init`, `-q`, `-b`, `main`, source )
    commit( source, `a.txt` )
    git( source, `remote`, `add`, `origin`, remote )
    git( source, `push`, `-q`, `origin`, `main` )
    git( source, `checkout`, `-qb`, `local-only` )
    commit( source, `local.txt` )
    git( source, `checkout`, `-q`, `main` )

    git( dir, `clone`, `-q`, `--no-hardlinks`, source, clone )
    git( clone, `remote`, `remove`, `origin` )
    git( clone, `remote`, `add`, `origin`, remote )
    git( clone, `fetch`, `-q`, `--update-head-ok`, `--no-tags`, source, `+refs/heads/*:refs/heads/*`, `+refs/remotes/*:refs/remotes/*`, `+refs/tags/*:refs/tags/*` )
    git( clone, `checkout`, `-qb`, `babysit/clone-1` )
    return { remote, source, clone }
}

// The probe as a host clone runs it: bash in the clone, source refs on stdin
const host_session = ( clone, source ) => ( { runtime: `host`, clone_path: clone, original_pwd: source, modifiers: [] } )
const probe_of = async session => parse_probe( await session_probe( session ).probe() )

describe( `git probe`, () => {

    it( `reads a fresh clone as clean: the source's own unpushed branch is not the agent's work`, async () => {
        const { source, clone } = source_and_clone()
        const probe = await probe_of( host_session( clone, source ) )
        expect( probe.loose ).toBe( false )
        expect( probe.repos ).toEqual( [ { path: `.`, branch: `babysit/clone-1`, dirty: 0, unpushed: 0, stashes: 0, remotes: 1, worktrees: 1, submodules: 0, operation: false } ] )
        expect( fact_reasons( { probe, skip: null } ) ).toEqual( { hard: [], soft: [] } )
    } )

    it( `counts what the agent left: files, commits, stashes, a merge in progress`, async () => {
        const { source, clone } = source_and_clone()
        commit( clone, `agent.txt` )
        commit( clone, `agent2.txt` )
        writeFileSync( join( clone, `draft.txt` ), `wip` )
        const reasons = fact_reasons( { probe: await probe_of( host_session( clone, source ) ), skip: null } )
        expect( reasons.hard ).toEqual( [ `1 file not committed`, `2 commits not pushed (babysit/clone-1)` ] )

        git( clone, `stash`, `-u`, `-q` )
        writeFileSync( join( clone, `.git`, `MERGE_HEAD` ), git( clone, `rev-parse`, `HEAD` ) )
        expect( fact_reasons( { probe: await probe_of( host_session( clone, source ) ), skip: null } ).hard ).toEqual( [ `2 commits not pushed (babysit/clone-1)`, `1 stash`, `Merge or rebase in progress` ] )
    } )

    it( `counts a pushed agent branch as safe, and commits with no remote as clone-only`, async () => {
        const { source, clone } = source_and_clone()
        commit( clone, `agent.txt` )
        git( clone, `push`, `-q`, `origin`, `HEAD` )
        expect( fact_reasons( { probe: await probe_of( host_session( clone, source ) ), skip: null } ) ).toEqual( { hard: [], soft: [] } )

        git( clone, `remote`, `remove`, `origin` )
        expect( fact_reasons( { probe: await probe_of( host_session( clone, source ) ), skip: null } ).hard ).toEqual( [ `1 commit only in this clone (no remote)` ] )
    } )

    it( `checks repos inside a plain folder, and says files outside git can't be checked`, async () => {
        const folder = join( dir, `folder` )
        mkdirSync( join( folder, `app` ), { recursive: true } )
        git( join( folder, `app` ), `init`, `-q`, `-b`, `main` )
        commit( join( folder, `app` ), `x.txt` )
        writeFileSync( join( folder, `app`, `new.txt` ), `wip` )
        const probe = await probe_of( host_session( folder, null ) )
        expect( probe.loose ).toBe( true )
        expect( probe.repos.map( repo => [ repo.path, repo.dirty ] ) ).toEqual( [ [ `./app`, 1 ] ] )
        expect( fact_reasons( { probe, skip: null } ) ).toEqual( {
            hard: [ `1 file not committed in ./app`, `1 commit only in this clone (no remote) in ./app` ],
            soft: [ `Files outside git can't be checked` ],
        } )
    } )

    it( `handles an unborn branch without failing the probe`, async () => {
        const empty = join( dir, `empty` )
        git( dir, `init`, `-q`, `-b`, `main`, empty )
        writeFileSync( join( empty, `first.txt` ), `x` )
        const [ repo ] = ( await probe_of( host_session( empty, null ) ) ).repos
        expect( repo ).toMatchObject( { dirty: 1, unpushed: 0, branch: `main` } )
    } )

    it( `fails closed when the probe did not finish`, () => {
        expect( parse_probe( `repo\t.\t0\t0\t0\t1\tmain\t1\t0\t0\n` ) ).toBeNull()
        expect( fact_reasons( { probe: null, skip: null } ) ).toEqual( { hard: [], soft: [ `Could not check the files` ] } )
        // A count git could not read never reads as zero
        const probe = parse_probe( `repo\t.\t-\t0\t0\t1\tmain\t1\t0\t0\nend\n` )
        expect( fact_reasons( { probe, skip: null } ).soft ).toEqual( [ `Could not read git state` ] )
    } )

    it( `reads the source's commit ids, best effort`, async () => {
        const { source } = source_and_clone()
        const ids = ( await source_refs( source ) ).split( `\n` )
        expect( ids ).toContain( git( source, `rev-parse`, `local-only` ) )
        expect( await source_refs( join( dir, `missing` ) ) ).toBe( `` )
    } )

} )

describe( `session_probe`, () => {

    it( `never probes sandboxes, leaves your own folder alone, runs Docker clones in the container`, async () => {
        expect( session_probe( { clone_path: `/c`, modifiers: [ `sandbox` ] } ).skip ).toBe( `sandbox` )
        expect( session_probe( { modifiers: [ `mudbox` ], runtime: `host` } ).skip ).toBe( `sandbox` )
        expect( session_probe( { original_pwd: `/repo`, modifiers: [] } ).skip ).toBe( `folder` )
        expect( session_probe( { clone_path: `/c`, modifiers: [] } ).skip ).toBe( `no_container` )

        const calls = []
        const run_command = async ( command, args, options ) => {
            calls.push( { command, args, options } )
            return `end\n`
        }
        const { probe } = session_probe( { clone_path: `/c`, container_id: `abc123`, original_pwd: join( dir, `none` ), modifiers: [] }, { run_command } )
        await probe()
        const [ call ] = calls
        expect( call.args ).toEqual( expect.arrayContaining( [ `exec`, `-i`, `--user`, `node`, `--workdir`, `/workspace`, `abc123`, `timeout` ] ) )
        // Never git on the host against the clone path
        expect( call.args ).not.toContain( `/c` )
    } )

} )

describe( `verdict`, () => {

    it( `is unsafe on any hard reason, unsure on soft ones, safe only with none`, () => {
        const now = () => 0
        expect( verdict_of( { hard: [ `1 file not committed` ], soft: [ `A loop is set and stops when closed` ] }, now ) ).toEqual( { verdict: `unsafe`, reasons: [ `1 file not committed`, `A loop is set and stops when closed` ], at: `1970-01-01T00:00:00.000Z` } )
        expect( verdict_of( { hard: [], soft: [ `Waiting on your answer` ] }, now ).verdict ).toBe( `unsure` )
        expect( verdict_of( { hard: [], soft: [] }, now ).verdict ).toBe( `safe` )
    } )

    it( `reads Babysit's own facts`, () => {
        expect( fact_reasons( { probe: null, skip: `folder`, queued: 2, asks: 1, loop: true, stuck: true } ) ).toEqual( {
            hard: [ `2 messages queued, not sent` ],
            soft: [ `Waiting on your answer`, `The agent looks stuck`, `A loop is set and stops when closed` ],
        } )
        expect( fact_reasons( { probe: null, skip: `sandbox` } ).soft ).toEqual( [ `Sandbox files go with the session: not checked` ] )
    } )

    it( `parses the model's answer strictly`, () => {
        expect( parse_close_answer( `Sure.\n{"unfinished": true, "reason": "said it would open a PR next"}` ) ).toEqual( { unfinished: true, reason: `said it would open a PR next` } )
        expect( parse_close_answer( `{"unfinished": "no"}` ) ).toBeNull()
        expect( parse_close_answer( `no json` ) ).toBeNull()
        const prompt = build_close_prompt( { name: `t`, entries: Array.from( { length: 40 }, ( _, index ) => ( { at: `x`, kind: `reply`, text: `entry ${ index }` } ) ) } )
        expect( prompt ).toContain( `entry 39` )
        expect( prompt ).not.toContain( `entry 19:` )
    } )

} )

describe( `checker`, () => {

    const make = ( { probe = `end\n`, model = async () => `{"unfinished": false, "reason": ""}`, facts = {} } = {} ) => {
        const clock = { now: 0 }
        const prompts = []
        let key = `k1`
        const checker = create_close_checker( {
            thread_id: `t`,
            now: () => clock.now,
            files: () => ( { probe: async () => typeof probe === `function` ? probe() : probe, skip: null } ),
            model: model && ( async prompt => {
                prompts.push( prompt )
                return model( prompt )
            } ),
            inputs: () => ( { records: { name: `t` }, queued: 0, asks: 0, loop: false, stuck: false, key, ...facts } ),
        } )
        return { checker, clock, prompts, set_key: value => key = value }
    }

    it( `asks the model only when the facts are clean, once per thread state`, async () => {
        const { checker, clock, prompts, set_key } = make()
        checker.observe( { quiet: true } )
        await checker.settled()
        expect( checker.latest ).toMatchObject( { verdict: `safe`, reasons: [] } )
        expect( prompts ).toHaveLength( 1 )

        // A refresh while still idle re-reads the facts, not the model
        clock.now += FACTS_REFRESH_MS
        checker.observe( { quiet: true } )
        await checker.settled()
        expect( prompts ).toHaveLength( 1 )

        set_key( `k2` )
        clock.now += FACTS_REFRESH_MS
        checker.observe( { quiet: true } )
        await checker.settled()
        expect( prompts ).toHaveLength( 2 )
    } )

    it( `skips the model when the facts already decide`, async () => {
        const { checker, prompts } = make( { probe: `repo\t.\t2\t0\t0\t1\tmain\t1\t0\t0\nend\n` } )
        checker.observe( { quiet: true } )
        await checker.settled()
        expect( checker.latest ).toMatchObject( { verdict: `unsafe`, reasons: [ `2 files not committed` ] } )
        expect( prompts ).toHaveLength( 0 )
    } )

    it( `lowers safe to unsure on the model's say, a failure, or no model`, async () => {
        const unfinished = make( { model: async () => `{"unfinished": true, "reason": "Said it would add tests next"}` } )
        unfinished.checker.observe( { quiet: true } )
        await unfinished.checker.settled()
        expect( unfinished.checker.latest ).toMatchObject( { verdict: `unsure`, reasons: [ `Said it would add tests next` ] } )

        const failing = make( { model: async () => `nope` } )
        failing.checker.observe( { quiet: true } )
        await failing.checker.settled()
        expect( failing.checker.latest ).toMatchObject( { verdict: `unsure`, reasons: [ `Could not check for unfinished work` ] } )

        const none = make( { model: null } )
        none.checker.observe( { quiet: true } )
        await none.checker.settled()
        expect( none.checker.latest ).toMatchObject( { verdict: `unsure`, reasons: [ `No model to check for unfinished work` ] } )
    } )

    it( `clears when busy, and drops a check that finishes after the thread moved`, async () => {
        let release
        const { checker } = make( { probe: () => new Promise( resolve => {
            release = () => resolve( `end\n` )
        } ) } )
        checker.observe( { quiet: true } )
        checker.observe( { quiet: false } )
        release()
        await checker.settled()
        expect( checker.latest ).toBeNull()

        checker.observe( { quiet: true } )
        release()
        await checker.settled()
        expect( checker.latest?.verdict ).toBe( `safe` )
        checker.observe( { quiet: false } )
        expect( checker.latest ).toBeNull()
    } )

} )

describe( `thread runtime`, () => {

    const CLAUDE_IDLE = `✻ Done\n────────────────────\n❯ \n────────────────────\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`

    const runtime_for = ( { files, model, publishing = true } ) => {
        let now = Date.parse( `2026-12-18T12:00:00Z` )
        const runtime = create_thread_runtime( {
            session: { babysit_id: `b1`, thread_id: `t1`, agent: `claude`, original_pwd: join( dir, `repo` ), modifiers: [] },
            agent: get_agent( `claude` ),
            config: {},
            rules: [],
            workspace: join( dir, `repo` ),
            publishing: () => publishing,
            deps: {
                now: () => now,
                store: { root: join( dir, `threads` ) },
                asks_store: { root: join( dir, `asks` ) },
                bridge_directory: join( dir, `bridge` ),
                send_text_fn: async () => {},
                run_python: null,
                model: null,
                close_model: model,
                close_files: files,
                settings: { enabled: false },
                report_prompt: () => null,
            },
        } )
        const tick = ( seconds, activity = `idle` ) => {
            now += seconds * 1_000
            runtime.observe( { screen: CLAUDE_IDLE, activity, idle_seconds: seconds } )
        }
        return { runtime, tick }
    }

    it( `publishes a verdict after two quiet minutes and clears it when the agent works again`, async () => {
        const prompts = []
        const { runtime, tick } = runtime_for( {
            files: () => ( { probe: null, skip: `folder` } ),
            model: async prompt => {
                prompts.push( prompt )
                return `{"unfinished": false, "reason": ""}`
            },
        } )
        append_journal( `t1`, [ { kind: `reply`, text: `Done: pushed and opened PR #72.` } ], { root: join( dir, `threads` ) } )

        tick( 1 )
        tick( CLOSE_CHECK_IDLE_MS / 1_000 - 2 )
        await runtime.close_checker.settled()
        expect( runtime.state().close_check ).toBeNull()

        tick( 2 )
        await runtime.close_checker.settled()
        expect( runtime.state().close_check ).toMatchObject( { verdict: `safe`, reasons: [] } )
        expect( prompts[ 0 ] ).toContain( `Done: pushed and opened PR #72.` )

        tick( 1, `running` )
        expect( runtime.state().close_check ).toBeNull()
    } )

    it( `counts undelivered queue items as lost work, and never checks without the web`, async () => {
        const quiet = runtime_for( { files: () => ( { probe: null, skip: `folder` } ), model: null, publishing: false } )
        quiet.tick( 1 )
        quiet.tick( CLOSE_CHECK_IDLE_MS / 1_000 )
        await quiet.runtime.close_checker.settled()
        expect( quiet.runtime.state().close_check ).toBeNull()

        const { runtime, tick } = runtime_for( { files: () => ( { probe: null, skip: `folder` } ), model: null } )
        mutate_queue( `t1`, document => {
            document.items.push( { id: `q1`, text: `Run the suite`, trigger: `idle`, state: `uncertain`, source: `web` } )
            return document
        }, { root: join( dir, `threads` ) } )
        tick( 1 )
        tick( CLOSE_CHECK_IDLE_MS / 1_000 )
        await runtime.close_checker.settled()
        expect( runtime.state().close_check ).toMatchObject( { verdict: `unsafe`, reasons: [ `1 message queued, not sent` ] } )
    } )

    it( `advertises the capability`, () => {
        expect( MONITOR_CAPABILITIES ).toContain( `close_check` )
    } )

} )
