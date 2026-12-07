#!/usr/bin/env node

/**
 * Run the bun unit suite as parallel shards.
 *
 *   node scripts/test-cli.js                 every test file under tests/, sharded
 *   BABYSIT_TEST_SHARDS=N                    shard count (default min( 4, cpus ); 1 = serial)
 *
 * Most files finish in milliseconds; a handful carry real processes, PTYs and
 * timers. Shards are balanced by measured seconds (longest first onto the
 * lightest shard), so one slow file never drags a shard of other slow files.
 * Every file keeps its own temp roots and ports, so shards share nothing.
 * Output streams live, one `[shard n]` prefix per line; a planned-vs-actual
 * table closes the run.
 */

import { spawn } from 'node:child_process'
import { readdirSync } from 'node:fs'
import { availableParallelism } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo_root = resolve( dirname( fileURLToPath( import.meta.url ) ), `..` )

// Seconds per file from a junit run (bun test --reporter=junit), 2026-12.
// Only the heavy tail matters; anything unlisted counts as a light file.
// Refresh when a file grows past ~1s or shards drift apart in the summary.
const MEASURED_SECONDS = {
    'completion_capture.test.js': 4.5,
    'control_terminal.test.js': 4.2,
    'refresh.test.js': 3.3,
    'effort_launch.test.js': 3.2,
    'prune.test.js': 1.9,
    'clone.test.js': 1.4,
    'launcher.test.js': 1.2,
    'watch.test.js': 1.1,
    'effort_completion.test.js': 1.0,
    'web_threads_delivery_safety.test.js': 0.9,
    'clone_metadata.test.js': 0.8,
    'host_entry.test.js': 0.8,
    'host_probe.test.js': 0.8,
    'effort_codex.test.js': 0.8,
    'entrypoint_gate.test.js': 0.6,
    'model_codex.test.js': 0.6,
    'clone_git_mode.test.js': 0.5,
    'store.test.js': 0.5,
    'form.test.js': 0.5,
    'clone_snapshot.test.js': 0.5,
    'transcript.test.js': 0.5,
    'host_teardown.test.js': 0.4,
    'launch_channel.test.js': 0.4,
    'transcript_archive.test.js': 0.4,
    'remote.test.js': 0.4,
}

// Module load and preload cost per file, on top of its tests
const LIGHT_FILE_SECONDS = 0.15

const cpus = availableParallelism()
const shard_count = Math.max( 1, Number.parseInt( process.env.BABYSIT_TEST_SHARDS, 10 ) || Math.min( 4, cpus ) )

// Same names `bun test` picks up: `.test`, `_test`, `.spec` or `_spec`
// before any JS/TS extension (verified against bun 1.3 discovery)
const TEST_FILE = /(\.test|_test|\.spec|_spec)\.([cm]?[jt]s|[jt]sx)$/

/**
 * Walk tests/ like bun does: recursive, skipping node_modules and dot dirs.
 * Paths stay relative to tests/, so `./tests/<path>` addresses each one.
 * @param {string} dir - Directory relative to tests/ (`` = tests/ itself)
 * @returns {string[]}
 */
const discover = ( dir = `` ) => readdirSync( resolve( repo_root, `tests`, dir ), { withFileTypes: true } )
    .flatMap( entry => {

        const path = dir ? `${ dir }/${ entry.name }` : entry.name

        if( entry.isDirectory() ) {
            const skipped = entry.name === `node_modules` || entry.name.startsWith( `.` )
            return skipped ? [] : discover( path )
        }

        return TEST_FILE.test( entry.name ) ? [ path ] : []

    } )

const files = discover().sort()

// An empty run would "pass" while testing nothing: a moved folder or renamed
// suffix must fail loudly instead
if( !files.length ) {
    console.error( `No test files found under tests/` )
    process.exit( 1 )
}

/**
 * Longest-processing-time first: each file joins the shard with the least work.
 * @param {string[]} names - Test file names
 * @param {number} count - Shard count
 * @returns {{ files: string[], seconds: number }[]}
 */
const balance = ( names, count ) => {

    const shards = Array.from( { length: count }, () => ( { files: [], seconds: 0 } ) )
    const cost = name => MEASURED_SECONDS[ name ] ?? LIGHT_FILE_SECONDS

    for( const name of [ ...names ].sort( ( a, b ) => cost( b ) - cost( a ) ) ) {
        const lightest = shards.reduce( ( best, shard ) => shard.seconds < best.seconds ? shard : best )
        lightest.files.push( name )
        lightest.seconds += cost( name )
    }

    return shards.filter( shard => shard.files.length )

}

/**
 * Forward a stream line by line with a prefix, so concurrent shards stay
 * readable while still printing live. A trailing partial line waits for its
 * newline, or for `flush` when the stream ends.
 * @param {import('node:stream').Readable} stream - Child stdout or stderr
 * @param {string} prefix - e.g. `[shard 2] `
 * @returns {() => void} flush
 */
const pipe_prefixed = ( stream, prefix ) => {

    let pending = ``
    const write = text => text && process.stdout.write( `${ prefix }${ text }\n` )

    stream.setEncoding( `utf8` )
    stream.on( `data`, chunk => {
        const lines = ( pending + chunk ).split( `\n` )
        pending = lines.pop()
        lines.forEach( line => process.stdout.write( `${ prefix }${ line }\n` ) )
    } )

    return () => {
        write( pending )
        pending = ``
    }

}

/**
 * One bun process per shard, output streamed live as `[shard n] …` lines.
 * `./tests/…` makes bun treat each argument as a path, not a name filter.
 */
const run_shard = ( shard, index ) => new Promise( done => {

    const started_at = Date.now()
    const name = `shard ${ index + 1 }`
    const prefix = `[${ name }] `

    console.log( `${ prefix }${ shard.files.length } files, ~${ shard.seconds.toFixed( 1 ) }s planned` )

    const child = spawn( `bun`, [ `test`, ...shard.files.map( file => `./tests/${ file }` ) ], {
        cwd: repo_root,
        stdio: [ `ignore`, `pipe`, `pipe` ],
    } )

    // No ::group:: here: bun already groups per file on CI, and groups do not nest
    const flushes = [ pipe_prefixed( child.stdout, prefix ), pipe_prefixed( child.stderr, prefix ) ]

    let finished = false
    const finish = code => {
        if( finished ) return
        finished = true
        flushes.forEach( flush => flush() )
        const seconds = ( Date.now() - started_at ) / 1000
        console.log( `${ prefix }${ code === 0 ? `PASS` : `FAIL` } in ${ seconds.toFixed( 1 ) }s` )
        done( { name, code, seconds, planned: shard.seconds, files: shard.files.length } )
    }

    child.on( `error`, error => {
        console.log( `${ prefix }${ error.message }` )
        finish( 1 )
    } )
    child.on( `close`, code => finish( code ?? 1 ) )

} )

const started_at = Date.now()
const shards = balance( files, shard_count )
console.log( `Running ${ files.length } test files in ${ shards.length } shard(s)` )

const results = await Promise.all( shards.map( run_shard ) )
const failed = results.filter( result => result.code !== 0 ).length

// Planned vs actual per shard: a drifting row means MEASURED_SECONDS is stale
console.log( `\nUnit shards (planned → actual):` )
for( const { name, code, seconds, planned, files: count } of results ) {
    console.log( `  ${ name }: ${ code === 0 ? `PASS` : `FAIL` }  ${ count } files  ~${ planned.toFixed( 1 ) }s → ${ seconds.toFixed( 1 ) }s` )
}

console.log( `Unit shards: ${ failed ? `${ failed } FAILED` : `all passed` } in ${ ( ( Date.now() - started_at ) / 1000 ).toFixed( 1 ) }s wall` )
process.exit( failed ? 1 : 0 )
