#!/usr/bin/env node
import { run_effort, run_model, run_exit, run_stuck, run_loop, run_reset, run_ask, run_threads, run_artifact, effort_help, model_help, exit_help, stuck_help, loop_help, reset_help, ask_help, threads_help, artifact_help } from './command.mjs'
import { run_usage, usage_help } from '../usage/command.mjs'
import { run_adb, adb_help } from '../adb/command.mjs'
import { run_ios, ios_help } from '../ios/command.mjs'
import { run_mac, mac_help, run_windows, windows_help } from '../remote/command.mjs'

const mode_help = `Usage: babysit mode\nPrints "container" here; the host CLI prints "host".`
// Device commands share one shape: { run(args), help }, in the order of DEVICE_KINDS
const DEVICES = { adb: { run: run_adb, help: adb_help }, ios: { run: run_ios, help: ios_help }, mac: { run: run_mac, help: mac_help }, windows: { run: run_windows, help: windows_help } }
const HELP = { effort: effort_help, model: model_help, exit: exit_help, stuck: stuck_help, ask: ask_help, threads: threads_help, artifact: artifact_help, loop: loop_help, reset: reset_help, usage: usage_help, ...Object.fromEntries( Object.entries( DEVICES ).map( ( [ name, { help } ] ) => [ name, help ] ) ), mode: mode_help }
const ALL_HELP = `In-session Babysit commands (host-only commands such as list or resume run outside the container).\n\n${ Object.values( HELP ).join( `\n\n` ) }`

try {
    const [ command, ...args ] = process.argv.slice( 2 )
    // `babysit help [command]` and a bare `--help` explain; other misuse still fails below
    if( [ `help`, `--help`, `-h` ].includes( command ) ) console.log( Object.hasOwn( HELP, args[0] ?? `` ) ? HELP[ args[0] ] : ALL_HELP )
    // This helper only ships inside the image, so it always answers `container`
    else if( command === `mode` ) console.log( `container` )
    // Freezing pauses this very container from outside; only the host can
    else if( [ `freeze`, `unfreeze` ].includes( command ) ) {
        console.error( `babysit ${ command } runs on the host; this is a babysit container (see babysit mode)` )
        process.exitCode = 1
    } else if( command === `share` ) {
        // Public links are the person's call, never an agent's
        console.error( `babysit share is for your person: they make artifacts public from Babysit Web or a host terminal. Publish with babysit artifact and ask them.` )
        process.exitCode = 1
    } else if( command === `usage` ) process.exitCode = await run_usage( args )
    else if( Object.hasOwn( DEVICES, command ) ) process.exitCode = await DEVICES[ command ].run( args )
    else if( command === `effort` ) console.log( await run_effort( args ) )
    else if( command === `model` ) console.log( await run_model( args ) )
    else if( command === `exit` ) console.log( await run_exit( args ) )
    else if( command === `stuck` ) console.log( await run_stuck( args ) )
    else if( command === `reset` ) console.log( await run_reset( args ) )
    else if( command === `loop` ) console.log( await run_loop( args ) )
    else if( command === `ask` ) console.log( await run_ask( args ) )
    else if( command === `threads` ) console.log( await run_threads( args ) )
    else if( command === `artifact` ) console.log( await run_artifact( args ) )
    else throw new Error( ALL_HELP )
} catch ( error ) {
    console.error( `babysit: ${ error.message }` )
    process.exitCode = 1
}
