import { existsSync, mkdirSync, rmSync, writeFileSync } from 'fs'
import { homedir } from 'os'
import { dirname, isAbsolute, join } from 'path'

import { checker_environment, resolve_checker_command } from '../cli/auth.js'
import { unit_quote } from '../cli/recover_init.js'
import { run } from '../utils/exec.js'

/**
 * The dispatcher as a user service (`babysit web init` installs it, `--remove`
 * uninstalls it). No sudo: the user's own systemd instance or launchd session
 * owns it, like the auth checker.
 *
 *   systemd  ~/.config/systemd/user/babysit-web.service   Type=simple, Restart=always,
 *            KillMode=process (children also get their own scopes, see spawn.js)
 *   launchd  ~/Library/LaunchAgents/dev.babysit.web.plist  KeepAlive, AbandonProcessGroup
 */

export const SYSTEMD_UNIT = `babysit-web`
export const LAUNCHD_LABEL = `dev.babysit.web`

/**
 * Where the service lives on this platform, or null when unsupported.
 * @param {Object} [options] - Platform and home seams
 * @returns {Object|null} `{ kind, label, file, installed }`
 */
export const resolve_dispatcher_service = ( { platform = process.platform, home = homedir(), exists = existsSync } = {} ) => {

    if( platform === `linux` && exists( `/run/systemd/system` ) ) {
        const file = join( home, `.config`, `systemd`, `user`, `${ SYSTEMD_UNIT }.service` )
        return { kind: `systemd`, label: `${ SYSTEMD_UNIT }.service`, file, installed: exists( file ) }
    }
    if( platform === `darwin` ) {
        const file = join( home, `Library`, `LaunchAgents`, `${ LAUNCHD_LABEL }.plist` )
        return { kind: `launchd`, label: LAUNCHD_LABEL, file, installed: exists( file ) }
    }
    return null

}

const assert_command = command => {
    if( !command?.length || command.some( item => !isAbsolute( item ) ) ) throw new Error( `The web dispatcher requires absolute executable paths` )
}

/**
 * Render the systemd user unit.
 * @param {Object} options
 * @param {string[]} options.command - Absolute babysit command prefix
 * @param {Object} [options.environment={}] - Environment entries (auth checker allowlist)
 * @returns {string} Unit file
 */
export const render_dispatcher_unit = ( { command, environment = {} } ) => {

    assert_command( command )
    const launch = command.map( ( item, index ) => unit_quote( item, index > 0 ) ).join( ` ` )
    const env_lines = Object.entries( environment ).map( ( [ key, value ] ) => `Environment=${ unit_quote( `${ key }=${ value }` ) }` )

    // KillMode=process: stopping or restarting the dispatcher signals only its
    // own process, never sessions that a web launch started (GOTCHA 133)
    return `[Unit]
Description=Babysit web dispatcher (lifecycle requests from babysit-web)
After=network-online.target

[Service]
Type=simple
${ env_lines.join( `\n` ) }
ExecStart=${ launch } web serve
Restart=always
RestartSec=2
KillMode=process

[Install]
WantedBy=default.target
`

}

const xml_escape = value => String( value ).replace( /[<>&"]/g, char => ( { '<': `&lt;`, '>': `&gt;`, '&': `&amp;`, '"': `&quot;` }[ char ] ) )

/**
 * Render the launchd agent.
 * @param {Object} options
 * @param {string[]} options.command - Absolute babysit command prefix
 * @param {Object} [options.environment={}] - Environment entries
 * @param {string} options.log_path - Output file
 * @returns {string} Property list XML
 */
export const render_dispatcher_launch_agent = ( { command, environment = {}, log_path } ) => {

    assert_command( command )
    const strings = items => items.map( item => `        <string>${ xml_escape( item ) }</string>` ).join( `\n` )
    const env_entries = Object.entries( environment )
        .map( ( [ key, value ] ) => `        <key>${ xml_escape( key ) }</key>\n        <string>${ xml_escape( value ) }</string>` )
        .join( `\n` )

    // AbandonProcessGroup: launchd must not kill web-launched sessions when
    // the dispatcher exits or restarts
    return `<?xml version="1.0" encoding="UTF-8"?>
<!DOCTYPE plist PUBLIC "-//Apple//DTD PLIST 1.0//EN" "http://www.apple.com/DTDs/PropertyList-1.0.dtd">
<plist version="1.0">
<dict>
    <key>Label</key>
    <string>${ LAUNCHD_LABEL }</string>
    <key>ProgramArguments</key>
    <array>
${ strings( [ ...command, `web`, `serve` ] ) }
    </array>
    <key>EnvironmentVariables</key>
    <dict>
${ env_entries }
    </dict>
    <key>RunAtLoad</key>
    <true/>
    <key>KeepAlive</key>
    <true/>
    <key>AbandonProcessGroup</key>
    <true/>
    <key>StandardOutPath</key>
    <string>${ xml_escape( log_path ) }</string>
    <key>StandardErrorPath</key>
    <string>${ xml_escape( log_path ) }</string>
</dict>
</plist>
`

}

/**
 * Install or update the dispatcher service and (re)start it on the current binary.
 * @param {Object} [options] - Seams
 * @returns {Promise<string[]>} Lines to show the user
 */
export const install_dispatcher_service = async ( {
    service = resolve_dispatcher_service(),
    command = resolve_checker_command(),
    environment = checker_environment(),
    execute = run,
    write = writeFileSync,
    uid = process.getuid?.(),
    home = homedir(),
} = {} ) => {

    if( !service ) return [ `Web dispatcher: unsupported on this platform; run babysit web serve under your own supervisor.` ]

    mkdirSync( dirname( service.file ), { recursive: true } )

    if( service.kind === `systemd` ) {
        write( service.file, render_dispatcher_unit( { command, environment } ), { mode: 0o600 } )
        await execute( `systemctl`, [ `--user`, `daemon-reload` ] )
        await execute( `systemctl`, [ `--user`, `enable`, service.label ] )
        // restart, not start: an update must swap a running dispatcher onto the new binary
        await execute( `systemctl`, [ `--user`, `restart`, service.label ] )
        const lines = [ `Web dispatcher: enabled ${ service.label } (logs: journalctl --user -u ${ service.label })` ]

        // Without lingering the user manager, and the dispatcher, stop at logout
        try {
            await execute( `loginctl`, [ `enable-linger`, String( uid ) ] )
        } catch {
            lines.push( `Could not enable lingering; the dispatcher runs only while you are logged in. Try: sudo loginctl enable-linger ${ uid }` )
        }
        return lines
    }

    const log_path = join( home, `Library`, `Logs`, `babysit-web.log` )
    mkdirSync( dirname( log_path ), { recursive: true } )
    write( service.file, render_dispatcher_launch_agent( { command, environment, log_path } ), { mode: 0o600 } )
    await execute( `launchctl`, [ `bootout`, `gui/${ uid }`, service.file ] ).catch( () => {} )
    await execute( `launchctl`, [ `bootstrap`, `gui/${ uid }`, service.file ] )
    return [ `Web dispatcher: loaded ${ service.label } (logs: ${ log_path })` ]

}

/**
 * Stop and remove the dispatcher service. Web-launched sessions keep running.
 * @param {Object} [options] - Seams
 * @returns {Promise<string[]>} Lines to show the user
 */
export const remove_dispatcher_service = async ( {
    service = resolve_dispatcher_service(),
    execute = run,
    remove = path => rmSync( path, { force: true } ),
    uid = process.getuid?.(),
} = {} ) => {

    if( !service ) return [ `Web dispatcher: unsupported on this platform; nothing to remove.` ]

    if( service.kind === `systemd` ) await execute( `systemctl`, [ `--user`, `disable`, `--now`, service.label ] ).catch( () => {} )
    else await execute( `launchctl`, [ `bootout`, `gui/${ uid }`, service.file ] ).catch( () => {} )
    remove( service.file )
    if( service.kind === `systemd` ) await execute( `systemctl`, [ `--user`, `daemon-reload` ] ).catch( () => {} )

    return [ `Removed the web dispatcher (${ service.label }); web access and running sessions are unchanged.` ]

}

/**
 * Dispatcher state for `babysit config`.
 * @param {Object} [options] - Seams
 * @returns {Promise<string>} One line
 */
export const read_dispatcher_status = async ( { service = resolve_dispatcher_service(), execute = run } = {} ) => {

    if( !service ) return `unsupported on this platform (run babysit web serve yourself)`
    if( !service.installed ) return `not installed (babysit web init)`
    if( service.kind !== `systemd` ) return `installed (${ service.label })`

    try {
        const state = String( await execute( `systemctl`, [ `--user`, `is-active`, service.label ], {}, 3_000 ) ).trim()
        return `installed, ${ state } (${ service.label })`
    } catch {
        // is-active exits non-zero for inactive/failed; the bus may also be unreachable
        return `installed, not running (${ service.label })`
    }

}
