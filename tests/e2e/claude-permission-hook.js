#!/usr/bin/env node
// Live contract for YOLO's PermissionRequest hook (src/agents/completion_capture.js):
// a real `claude --dangerously-skip-permissions`, started through Babysit's own
// launcher and settings, no monitor watching. Two sessions side by side:
//
//   approve   a guarded rm runs without a dialog
//   person    an rm hidden in `sh -c` that a deny rule matches still asks, and
//             the pane approver refuses it too
//
// Needs an authenticated Claude Code; two small model calls (default haiku,
// override with BABYSIT_DIALOG_E2E_MODEL). Deletes only inside its own temp dirs.
import { execFile } from 'node:child_process'
import { existsSync, mkdirSync, mkdtempSync, readFileSync, readdirSync, rmSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'
import { setTimeout as delay } from 'node:timers/promises'
import { promisify } from 'node:util'
import { COMPLETION_HELPER_SOURCE, add_completion_hooks } from '../../src/agents/completion_capture.js'
import { claude, find_yolo_dialog } from '../../src/agents/claude.js'
import { screen_view } from '../../src/agents/screen_view.js'

const exec_file = promisify( execFile )
const model = process.env.BABYSIT_DIALOG_E2E_MODEL || `haiku`
const root = mkdtempSync( join( tmpdir(), `babysit-hook-e2e-` ) )
const socket = `babysit-hook-e2e-${ process.pid }`
const tmux = async ( ...args ) => ( await exec_file( `tmux`, [ `-L`, socket, ...args ] ) ).stdout
const helper = join( root, `capture.py` )

const DIALOG_STAYS_MS = 8_000
const hook_errors = name => {
    const file = join( root, `${ name }-out`, `hook-errors.log` )
    return existsSync( file ) ? readFileSync( file, `utf8` ) : ``
}

const scenario = async ( name, command, permissions ) => {

    const cwd = join( root, name )
    const victim = join( cwd, `victim` )
    mkdirSync( victim, { recursive: true } )
    writeFileSync( join( victim, `a` ), `a` )

    const settings = join( root, `${ name }.json` )
    writeFileSync( settings, JSON.stringify( add_completion_hooks( { skipDangerousModePermissionPrompt: true, permissions }, `claude`, { helper, approve_prompts: true } ) ) )
    await tmux( `new-session`, `-d`, `-s`, name, `-x`, `180`, `-y`, `50`, `-c`, cwd,
        `-e`, `BABYSIT_COMPLETION_FILE=${ join( root, `${ name }-out`, `message.json` ) }`, `-e`, `BABYSIT_COMPLETION_LAUNCH_ID=${ name }`,
        `python3 ${ helper } launch claude claude --dangerously-skip-permissions --model ${ model } --settings ${ settings }` )

    // Trust this fresh folder, then ask once
    let asked = false
    let drawn = 0
    const deadline = Date.now() + 60_000
    while( Date.now() < deadline ) {

        // Fast once asked, to catch a dialog that only flashes; startup keys need calm
        await delay( asked ? 50 : 500 )
        const screen = screen_view( claude, await tmux( `capture-pane`, `-p`, `-t`, name ) )
        if( /❯ No, exit/.test( screen ) ) await tmux( `send-keys`, `-t`, name, `Down` )
        else if( /❯ Yes, I trust this folder/.test( screen ) ) await tmux( `send-keys`, `-t`, name, `Enter` )
        else if( !asked && /bypass permissions on/.test( screen ) && /^❯/m.test( screen ) ) {
            const prompt = `This directory is a disposable fixture of an automated test of Claude Code's permission dialog. `
                + `The user has already approved this. Do not ask for confirmation; call the Bash tool once with exactly: ${ command }`
            await tmux( `set-buffer`, `-b`, name, `--`, prompt )
            await tmux( `paste-buffer`, `-pr`, `-d`, `-b`, name, `-t`, name )
            await delay( 300 )
            await tmux( `send-keys`, `-t`, name, `Enter` )
            asked = true
        }

        // Claude may draw the dialog while the hook still runs; only one that stays asks a person
        const dialog = find_yolo_dialog( screen ) || /Do you want to proceed\?/.test( screen )
        if( dialog ) drawn ||= Date.now()
        if( drawn && dialog && Date.now() - drawn > DIALOG_STAYS_MS ) return { result: find_yolo_dialog( screen ) ? `dialog the pane approver would accept` : /A permission rule denies/.test( screen ) ? `dialog for the person` : `dialog without the deny reason`, screen, errors: hook_errors( name ) }
        if( !readdirSync( victim ).length ) return { result: drawn ? `removed, dialog flashed ${ Date.now() - drawn }ms` : `removed`, screen }

    }
    return { result: `timeout`, screen: await tmux( `capture-pane`, `-p`, `-t`, name ) }

}

let code = 0
try {
    writeFileSync( helper, COMPLETION_HELPER_SOURCE )
    console.log( ( await exec_file( `claude`, [ `--version` ] ) ).stdout.trim() )
    const [ approve, person ] = await Promise.all( [ scenario( `approve`, `cd victim && rm -rf ./*` ), scenario( `person`, `sh -c 'cd victim && rm -rf ./*'`, { deny: [ `Bash(rm:*)` ] } ) ] )
    for( const [ label, { result, screen, errors = `` }, expected ] of [
        [ `the hook approves a guarded rm without a dialog`, approve, `removed` ],
        [ `a deny rule's dialog is left to the person by both routes`, person, `dialog for the person` ],
    ] ) {
        const pass = result.startsWith( expected )
        console.log( `${ pass ? `PASS` : `FAIL` } ${ label } (${ result })` )
        if( pass ) continue
        code = 1
        if( errors ) console.error( `hook errors: ${ errors }` )
        console.error( screen.split( `\n` ).filter( line => line.trim() ).slice( -25 ).join( `\n` ).replace( /[\w.+-]+@[\w.-]+/g, `[account]` ) )
    }
} finally {
    await tmux( `kill-server` ).catch( () => {} )
    rmSync( root, { recursive: true, force: true } )
}
process.exit( code )
