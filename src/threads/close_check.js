import { existsSync, readdirSync } from 'fs'
import { join } from 'path'

import { docker_command_prefix } from '../docker/run.js'
import { is_host_session, session_original_workspace } from '../sessions/store.js'
import { run } from '../utils/exec.js'
import { log } from '../utils/log.js'
import { thread_records } from './report.js'

/**
 * "Safe to close?": while a thread sits idle, decide whether closing it now
 * would lose work, for the web's Close icon and dialog.
 *
 *   facts (free)  git in the clone + Babysit's queue and asks → hard reasons
 *   side chat     only when nothing else stands in the way: "is anything unfinished?"
 *   verdict       hard reason → unsafe · soft reason → unsure · else safe
 *
 * Default deny: green needs every check to have run and come back clean. The
 * model can only lower safe to unsure, never raise anything. Published as
 * state `close_check`; null while busy or not checked yet.
 */

// The idle stretch before a check, and how often its facts are re-read while still idle
export const CLOSE_CHECK_IDLE_MS = 120_000
export const FACTS_REFRESH_MS = 5 * 60_000
export const CLOSE_CHECK_TIMEOUT_MS = 100_000
export const CLOSE_CHECK_MAX_TOKENS = 300
// The model reads the newest of the thread's records only: the catch-up and plan carry the rest
const MODEL_ENTRIES = 20
const MODEL_ACTIVITY_CHARS = 8_000
const MAX_PLAN_STEPS = 30
const MAX_PROMPT_BYTES = 100_000
const PROBE_TIMEOUT_S = 15
const MAX_BASE_REFS = 20_000
const MAX_REASONS = 6
const MAX_REASON = 120
const SHA = /^[0-9a-f]{40,64}$/

// ── Git probe ───────────────────────────────────────────────────────

/**
 * Bash, run in the workspace with the source repo's commit ids on stdin
 * (history it already has is never the agent's work). Prints one
 * tab-separated `repo` line per repository, `loose` when the top folder is
 * not a repo (its files outside git can't be checked), `unread` for a repo
 * it could not read, then `end`. A count git could not read is `-`. No
 * `end` = the probe did not finish: the caller fails closed.
 *
 * Fields: path, dirty, unpushed, stashes, remotes, worktrees, submodules,
 * hidden (tracked files git status skips: assume-unchanged/skip-worktree),
 * mid-operation (merge/rebase/cherry-pick/bisect: 1).
 *
 * The folder walk never makes a verdict green (`loose` is unsure at best):
 * it only turns unsure into "would lose work" with a named repo.
 */
export const PROBE_SCRIPT = `unset GIT_DIR GIT_WORK_TREE GIT_INDEX_FILE GIT_COMMON_DIR GIT_OBJECT_DIRECTORY GIT_ALTERNATE_OBJECT_DIRECTORIES GIT_CONFIG_PARAMETERS GIT_CONFIG_COUNT GIT_NAMESPACE
export GIT_OPTIONAL_LOCKS=0 GIT_TERMINAL_PROMPT=0 GIT_PAGER=cat
base=$(grep -E '^[0-9a-f]{40,64}$' | sed 's/^/^/')
tab=$(printf '\\t')
g() { git -C "$dir" -c core.fsmonitor=false -c safe.directory='*' "$@" 2>/dev/null; }
# Lines a git command prints, or - when git failed: never a failure read as zero
count() { out=$("$@") || { echo -; return; }; printf '%s' "$out" | grep -c .; }
check() {
    dir=$1
    # This folder must be the repo itself, not a folder inside some parent repo
    top=$(g rev-parse --show-toplevel) || return 1
    [ "$top" = "$(cd "$dir" && pwd -P)" ] || return 1
    dirty=$(count g status --porcelain=v1 --untracked-files=normal --ignore-submodules=none)
    remotes=$(count g remote)
    # Every local ref (branches, tags, HEAD if born, wip/backup refs; the stash is its own count) minus what any remote or the source has
    unpushed=$(printf '%s\\n' "$base" | g rev-list --count --ignore-missing --stdin --exclude=refs/stash --all --not --remotes) || unpushed=-
    stashes=$(count g stash list)
    worktrees=$(count g worktree list)
    # Any submodule, initialised or not: their commits and files are not checked
    submodules=$(count g submodule status)
    # Tracked files git status is told to skip: lowercase tag = assume-unchanged, S = skip-worktree
    # (grep -c exits 1 on a zero count: only git's own failure is unread)
    if listed=$(g ls-files -v); then hidden=$(printf '%s' "$listed" | grep -c '^[a-zS]'); else hidden=-; fi
    operation=0
    gitdir=$(g rev-parse --absolute-git-dir) || operation=-
    for marker in MERGE_HEAD REBASE_HEAD rebase-merge rebase-apply CHERRY_PICK_HEAD REVERT_HEAD BISECT_LOG sequencer; do
        [ "$operation" = 0 ] && [ -e "$gitdir/$marker" ] && operation=1
    done
    printf 'repo\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\t%s\\n' "$dir" "$dirty" "$unpushed" "$stashes" "$remotes" "$worktrees" "$submodules" "$hidden" "$operation"
}
if ! check .; then
    echo loose
    # Repos up to two levels down (not the top's own .git, nothing inside a .git or node_modules); past 50: unread
    find . -maxdepth 3 \\( -path ./.git -o -name node_modules \\) -prune -o -name .git -prune -print 2>/dev/null | head -n 51 | {
        n=0
        while IFS= read -r marker; do
            n=$((n + 1))
            [ "$n" -gt 50 ] && { echo unread; break; }
            case $marker in *"$tab"*) echo unread; continue ;; esac
            check "\${marker%/.git}" </dev/null || echo unread
        done
    }
fi
echo end`

/**
 * Read the probe's output.
 * @param {string} output - Probe stdout
 * @returns {{ repos: Object[], loose: boolean, unread: number }|null} Null when it did not finish or read nothing
 */
export const parse_probe = output => {
    const lines = String( output ?? `` ).split( `\n` ).map( line => line.trimEnd() ).filter( Boolean )
    if( lines.at( -1 ) !== `end` ) return null
    const number = value => /^\d+$/.test( value ) ? Number( value ) : null
    const repos = []
    let unread = lines.filter( line => line === `unread` ).length
    for( const line of lines.filter( line => line.startsWith( `repo\t` ) ) ) {
        const fields = line.split( `\t` )
        // A row with the wrong shape is a repo not read, never a clean one
        if( fields.length !== 10 ) {
            unread++
            continue
        }
        const [ , path, dirty, unpushed, stashes, remotes, worktrees, submodules, hidden, operation ] = fields
        repos.push( {
            path,
            dirty: number( dirty ), unpushed: number( unpushed ), stashes: number( stashes ), remotes: number( remotes ),
            worktrees: number( worktrees ), submodules: number( submodules ), hidden: number( hidden ),
            operation: operation === `1` ? true : operation === `0` ? false : null,
        } )
    }
    const loose = lines.includes( `loose` )
    // Nothing read and nothing said: no evidence is not a clean result
    if( !repos.length && !loose && !unread ) return null
    return { repos, loose, unread }
}

/**
 * The repositories of a source folder: itself, else up to two levels down.
 * @param {string} root - Source folder
 * @returns {string[]}
 */
const source_repos = root => {
    if( existsSync( join( root, `.git` ) ) ) return [ root ]
    const found = []
    const walk = ( dir, depth ) => {
        let entries = []
        try {
            entries = readdirSync( dir, { withFileTypes: true } )
        } catch {
            return
        }
        for( const entry of entries ) {
            if( found.length >= 50 ) return
            if( !entry.isDirectory() || entry.name === `node_modules` || entry.name === `.git` ) continue
            const path = join( dir, entry.name )
            if( existsSync( join( path, `.git` ) ) ) found.push( path )
            else if( depth < 2 ) walk( path, depth + 1 )
        }
    }
    walk( root, 1 )
    return found
}

/**
 * Every commit id the source repo's refs point at now, so its local
 * branches copied into the clone never read as the agent's unpushed work
 * (a source branch deleted since reads as unpushed: the safe direction).
 * Read-only on your own repo (for-each-ref runs no repo programs). Best
 * effort: no base just means more commits count as unpushed (never fewer).
 * @param {string|null} source - Original workspace
 * @param {Function} [run_command=run] - Async process runner
 * @returns {Promise<string>} One id per line
 */
export const source_refs = async ( source, run_command = run ) => {
    if( !source ) return ``
    const env = Object.fromEntries( Object.entries( process.env ).filter( ( [ key ] ) => !key.startsWith( `GIT_` ) ) )
    const ids = new Set()
    for( const repo of source_repos( source ) ) {
        try {
            const output = await run_command( `git`, [ `-C`, repo, `-c`, `core.fsmonitor=false`, `for-each-ref`, `--format=%(objectname)` ], { env }, 10_000 )
            for( const id of String( output ).split( `\n` ) ) if( SHA.test( id.trim() ) ) ids.add( id.trim() )
        } catch ( error ) {
            log.debug( `Close check: could not read source refs in ${ repo }: ${ error.message }` )
        }
        if( ids.size >= MAX_BASE_REFS ) break
    }
    return [ ...ids ].slice( 0, MAX_BASE_REFS ).join( `\n` )
}

/**
 * How to probe a session's files, or why not.
 *
 *   sandbox / mudbox   its working files go with the session: never green, not probed
 *   no clone           works in your own folder: files stay where they are
 *   host clone         bash in the clone: the agent already runs as you there
 *   Docker clone       in the agent's container, as the agent: never git on the host
 *                      against an agent-written repo (repo config can run programs)
 *
 * @param {Object} session - Stored session
 * @param {Object} [seams] - `{ run_command }`
 * @returns {{ probe: Function|null, skip: 'sandbox'|'folder'|'no_container'|null }}
 */
export const session_probe = ( session, { run_command = run } = {} ) => {

    if( ( session?.modifiers || [] ).some( modifier => [ `mudbox`, `sandbox` ].includes( modifier ) ) ) return { probe: null, skip: `sandbox` }
    if( !session?.clone_path ) return { probe: null, skip: `folder` }

    const base = () => source_refs( session_original_workspace( session ), run_command )

    // Host: run()'s own deadline kills the whole group (macOS ships no `timeout`)
    if( is_host_session( session ) ) return {
        probe: async () => run_command( `bash`, [ `-c`, PROBE_SCRIPT ], { cwd: session.clone_path, input: await base(), detached: true }, PROBE_TIMEOUT_S * 1_000 ),
        skip: null,
    }

    // Docker: killing the local `docker exec` client would leave git running, so the deadline goes inside too
    const argv = [ `timeout`, `-k`, `2`, String( PROBE_TIMEOUT_S ), `bash`, `-c`, PROBE_SCRIPT ]
    const deadline_ms = ( PROBE_TIMEOUT_S + 5 ) * 1_000

    if( !session.container_id ) return { probe: null, skip: `no_container` }
    const [ docker, ...prefix ] = docker_command_prefix()
    return {
        probe: async () => run_command( docker, [ ...prefix, `exec`, `-i`, `--user`, `node`, `--workdir`, `/workspace`, session.container_id, ...argv ], { input: await base() }, deadline_ms ),
        skip: null,
    }

}

// ── Reasons and verdict ─────────────────────────────────────────────

const plural = ( count, one, many = `${ one }s` ) => `${ count } ${ count === 1 ? one : many }`

/**
 * What closing would drop, from the facts. Hard reasons lose work; soft ones
 * leave doubt (green needs none of either).
 * @param {Object} input
 * @param {Object|null} input.probe - parse_probe result; null = the probe failed or did not finish
 * @param {string|null} input.skip - session_probe skip reason
 * @param {number} [input.queued=0] - Queue items not delivered yet (not the loop)
 * @param {number} [input.asks=0] - Open asks from this thread
 * @param {boolean} [input.loop=false] - A loop types on idle
 * @param {boolean} [input.stuck=false] - The watchdog thinks it stalled
 * @returns {{ hard: string[], soft: string[] }}
 */
export const fact_reasons = ( { probe, skip, queued = 0, asks = 0, loop = false, stuck = false } ) => {

    const hard = []
    const soft = []
    const repos = probe?.repos || []
    const where = repo => repos.length > 1 || probe?.loose ? ` in ${ repo.path }` : ``

    if( skip === `sandbox` ) soft.push( `Sandbox files go with the session: not checked` )
    else if( skip === `no_container` ) soft.push( `Files not checked (no container)` )
    else if( skip !== `folder` && !probe ) soft.push( `Could not check the files` )
    else if( probe?.loose ) soft.push( repos.length ? `Files outside git can't be checked` : `Not a git repository: changes can't be checked` )

    for( const repo of repos ) {
        if( repo.dirty > 0 ) hard.push( `${ plural( repo.dirty, `file` ) } not committed${ where( repo ) }` )
        // Counted across every branch and tag, so no branch name: it may not be the checked-out one
        if( repo.unpushed > 0 ) hard.push( repo.remotes === 0
            ? `${ plural( repo.unpushed, `commit` ) } only in this clone (no remote)${ where( repo ) }`
            : `${ plural( repo.unpushed, `commit` ) } not pushed${ where( repo ) }` )
        if( repo.stashes > 0 ) hard.push( `${ plural( repo.stashes, `stash`, `stashes` ) }${ where( repo ) }` )
        if( repo.operation ) hard.push( `Merge or rebase in progress${ where( repo ) }` )
        if( [ repo.dirty, repo.unpushed, repo.stashes, repo.remotes, repo.worktrees, repo.submodules, repo.hidden, repo.operation ].includes( null ) ) soft.push( `Could not read git state${ where( repo ) }` )
        if( repo.worktrees > 1 ) soft.push( `Other git worktrees not checked${ where( repo ) }` )
        if( repo.submodules > 0 ) soft.push( `Submodules not checked${ where( repo ) }` )
        if( repo.hidden > 0 ) soft.push( `${ plural( repo.hidden, `tracked file` ) } hidden from git status${ where( repo ) }` )
    }

    if( probe?.unread ) soft.push( `Could not read ${ plural( probe.unread, `repository`, `repositories` ) }` )

    if( queued > 0 ) hard.push( `${ plural( queued, `message` ) } queued, not sent` )
    if( asks > 0 ) soft.push( `Waiting on your answer` )
    if( stuck ) soft.push( `The agent looks stuck` )
    if( loop ) soft.push( `A loop is set and stops when closed` )

    return { hard, soft }

}

/**
 * The published verdict.
 * @param {{ hard: string[], soft: string[] }} reasons - Fact reasons plus the model's
 * @param {Function} now - Clock
 * @returns {{ verdict: 'safe'|'unsure'|'unsafe', reasons: string[], at: string }}
 */
export const verdict_of = ( { hard, soft }, now ) => ( {
    verdict: hard.length ? `unsafe` : soft.length ? `unsure` : `safe`,
    reasons: [ ...new Set( [ ...hard, ...soft ].map( reason => reason.slice( 0, MAX_REASON ) ) ) ].slice( 0, MAX_REASONS ),
    at: new Date( now() ).toISOString(),
} )

// ── Side chat ───────────────────────────────────────────────────────

// Shown in Settings › Prompts, not editable there: a changed text could close a thread with work left
export const CLOSE_INSTRUCTIONS = `Unfinished means: a next step the agent said it would take and has not, an unfinished plan step, work it said is still in progress, or a question to the person it is still waiting on. A task it finished and reported is not unfinished. When the records do not tell, say unfinished.`

// The prompt with `room` characters of activity
const close_prompt = ( records, files_checked, room ) => `Instructions:
Decide whether closing this coding agent's thread now would drop unfinished work. ${ files_checked
        ? `Its files are already checked: everything is committed and pushed.`
        : `It works in the person's own folder, so its files stay where they are; what matters is work it has not done yet.` }

${ CLOSE_INSTRUCTIONS }

${ thread_records( { ...records, entries: ( records.entries || [] ).slice( -MODEL_ENTRIES ), plan: ( records.plan || [] ).slice( 0, MAX_PLAN_STEPS ) }, room ) }

Reply with only JSON: {"unfinished": true or false, "reason": "<what is unfinished, under 12 words, empty when nothing>"}`

/**
 * The model's half: is anything promised or unfinished? It judges intent
 * only. Never the person's custom side-chat instructions: they must not
 * steer a safety check.
 * @param {Object} records - thread_records input
 * @param {Object} [options]
 * @param {boolean} [options.files_checked=true] - The clone's git was probed and is clean (else: files stay in the person's own folder)
 * @returns {string} Prompt
 */
export const build_close_prompt = ( records, { files_checked = true } = {} ) => {
    // Container models take the prompt as one argument: keep it well under Linux's 128 KiB
    for( let room = MODEL_ACTIVITY_CHARS; ; room = Math.floor( room / 2 ) ) {
        const prompt = close_prompt( records, files_checked, room )
        if( Buffer.byteLength( prompt ) <= MAX_PROMPT_BYTES || room < 500 ) return prompt
    }
}


/**
 * Read the model's answer: the last JSON object naming `unfinished`.
 * @param {string} output - Model text
 * @returns {{ unfinished: boolean, reason: string }|null}
 */
export const parse_close_answer = output => {
    const text = String( output ?? `` ).trim()
    const read = candidate => {
        try {
            const parsed = JSON.parse( candidate )
            return typeof parsed?.unfinished === `boolean` ? parsed : null
        } catch {
            return null
        }
    }
    // The whole reply (fences stripped) first, so braces inside the reason are fine; else every flat object in it
    const whole = read( text.replace( /^```(?:json)?\s*|\s*```$/g, `` ) )
    const answers = whole ? [ whole ] : ( text.match( /\{[^{}]*"unfinished"[^{}]*\}/g ) || [] ).map( read ).filter( Boolean )
    if( !answers.length ) return null
    // Mixed answers count as unfinished: the safe side
    const answer = answers.find( candidate => candidate.unfinished ) || answers.at( -1 )
    const reason = String( answer.reason ?? `` ).replace( /[\u0000-\u001f\u007f-\u009f\u202a-\u202e\u2066-\u2069]/gu, ` ` ).replace( /\s+/g, ` ` ).trim()
    return { unfinished: answer.unfinished, reason: reason.slice( 0, MAX_REASON ) }
}

// ── Checker ─────────────────────────────────────────────────────────

/**
 * One per thread runtime. The runtime calls `observe` every tick with
 * whether the thread is quiet enough and a fingerprint of Babysit's own
 * facts; everything slow runs in the background.
 * @param {Object} options
 * @param {string} options.thread_id - Thread (logs only)
 * @param {Function} options.files - () => session_probe result, read at each check (the container may come later)
 * @param {Function|null} options.model - async ( prompt ) => text; null = intent can't be checked
 * @param {Function} options.inputs - () => `{ records, queued, asks, loop, stuck }`
 * @param {Function} [options.on_change] - Called when `latest` changes
 * @param {Function} [options.now=Date.now] - Clock seam
 * @param {number} [options.timeout_ms=CLOSE_CHECK_TIMEOUT_MS] - Model deadline
 * @returns {{ observe: Function, clear: Function, latest: Object|null, settled: Function }}
 */
export const create_close_checker = ( { thread_id, files, model, inputs, on_change = () => {}, now = Date.now, timeout_ms = CLOSE_CHECK_TIMEOUT_MS } ) => {

    let latest = null
    let facts_at = -Infinity
    let facts_seen = null
    let in_flight = null
    let probe_failed = false
    // Bumped on every clear: a check that started before a change must not publish after it
    let generation = 0
    // The model's last answer, keyed on the exact prompt it read: asked again only once that moved
    let answer = null

    const ask_model = async ( prompt, started ) => {
        if( answer?.prompt === prompt ) return { ...answer, cached: true }
        let timer = null
        const call = model( prompt )
        // A call abandoned at the deadline must not surface as an unhandled rejection
        call.catch?.( () => {} )
        try {
            const timeout = new Promise( ( _, reject ) => {
                timer = setTimeout( () => reject( new Error( `The model took too long` ) ), timeout_ms )
                timer.unref?.()
            } )
            const parsed = parse_close_answer( await Promise.race( [ call, timeout ] ) )
            if( !parsed ) throw new Error( `The model gave no usable answer` )
            // Only an answer to this very check is kept: a freeze mid-call says nothing about the thread
            if( started === generation ) answer = { prompt, ...parsed }
            return { prompt, ...parsed }
        } catch ( error ) {
            log.info( `Close check model failed for ${ thread_id }: ${ error.message }` )
            // Not cached: the next facts refresh tries again
            return { failed: true }
        } finally {
            clearTimeout( timer )
        }
    }

    // Babysit's facts plus the clone's git, read now
    const read_facts = async () => {
        const { records, queued, asks, loop, stuck } = inputs()
        const { probe, skip } = files()
        let parsed = null
        if( probe ) {
            try {
                parsed = parse_probe( await probe() )
            } catch ( error ) {
                // Once at info per thread: a broken probe would otherwise leave every verdict amber with no trace
                if( !probe_failed ) log.info( `Close check probe failed for ${ thread_id }: ${ error.message }` )
                probe_failed = true
            }
        }
        return { records, skip, reasons: fact_reasons( { probe: parsed, skip, queued, asks, loop, stuck } ) }
    }

    const publish = ( started, reasons ) => {
        if( started !== generation ) return
        const next = verdict_of( reasons, now )
        // The same verdict stays the same object: no republish churn every refresh
        if( latest?.verdict === next.verdict && latest.reasons.join( `\n` ) === next.reasons.join( `\n` ) ) return
        latest = next
        on_change()
    }

    const check = async started => {
        let { records, skip, reasons } = await read_facts()
        if( started !== generation ) return

        // The model can only turn safe into unsure: ask it only when the answer would otherwise be safe
        if( !reasons.hard.length && !reasons.soft.length ) {
            const prompt = build_close_prompt( records, { files_checked: skip !== `folder` } )
            const said = model ? await ask_model( prompt, started ) : null
            if( !said ) reasons.soft.push( `No model to check for unfinished work` )
            else if( said.failed ) reasons.soft.push( `Could not check for unfinished work` )
            else if( said.unfinished ) reasons.soft.push( said.reason || `Something looks unfinished` )
            else if( !said.cached ) {
                // A fresh call can take long: the clone and the records must still be as the model saw them
                ( { records, skip, reasons } = await read_facts() )
                if( build_close_prompt( records, { files_checked: skip !== `folder` } ) !== prompt && !reasons.hard.length ) reasons.soft.push( `The thread moved during the check` )
            }
        }

        publish( started, reasons )
    }

    const run = started => {
        const task = check( started )
            .catch( error => {
                // Nothing known for sure: never keep an older green
                log.info( `Close check failed for ${ thread_id }: ${ error.message }` )
                publish( started, { hard: [], soft: [ `Could not check` ] } )
            } )
            .finally( () => {
                if( in_flight === task ) in_flight = null
            } )
        in_flight = task
    }

    return {

        get latest() {
            return latest
        },

        /**
         * One tick.
         * @param {Object} input
         * @param {boolean} input.quiet - Ready, not frozen, idle at least CLOSE_CHECK_IDLE_MS
         * @param {string} [input.facts] - Fingerprint of Babysit's own facts (queue, asks, stuck): a change clears at once
         */
        observe( { quiet, facts = `` } ) {
            if( facts !== facts_seen ) {
                facts_seen = facts
                this.clear()
            }
            if( !quiet ) return this.clear()
            if( in_flight || now() - facts_at < FACTS_REFRESH_MS ) return
            facts_at = now()
            run( generation )
        },

        /** Busy again, input arrived, frozen, facts moved: the verdict no longer holds */
        clear() {
            if( latest === null && facts_at === -Infinity ) return
            generation++
            facts_at = -Infinity
            // The check in flight is now moot (its result is dropped): the next quiet tick starts afresh
            in_flight = null
            if( latest === null ) return
            latest = null
            on_change()
        },

        /** Tests await the background check */
        settled: async () => {
            while( in_flight ) await in_flight
        },

    }

}
