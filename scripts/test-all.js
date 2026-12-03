#!/usr/bin/env node

/**
 * Run every test suite, independent ones concurrently.
 *
 *   node scripts/test-all.js                 all suites
 *   node scripts/test-all.js cli web         just these, plus the builds they need (web → web-build)
 *
 *   BABYSIT_TEST_CONCURRENCY=N               suites running at once (default min( 4, cpus ))
 *
 * Every suite owns its temp root, tmux socket and ports (OS-assigned), so they
 * only conflict where one needs what another builds. Builds are their own
 * suites so consumers wait on the artifact, not on another suite's tests:
 *
 *   images     → e2e, close, slice     Docker images (base may be prebuilt: BABYSIT_E2E_SKIP_BASE_BUILD)
 *   web-build  → web, bridge           web/dist
 *
 * Selecting a suite selects its providers too, so `test-all.js web` never
 * tests a stale web/dist and `test-all.js e2e` reuses the images it waits on.
 */

import { spawn } from 'node:child_process'
import { availableParallelism } from 'node:os'
import { dirname, resolve } from 'node:path'
import { fileURLToPath } from 'node:url'

const repo_root = resolve( dirname( fileURLToPath( import.meta.url ) ), `..` )

// weight = rough minutes, longest first so the tail is short
const SUITES = [
    { name: `images`, script: `test:e2e:images`, weight: 30 },
    { name: `e2e`, script: `test:e2e`, weight: 20, after: [ `images` ], env: { BABYSIT_E2E_SKIP_BUILD: `1` } },
    { name: `web-build`, script: `test:web:build`, weight: 4 },
    { name: `cli`, script: `test:cli`, weight: 3 },
    { name: `web`, script: `test:web:run`, weight: 2, after: [ `web-build` ] },
    { name: `codex`, script: `test:codex`, weight: 2 },
    { name: `bridge`, script: `test:bridge`, weight: 1, after: [ `web-build` ] },
    { name: `prune`, script: `test:prune`, weight: 1 },
    { name: `claude-controls`, script: `test:claude-controls`, weight: 1 },
    { name: `numbers`, script: `test:numbers`, weight: 1 },
    { name: `close`, script: `test:close`, weight: 1, after: [ `images` ] },
    { name: `slice`, script: `test:slice`, weight: 1, after: [ `images` ] },
]

const default_concurrency = Math.min( 4, availableParallelism() )
const concurrency = Math.max( 1, Number.parseInt( process.env.BABYSIT_TEST_CONCURRENCY, 10 ) || default_concurrency )

const requested = process.argv.slice( 2 )
const unknown = requested.filter( name => !SUITES.some( suite => suite.name === name ) )
if( unknown.length ) {
    console.error( `Unknown suite(s): ${ unknown.join( `, ` ) }. Known: ${ SUITES.map( suite => suite.name ).join( `, ` ) }` )
    process.exit( 2 )
}

// Requested suites plus every provider they wait on (providers have none)
const wanted = new Set( requested.length ? requested : SUITES.map( suite => suite.name ) )
for( const suite of SUITES ) {
    if( wanted.has( suite.name ) ) ( suite.after || [] ).forEach( name => wanted.add( name ) )
}

// Providers always run alongside their consumers, so each suite's `env`
// (e.g. skip the build the provider already did) always holds
const selected = SUITES
    .filter( suite => wanted.has( suite.name ) )
    .map( suite => ( { ...suite, after: suite.after || [], lines: [], partial: `` } ) )

const tail_lines = 40
const width = Math.max( ...selected.map( suite => suite.name.length ) )
const pad = name => name.padEnd( width )

/**
 * Print complete lines with the suite prefix; a half line waits for its newline.
 * @param {Object} suite - Suite state
 * @param {Buffer} chunk - Output chunk
 */
const emit = ( suite, chunk ) => {

    const pieces = ( suite.partial + chunk.toString() ).split( /\r?\n/ )
    suite.partial = pieces.pop()

    for( const line of pieces ) {
        suite.lines.push( line )
        if( suite.lines.length > tail_lines ) suite.lines.shift()
        console.log( `[${ pad( suite.name ) }] ${ line }` )
    }

}

const start = suite => new Promise( resolve_suite => {

    suite.started_at = Date.now()
    console.log( `[${ pad( suite.name ) }] start: npm run ${ suite.script }` )

    const env = { ...process.env, ...suite.env }
    const child = spawn( `npm`, [ `run`, `--silent`, suite.script ], { cwd: repo_root, env, stdio: [ `ignore`, `pipe`, `pipe` ] } )
    child.stdout.on( `data`, chunk => emit( suite, chunk ) )
    child.stderr.on( `data`, chunk => emit( suite, chunk ) )

    const finish = ( code, reason ) => {
        if( suite.partial ) emit( suite, `\n` )
        suite.code = code
        suite.seconds = ( Date.now() - suite.started_at ) / 1000
        console.log( `[${ pad( suite.name ) }] ${ code === 0 ? `PASS` : `FAIL${ reason ? ` (${ reason })` : `` }` } in ${ suite.seconds.toFixed( 1 ) }s` )
        resolve_suite()
    }
    child.on( `error`, error => finish( 1, error.message ) )
    child.on( `close`, ( code, signal ) => finish( code ?? 1, signal ) )

} )

const finished = suite => suite.code !== undefined
const ready = suite => !suite.started_at && suite.after.every( name => selected.find( other => other.name === name )?.code === 0 )

/**
 * Pool: start ready suites (heaviest first) until the limit, refill as they end.
 * A suite whose dependency failed never starts and counts as skipped.
 */
const run_all = async () => {

    const running = new Set()
    const started_at = Date.now()

    while( true ) {

        // Dependencies that failed or were skipped doom their dependents
        for( const suite of selected ) {
            const blocked = suite.after.some( name => {
                const dependency = selected.find( other => other.name === name )
                return finished( dependency ) && dependency.code !== 0
            } )
            if( blocked && !suite.started_at && !finished( suite ) ) {
                suite.code = null
                suite.seconds = 0
            }
        }

        while( running.size < concurrency ) {
            const next = selected.filter( ready ).sort( ( a, b ) => b.weight - a.weight )[0]
            if( !next ) break
            const promise = start( next ).then( () => running.delete( promise ) )
            running.add( promise )
        }

        if( !running.size ) break
        await Promise.race( running )

    }

    return ( Date.now() - started_at ) / 1000

}

console.log( `Running ${ selected.length } suites, ${ concurrency } at a time` )
const total_seconds = await run_all()

// Failures: replay the last lines so they survive the interleaving
for( const suite of selected.filter( suite => suite.code ) ) {
    console.log( `\n--- ${ suite.name }: last ${ suite.lines.length } lines ---` )
    suite.lines.forEach( line => console.log( line ) )
}

console.log( `\nSuite${ ' '.repeat( Math.max( 0, width - 5 ) ) }  Result   Time` )
for( const suite of selected ) {
    const result = suite.code === 0 ? `PASS` : suite.code === null ? `SKIP` : `FAIL`
    console.log( `${ pad( suite.name ) }   ${ result.padEnd( 6 ) }  ${ suite.code === null ? `-` : `${ suite.seconds.toFixed( 1 ) }s` }` )
}
const sequential_seconds = selected.reduce( ( sum, suite ) => sum + ( suite.seconds || 0 ), 0 )
console.log( `\nWall ${ total_seconds.toFixed( 1 ) }s (sum of suites ${ sequential_seconds.toFixed( 1 ) }s)` )

process.exit( selected.every( suite => suite.code === 0 ) ? 0 : 1 )
