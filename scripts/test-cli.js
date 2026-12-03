#!/usr/bin/env node

/**
 * Run the bun unit suite as parallel shards.
 *
 *   node scripts/test-cli.js                 every tests/*.test.js, sharded
 *   BABYSIT_TEST_SHARDS=N                    shard count (default min( 4, cpus ); 1 = serial)
 *
 * Most files finish in milliseconds; a handful carry real processes, PTYs and
 * timers. Shards are balanced by measured seconds (longest first onto the
 * lightest shard), so one slow file never drags a shard of other slow files.
 * Every file keeps its own temp roots and ports, so shards share nothing.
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

const files = readdirSync( resolve( repo_root, `tests` ) )
    .filter( name => name.endsWith( `.test.js` ) )
    .sort()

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
 * One bun process per shard. Output is held and printed whole when the shard
 * ends, so failures read like a serial run instead of interleaved lines.
 * `./tests/…` makes bun treat each argument as a path, not a name filter.
 */
const run_shard = ( shard, index ) => new Promise( done => {

    const started_at = Date.now()
    const output = []
    const child = spawn( `bun`, [ `test`, ...shard.files.map( name => `./tests/${ name }` ) ], {
        cwd: repo_root,
        stdio: [ `ignore`, `pipe`, `pipe` ],
    } )

    child.stdout.on( `data`, chunk => output.push( chunk ) )
    child.stderr.on( `data`, chunk => output.push( chunk ) )

    const finish = code => {
        const seconds = ( Date.now() - started_at ) / 1000
        const label = `shard ${ index + 1 }/${ shard_count }`
        // No ::group:: here: bun already groups per file on CI, and groups do not nest
        console.log( `\n── ${ label }: ${ shard.files.length } files, ~${ shard.seconds.toFixed( 1 ) }s planned ──` )
        process.stdout.write( Buffer.concat( output ) )
        console.log( `${ label }: ${ code === 0 ? `PASS` : `FAIL` } in ${ seconds.toFixed( 1 ) }s` )
        done( { code, seconds } )
    }

    child.on( `error`, error => {
        output.push( Buffer.from( `${ error.message }\n` ) )
        finish( 1 )
    } )
    child.on( `close`, code => finish( code ?? 1 ) )

} )

const started_at = Date.now()
const shards = balance( files, shard_count )
console.log( `Running ${ files.length } test files in ${ shards.length } shard(s)` )

const results = await Promise.all( shards.map( run_shard ) )
const failed = results.filter( result => result.code !== 0 ).length

console.log( `\nUnit shards: ${ failed ? `${ failed } FAILED` : `all passed` } in ${ ( ( Date.now() - started_at ) / 1000 ).toFixed( 1 ) }s wall` )
process.exit( failed ? 1 : 0 )
