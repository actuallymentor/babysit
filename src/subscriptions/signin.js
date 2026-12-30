import { spawn } from 'node:child_process'
import { randomBytes } from 'node:crypto'
import { createInterface } from 'node:readline'

import { docker_command_prefix } from '../docker/run.js'
import { get_image_name } from '../docker/update.js'
import { get_agent } from '../agents/index.js'
import { log } from '../utils/log.js'
import { run } from '../utils/exec.js'

/*
 * Signing in to a subscription from the web. Each agent's own CLI does it, in
 * a throwaway container of the agent image: no CLI needed on the host, and the
 * host's own login and keyring are never touched. The person opens a link; the
 * CLI writes its login inside the container; Babysit copies it out.
 *
 *   codex        app-server's device login: link + code, then it finishes by itself
 *   antigravity  `agy login --no-browser`: link, then a code goes to stdin
 *   claude       `claude setup-token` needs a terminal: tmux, link, then a code
 */

// Codex's code lives 15 minutes; nothing is worth keeping open longer
const SIGNIN_TTL_MS = 15 * 60_000
const LINK_TIMEOUT_MS = 60_000
const FINISH_TIMEOUT_MS = 60_000
const PANE = `signin`

const wait = ms => new Promise( resolve => setTimeout( resolve, ms ) )

// Only pages of the provider itself are ever offered as a link
const LINKS = {
    codex: /^https:\/\/auth\.openai\.com\//,
    antigravity: /^https:\/\/accounts\.google\.com\//,
    claude: /^https:\/\/(claude\.ai|claude\.com|platform\.claude\.com|console\.anthropic\.com)\//,
}

/** The first link of the provider in some CLI output, or null. Pure. */
export const link_in = ( agent, text ) => ( text.match( /https:\/\/[^\s"'<>]+/g ) || [] ).find( url => LINKS[ agent ].test( url ) ) || null

/** The setup-token `claude setup-token` printed, or null. Pure. */
export const token_in = pane => pane.match( /\bsk-ant-oat\d+-[\w-]{20,}/ )?.[ 0 ] || null

const with_deadline = ( promise, ms, message ) => {
    let timer
    return Promise.race( [ promise, new Promise( ( _, reject ) => timer = setTimeout( () => reject( new Error( message ) ), ms ) ) ] ).finally( () => clearTimeout( timer ) )
}

const docker = ( args, options = {}, timeout_ms = 60_000 ) => {
    const [ command, ...prefix ] = docker_command_prefix()
    return run( command, [ ...prefix, ...args ], options, timeout_ms )
}

const docker_stream = args => {
    const [ command, ...prefix ] = docker_command_prefix()
    const child = spawn( command, [ ...prefix, ...args ], { stdio: [ `pipe`, `pipe`, `pipe` ] } )
    child.stdin.on( `error`, () => {} )
    // `close` follows, which ends the sign-in
    child.on( `error`, error => log.debug( `Sign-in command failed: ${ error.message }` ) )
    return child
}

const read_login = ( container, agent ) => docker( [ `exec`, `-u`, `node`, container, `cat`, get_agent( agent ).container_paths.creds ] )

/*
 * One flow per agent: `( container ) → { link, finish }`. `link` resolves to
 * `{ url, code }`. `finish` resolves to the login's text: right away waiting by
 * itself (Codex), or as a function of the pasted code.
 */
const FLOWS = {

    codex: container => {

        const child = docker_stream( [ `exec`, `-i`, `-u`, `node`, container, `codex`, `-c`, `cli_auth_credentials_store="file"`, `app-server` ] )
        const send = message => child.stdin.write( `${ JSON.stringify( message ) }\n` )
        // Unread output would block it
        child.stderr.resume()
        const waiting = new Map()
        const gone = new Promise( ( _, reject ) => child.on( `close`, () => reject( new Error( `Codex stopped before the sign-in finished` ) ) ) )
        gone.catch( () => {} )

        const heard = key => Promise.race( [ gone, new Promise( resolve => waiting.set( key, resolve ) ) ] )
        createInterface( { input: child.stdout } ).on( `line`, line => {
            try {
                const message = JSON.parse( line )
                waiting.get( message.method || message.id )?.( message )
            } catch {
                // Not a message
            }
        } )

        const finished = heard( `account/login/completed` )
        const link = async () => {
            const ready = heard( 1 )
            send( { id: 1, method: `initialize`, params: { clientInfo: { name: `babysit`, title: `Babysit`, version: `1` } } } )
            await ready
            const answer = heard( 2 )
            send( { method: `initialized` } )
            send( { id: 2, method: `account/login/start`, params: { type: `chatgptDeviceCode` } } )
            const { result, error } = await answer
            if( error ) throw new Error( `Codex: ${ error.message }` )
            return { url: result.verificationUrl, code: result.userCode }
        }
        const finish = finished.then( ( { params } ) => {
            if( !params.success ) throw new Error( params.error || `ChatGPT did not accept the sign-in` )
            return read_login( container, `codex` )
        } )
        finish.catch( () => {} )
        return { link: link(), finish }

    },

    antigravity: container => {

        const child = docker_stream( [ `exec`, `-i`, `-u`, `node`, container, `agy`, `login`, `--no-browser` ] )
        let output = ``
        const closed = new Promise( resolve => child.on( `close`, resolve ) )
        const link = new Promise( ( resolve, reject ) => {
            const listen = chunk => {
                output += chunk
                // A chunk can end inside the link: it is whole once a line follows
                const url = link_in( `antigravity`, output.slice( 0, output.lastIndexOf( `\n` ) + 1 ) )
                if( url ) resolve( { url, code: null } )
            }
            child.stdout.on( `data`, listen )
            child.stderr.on( `data`, listen )
            closed.then( () => reject( new Error( `Antigravity stopped before it showed a link` ) ) )
        } )
        const finish = async code => {
            child.stdin.end( `${ code }\n` )
            const status = await closed
            if( status !== 0 ) throw new Error( `Google did not accept that code; start again for a new link` )
            return read_login( container, `antigravity` )
        }
        return { link, finish }

    },

    claude: container => {

        const tmux = ( ...args ) => docker( [ `exec`, `-u`, `node`, container, `tmux`, ...args ] )
        const pane = () => tmux( `capture-pane`, `-t`, PANE, `-pJ` ).catch( () => `` )
        const until = async ( read, deadline = Date.now() + FINISH_TIMEOUT_MS ) => {
            while( Date.now() < deadline ) {
                const found = read( await pane() )
                if( found ) return found
                await wait( 500 )
            }
            return null
        }

        // Wide enough that neither the link nor the token wraps; no browser to open in here
        const link = tmux( `new-session`, `-d`, `-s`, PANE, `-x`, `1000`, `-y`, `60`, `-e`, `BROWSER=true`, `claude setup-token`,
            // The token stays on screen when Claude exits right after printing it
            `;`, `set-option`, `-t`, PANE, `remain-on-exit`, `on` )
            .then( () => until( text => /Paste code/i.test( text ) && link_in( `claude`, text ) ) )
            .then( url => {
                if( !url ) throw new Error( `Claude did not show a sign-in link` )
                return { url, code: null }
            } )
        const finish = async code => {
            // Through stdin: arguments show up in process lists
            await docker( [ `exec`, `-i`, `-u`, `node`, container, `tmux`, `load-buffer`, `-` ], { input: code } )
            await tmux( `paste-buffer`, `-d`, `-t`, PANE )
            await tmux( `send-keys`, `-t`, PANE, `Enter` )
            const outcome = await until( text => token_in( text ) || /OAuth error|Invalid code/i.test( text ) && `refused` )
            if( !outcome || outcome === `refused` ) throw new Error( `Claude did not accept that code; start again for a new link` )
            return outcome
        }
        return { link, finish }

    },

}

/**
 * The sign-ins under way. One per agent and name; a new one replaces it.
 * @param {Object} options
 * @param {Function} options.save - `( agent, name, login ) → Promise`: checks and stores what the CLI wrote
 * @param {Function} [options.allow] - `( agent, name )`: throws when that name can't be taken
 * @param {Object} [options.flows] - Test seam
 * @param {Function} [options.start_container] - Test seam: `( name ) → Promise`
 * @param {Function} [options.stop_container] - Test seam: `( name ) → Promise`
 * @returns {{ start: Function, code: Function, check: Function, cancel: Function }}
 */
export const create_signins = ( {
    save,
    allow = () => {},
    flows = FLOWS,
    // --rm and a sleeping main process: gone by itself after the TTL, also when this process dies
    start_container = name => docker( [ `run`, `-d`, `--rm`, `--name`, name, `--entrypoint`, `sleep`, get_image_name(), String( SIGNIN_TTL_MS / 1000 ) ], {}, 180_000 ),
    stop_container = name => docker( [ `rm`, `-f`, name ] ).catch( error => log.debug( `Sign-in container not removed: ${ error.message }` ) ),
} ) => {

    const signins = new Map()

    // A finished one is kept until its TTL, so a late check still hears how it ended
    const settle = ( signin, state, message ) => {
        if( signin.state !== `waiting` ) return
        Object.assign( signin, { state, message } )
        stop_container( signin.container )
    }

    const complete = async ( signin, login ) => {
        try {
            const text = await login
            if( signin.state !== `waiting` ) return
            await save( signin.agent, signin.name, text )
            settle( signin, `done`, `Added ${ signin.name }` )
        } catch ( error ) {
            settle( signin, `failed`, error.message )
        }
    }

    const find = id => {
        const signin = signins.get( id )
        if( !signin ) throw new Error( `That sign-in is gone; start again` )
        return signin
    }

    return {

        /** Start one; resolves with the link to open. */
        async start( { agent, name } ) {

            allow( agent, name )

            for( const other of signins.values() ) if( other.agent === agent && other.name === name ) settle( other, `failed`, `Replaced by a newer sign-in` )

            const id = randomBytes( 8 ).toString( `hex` )
            const signin = { id, agent, name, container: `babysit-signin-${ id }`, state: `waiting`, message: `` }
            signins.set( id, signin )
            setTimeout( () => {
                settle( signin, `failed`, `The sign-in took too long; start again` )
                signins.delete( id )
            }, SIGNIN_TTL_MS ).unref?.()

            try {
                await start_container( signin.container )
                // Cancelled while it started: only now is there something to stop
                if( signin.state !== `waiting` ) {
                    stop_container( signin.container )
                    throw new Error( signin.message )
                }
                const flow = flows[ agent ]( signin.container )
                const { url, code } = await with_deadline( flow.link, LINK_TIMEOUT_MS, `The sign-in link did not come; try again` )
                if( !LINKS[ agent ].test( url ) ) throw new Error( `Unexpected sign-in link` )
                signin.finish = flow.finish
                // Codex finishes by itself once the code is typed on ChatGPT's page
                if( typeof flow.finish !== `function` ) complete( signin, flow.finish )
                return { id, url, code: code || null, needs_code: typeof flow.finish === `function` }
            } catch ( error ) {
                settle( signin, `failed`, error.message )
                throw error
            }

        },

        /** Hand over the code the provider's page showed; resolves once the login is saved. */
        async code( { id, code } ) {
            const signin = find( id )
            if( signin.state !== `waiting` ) throw new Error( signin.message )
            if( typeof signin.finish !== `function` || signin.sent ) throw new Error( `This sign-in takes no code now` )
            signin.sent = true
            await complete( signin, with_deadline( signin.finish( code ), FINISH_TIMEOUT_MS + 10_000, `No answer after that code; start again` ) )
            if( signin.state !== `done` ) throw new Error( signin.message )
            return { message: signin.message, ref: { state: signin.state, message: signin.message } }
        },

        /** How one is doing: waiting, done or failed. */
        check: ( { id } ) => {
            const { state, message } = find( id )
            return { state, message }
        },

        /** The same, held until it is over or `ms` passed: each answer costs a receipt. */
        async settled( { id }, ms = 25_000 ) {
            const signin = find( id )
            const until = Date.now() + ms
            while( signin.state === `waiting` && Date.now() < until ) await wait( 500 )
            return { state: signin.state, message: signin.message }
        },

        /** Give up; the container goes at once. */
        cancel: ( { id } ) => {
            if( signins.has( id ) ) settle( signins.get( id ), `failed`, `Cancelled` )
        },

    }

}
