#!/usr/bin/env node

import { existsSync, mkdirSync, readFileSync, readdirSync, realpathSync, rmSync, symlinkSync, writeFileSync } from 'fs'
import { mkdtemp } from 'fs/promises'
import { tmpdir } from 'os'
import { dirname, join, resolve } from 'path'
import { fileURLToPath } from 'url'
import { spawn } from 'child_process'
import { AsyncLocalStorage } from 'async_hooks'
import { format } from 'util'

import { SUPPORTED_AGENTS } from '../../src/agents/index.js'
import { ensure_chrome_seccomp_profile } from '../../src/docker/chrome-seccomp.js'

const repo_root = resolve( fileURLToPath( new URL( `../../`, import.meta.url ) ) )
const run_id = `babysit-e2e-${ Date.now() }-${ Math.random().toString( 16 ).slice( 2, 8 ) }`
const tmux_socket = run_id
const base_image = process.env.BABYSIT_E2E_BASE_IMAGE || `babysit:e2e-base`
const fake_image = process.env.BABYSIT_E2E_FAKE_IMAGE || `babysit:e2e-fake`
const root = await mkdtemp( join( repo_root, `.babysit-e2e-${ run_id }-` ) )
const state_root = await mkdtemp( join( tmpdir(), `${ run_id }-` ) )
const browser_seccomp_profile = ensure_chrome_seccomp_profile( {
    path: join( state_root, `chrome-seccomp.json` ),
} )
const compiled_cli = join( state_root, `babysit` )
const docker_without_sudo = await command_ok( `docker`, [ `info` ] )
const docker_with_sudo = docker_without_sudo ? false : await command_ok( `sudo`, [ `docker`, `info` ] )
const use_sudo_docker = !docker_without_sudo && docker_with_sudo

const host_bin = join( state_root, `bin` )
mkdirSync( host_bin, { recursive: true } )

for( const agent of SUPPORTED_AGENTS ) {
    symlinkSync( join( repo_root, `tests/e2e/assets/fake-agent.mjs` ), join( host_bin, agent === `antigravity` ? `agy` : agent ) )
}

/*
 * Lanes: cases run concurrently, so each gets its own HOME, Babysit state,
 * workspaces and TMPDIR (latest_session() and the orphan checks read them).
 * Docker, tmux and the compiled CLI stay shared. Code inside a case finds its
 * lane through AsyncLocalStorage, so helpers need no extra parameter.
 */
const lane_store = new AsyncLocalStorage()
const lanes = []

const make_lane = name => {

    const state_dir = join( state_root, `lanes`, name )
    const work_dir = join( root, `lanes`, name )
    const lane = {
        name,
        output: [],
        home: join( state_dir, `home` ),
        babysit_home: join( state_dir, `custom state` ),
        workspaces_root: join( work_dir, `workspaces` ),
        workspace_tmp: join( work_dir, `tmp` ),
    }

    mkdirSync( lane.workspaces_root, { recursive: true } )
    mkdirSync( lane.workspace_tmp, { recursive: true } )
    mkdirSync( join( lane.home, `.claude` ), { recursive: true } )
    mkdirSync( join( lane.home, `.codex` ), { recursive: true } )
    mkdirSync( join( lane.home, `.gemini/antigravity-cli` ), { recursive: true } )
    mkdirSync( join( lane.home, `.local/share/opencode` ), { recursive: true } )
    writeFileSync( join( lane.home, `.claude/.credentials.json` ), JSON.stringify( { refresh_token: `e2e-claude-token` } ) )
    writeFileSync( join( lane.home, `.codex/auth.json` ), JSON.stringify( { refresh_token: `e2e-original-token` } ) )
    writeFileSync( join( lane.home, `.gemini/antigravity-cli/antigravity-oauth-token` ), JSON.stringify( { refresh_token: `e2e-antigravity-token` } ) )
    writeFileSync( join( lane.home, `.local/share/opencode/auth.json` ), JSON.stringify( { refresh_token: `e2e-opencode-token` } ) )

    lanes.push( lane )
    return lane

}

const main_lane = make_lane( `main` )
const lane = () => lane_store.getStore() ?? main_lane

// Inside a case, console output is buffered per lane and flushed when the case ends
for( const method of [ `log`, `warn` ] ) {
    const original = console[ method ].bind( console )
    console[ method ] = ( ...args ) => {
        const store = lane_store.getStore()
        if( store ) store.output.push( format( ...args ) )
        else original( ...args )
    }
}

const docker = async ( args, options = {} ) => {
    if( use_sudo_docker ) return run( `sudo`, [ `docker`, ...args ], options )
    return run( `docker`, args, options )
}

const tmux = ( args, options = {} ) => run( `tmux`, [ `-L`, tmux_socket, ...args ], options )

const e2e_env = () => {
    // The test image has no host profile. Do not inherit an enclosing
    // Babysit session's carried host path: it is intentionally unreadable in
    // this synthetic HOME, which correctly disables production auth caching
    // but would make every E2E launch repeat all four verified probes.
    const host_env = { ...process.env }
    delete host_env.BABYSIT_HOST_BABYSITRC
    const env = {
        ...host_env,
        HOME: lane().home,
        // Claude runs on a setup-token only; a fake one satisfies the launch gate
        CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat01-e2e-fake-token`,
        BABYSIT_HOME: lane().babysit_home,
        TMPDIR: lane().workspace_tmp,
        CODEX_HOME: join( lane().home, `.codex` ),
        PATH: `${ host_bin }:${ process.env.PATH }`,
        AGENT_AUTONOMY_MODE: `yolo`,
        BABYSIT_TMUX_SOCKET: tmux_socket,
        BABYSIT_DOCKER_IMAGE: fake_image,
        BABYSIT_E2E_RUN_ID: run_id,
        BABYSIT_E2E_SIBLING_IMAGE: fake_image,
        // Launch failures include captured output; preserve probe diagnostics
        // there so CI reports the failing protocol instead of just "failed".
        LOG_LEVEL: process.env.LOG_LEVEL || `debug`,
    }

    if( use_sudo_docker ) env.BABYSIT_DOCKER_USE_SUDO = `1`

    return env
}

/**
 * Run a command and capture its output.
 * @param {string} cmd - Executable
 * @param {string[]} [args=[]] - Arguments
 * @param {Object} [options={}] - Spawn options
 * @param {number} [options.timeout_ms=120000] - Timeout
 * @returns {Promise<{ stdout: string, stderr: string }>}
 */
async function run( cmd, args = [], options = {} ) {

    const { timeout_ms = 120_000, ...spawn_options } = options

    return new Promise( ( resolve_run, reject_run ) => {

        const child = spawn( cmd, args, {
            cwd: repo_root,
            env: process.env,
            stdio: [ `ignore`, `pipe`, `pipe` ],
            ...spawn_options,
        } )

        let stdout = ``
        let stderr = ``
        const timer = setTimeout( () => {
            child.kill( `SIGTERM` )
            reject_run( new Error( [
                `Timed out after ${ timeout_ms }ms: ${ [ cmd, ...args ].join( ` ` ) }`,
                `STDOUT:`,
                stdout,
                `STDERR:`,
                stderr,
            ].join( `\n` ) ) )
        }, timeout_ms )

        child.stdout.on( `data`, chunk => stdout += chunk.toString() )
        child.stderr.on( `data`, chunk => stderr += chunk.toString() )
        child.on( `error`, error => {
            clearTimeout( timer )
            reject_run( error )
        } )
        child.on( `close`, code => {
            clearTimeout( timer )
            if( code === 0 ) return resolve_run( { stdout, stderr } )

            const command = [ cmd, ...args ].join( ` ` )
            reject_run( new Error( `${ command } exited ${ code }\nSTDOUT:\n${ stdout }\nSTDERR:\n${ stderr }` ) )
        } )

    } )

}

/**
 * Check whether a command succeeds.
 * @param {string} cmd - Executable
 * @param {string[]} args - Arguments
 * @returns {Promise<boolean>}
 */
async function command_ok( cmd, args ) {

    try {
        await run( cmd, args, { timeout_ms: 20_000 } )
        return true
    } catch {
        return false
    }

}

/**
 * Wait until a predicate succeeds.
 * @param {string} label - Failure label
 * @param {Function} predicate - Predicate returning truthy on success
 * @param {number} [timeout_ms=30000] - Timeout
 * @returns {Promise<*>}
 */
async function wait_until( label, predicate, timeout_ms = 30_000 ) {

    const deadline = Date.now() + timeout_ms

    while( Date.now() < deadline ) {
        const value = await predicate()
        if( value ) return value
        await new Promise( resolve_wait => setTimeout( resolve_wait, 250 ) )
    }

    throw new Error( `Timed out waiting for ${ label }` )

}

const ensure = ( condition, message ) => {
    if( !condition ) throw new Error( message )
}

const count_occurrences = ( content, needle ) => content.split( needle ).length - 1

const write_file = ( path, content ) => {
    mkdirSync( dirname( path ), { recursive: true } )
    writeFileSync( path, content )
}

const make_workspace = ( name, yaml, files = {} ) => {
    const workspace = join( lane().workspaces_root, name )
    mkdirSync( workspace, { recursive: true } )
    write_file( join( workspace, `babysit.yaml` ), yaml )

    for( const [ relative_path, content ] of Object.entries( files ) ) {
        write_file( join( workspace, relative_path ), content )
    }

    return workspace

}

const latest_session = () => {
    const sessions_dir = join( lane().babysit_home, `sessions` )
    const files = existsSync( sessions_dir )
        ? readdirSync( sessions_dir ).filter( file => file.endsWith( `.json` ) )
        : []

    ensure( files.length > 0, `No Babysit session metadata was written` )

    const sessions = files.map( file => JSON.parse( readFileSync( join( sessions_dir, file ), `utf8` ) ) )
    return sessions.sort( ( a, b ) => String( b.started_at ).localeCompare( String( a.started_at ) ) )[0]
}

const capture = async ( session ) => {
    const { stdout } = await tmux( [ `capture-pane`, `-t`, session.tmux_session, `-p`, `-S`, `-1000` ] )
    return stdout
}

const launch_babysit_command = async ( workspace, args, timeout_ms = 360_000, extra_env = {} ) => {

    // In a non-TTY test process, Babysit's foreground tmux attach exits
    // immediately after cmd_start has saved session metadata. The E2E harness
    // intentionally uses that metadata to keep driving the detached tmux pane.
    const launch_result = await run( compiled_cli, args, {
        cwd: workspace,
        env: { ...e2e_env(), ...extra_env },
        timeout_ms,
    } )

    const session = latest_session()
    await wait_until( `tmux session ${ session.tmux_session }`, async () => {
        try {
            await tmux( [ `has-session`, `-t`, session.tmux_session ] )
            return true
        } catch {
            return false
        }
    }, 10_000 )

    // Tmux exists before the fixture composer accepts input. Each replacement
    // has a fresh pane, so this cannot reuse a previous launch's marker file.
    await wait_until( `agent composer ${ session.tmux_session }`, async () =>
        ( await capture( session ) ).includes( `FAKE_AGENT_READY` )
    )

    return {
        ...session,
        launch_stdout: launch_result.stdout,
        launch_stderr: launch_result.stderr,
    }
}

const launch_agent = async ( workspace, agent, args, timeout_ms = 360_000 ) => launch_babysit_command(
    workspace,
    [ agent, ...args ],
    timeout_ms
)

const launch_babysit = async ( workspace, args, timeout_ms = 360_000 ) =>
    launch_agent( workspace, `codex`, args, timeout_ms )

const send_text = async ( session, text ) => {
    const buffer_name = `babysit-e2e-${ process.pid }-${ Date.now() }-${ Math.random().toString( 36 ).slice( 2 ) }`

    await tmux( [ `set-buffer`, `-b`, buffer_name, text ] )
    await tmux( [ `paste-buffer`, `-pr`, `-d`, `-b`, buffer_name, `-t`, session.tmux_session ] )
    await tmux( [ `send-keys`, `-t`, session.tmux_session, `Enter` ] )
}

const stop_session = async ( session ) => {
    if( !session ) return

    const started_at = Date.now()

    try {
        await send_text( session, `BABYSIT_E2E_EXIT` )
        await wait_until( `session ${ session.tmux_session } to stop`, async () => {
            try {
                await tmux( [ `has-session`, `-t`, session.tmux_session ] )
                return false
            } catch {
                return true
            }
        }, 5_000 )
    } catch ( error ) {
        await tmux( [ `kill-session`, `-t`, session.tmux_session ] ).catch( () => null )
        throw error
    }

    const elapsed_ms = Date.now() - started_at
    console.log( `Natural close: ${ session.agent } ${ elapsed_ms }ms` )
}

const assert_no_orphans = async () => {
    await wait_until( `E2E Docker container cleanup`, async () => {
        const { stdout } = await docker( [
            `ps`, `-aq`,
            `--filter`, `label=babysit.e2e_run=${ run_id }`,
        ] )
        return stdout.trim() === ``
    }, 180_000 )

    // Every lane's state, not just one: a leak in any case fails the run
    for( const { name, babysit_home, workspace_tmp } of lanes ) {

        const recovery_dir = join( babysit_home, `credential-recovery` )
        const recovery_markers = existsSync( recovery_dir )
            ? readdirSync( recovery_dir ).filter( file => file.endsWith( `.json` ) )
            : []
        const private_credentials = readdirSync( workspace_tmp )
            .filter( file => file.startsWith( `babysit-creds-` ) )

        ensure( recovery_markers.length === 0, `E2E left credential recovery markers behind (${ name })` )
        ensure( private_credentials.length === 0, `E2E left private credential sync directories behind (${ name })` )

        const state_dir = join( babysit_home, `credential-sync` )
        const sync_states = existsSync( state_dir ) ? readdirSync( state_dir ).filter( file => file.endsWith( `.json` ) ) : []
        ensure( sync_states.length === 0, `E2E left durable credential sync states behind (${ name })` )

    }
}

// Images come from images.js. test:all builds them once up front and sets
// BABYSIT_E2E_SKIP_BUILD so `e2e`, `close` and `slice` can start together.
const build_images = async () => {
    if( process.env.BABYSIT_E2E_SKIP_BUILD === `1` ) return console.log( `Using prebuilt ${ base_image } and ${ fake_image }` )
    const { stdout } = await run( `node`, [ join( repo_root, `tests/e2e/images.js` ) ], { timeout_ms: 1_200_000 } )
    console.log( stdout )
}

const run_fresh_shared_caches = async () => {
    const paths = [ `/home/node/.npm`, `/home/node/.npm-global`, `/home/node/.cache` ]
    const volumes = paths.map( ( _, index ) => `${ run_id }-cache-${ index }` )
    const containers = [ 0, 1, 2, 3 ].map( index => `${ run_id }-cache-probe-${ index }` )
    const owner_container = `${ run_id }-cache-owner`
    const persisted_container = `${ run_id }-cache-persisted`
    const mounts = paths.flatMap( ( path, index ) => [ `-v`, `${ volumes[index] }:${ path }:nocopy` ] )

    try {
        // First launch starts all auth probes together. Empty volumes must
        // neither race during copy-up nor remain root-owned at the default UID.
        const results = await Promise.allSettled( containers.map( ( name, index ) => docker( [
            `run`, `--rm`, `--name`, name, ...mounts, base_image, `sh`, `-ec`,
            `test "$(id -u)" = 1000; ${ paths.map( path =>
                `test "$(stat -c %u ${ path })" = 1000; touch ${ path }/probe-${ index }`
            ).join( `; ` ) }`,
        ] ) ) )
        for( const result of results ) {
            if( result.status === `rejected` ) throw result.reason
        }
        console.log( `PASS four concurrent first-launch probes share writable cache volumes at UID 1000` )

        // An unmounted auth probe uses UID 1000 even while a host-UID session
        // owns these same populated volumes. It must preserve that ownership.
        await docker( [
            `run`, `--rm`, `--name`, owner_container, ...mounts,
            `--entrypoint`, `chown`, base_image, `1001:1001`, ...paths,
        ] )
        await docker( [
            `run`, `--rm`, `--name`, persisted_container, ...mounts, base_image, `sh`, `-ec`,
            `test "$(id -u)" = 1000; ${ paths.map( path =>
                `test "$(stat -c %u ${ path })" = 1001; test -f ${ path }/probe-0`
            ).join( `; ` ) }`,
        ] )
        console.log( `PASS auth probes preserve populated cache ownership from a host-UID session` )
    } finally {
        await docker( [ `rm`, `-f`, ...containers, owner_container, persisted_container ] ).catch( () => null )
        await docker( [ `volume`, `rm`, ...volumes ] ).catch( error => {
            console.warn( `Could not remove E2E cache volumes: ${ error.message }` )
        } )
    }
}

const run_puppeteer_browser = async () => {
    const browser_script = `
        import { execFileSync } from 'child_process'
        import { statSync } from 'fs'
        import puppeteer from 'puppeteer'

        const pdf_path = '/tmp/babysit-e2e.pdf'
        const preview_path = '/tmp/babysit-e2e-preview'
        const browser = await puppeteer.launch()
        let result

        try {
            const page = await browser.newPage()
            await page.setContent( '<button>Browse</button><output>idle</output><script>document.querySelector("button").addEventListener("click", () => document.querySelector("output").textContent = "clicked")</script>' )
            await page.click( 'button' )
            result = await page.$eval( 'output', element => element.textContent )
            await page.pdf( { path: pdf_path, format: 'A4' } )
        } finally {
            await browser.close()
        }

        const metadata = execFileSync( 'pdfinfo', [ pdf_path ], { encoding: 'utf8' } )
        const text = execFileSync( 'pdftotext', [ pdf_path, '-' ], { encoding: 'utf8' } )
        execFileSync( 'pdftoppm', [ '-f', '1', '-singlefile', '-png', pdf_path, preview_path ] )
        execFileSync( 'qpdf', [ '--check', pdf_path ] )

        if( !metadata.includes( 'Pages:' ) ) throw new Error( 'pdfinfo returned no page count' )
        if( !text.includes( 'Browse' ) ) throw new Error( 'pdftotext returned no page text' )
        if( statSync( \`\${ preview_path }.png\` ).size === 0 ) throw new Error( 'pdftoppm returned an empty preview' )

        console.log( \`PUPPETEER_E2E_\${ result }\` )
        console.log( 'POPPLER_E2E_pdf' )
        console.log( 'QPDF_E2E_pdf' )
    `
    const { stdout } = await docker( [
        `run`, `--rm`, `--init`, `--shm-size=1g`,
        `--security-opt`, `seccomp=${ browser_seccomp_profile }`,
        `--entrypoint`, `gosu`,
        base_image,
        `node`, `node`, `--input-type=module`, `-e`, browser_script,
    ], { timeout_ms: 120_000 } )

    ensure( stdout.includes( `PUPPETEER_E2E_clicked` ), `Puppeteer did not drive bundled Chrome` )
    ensure( stdout.includes( `POPPLER_E2E_pdf` ), `Poppler did not inspect the browser-generated PDF` )
    ensure( stdout.includes( `QPDF_E2E_pdf` ), `qpdf did not validate the browser-generated PDF` )
}

const run_agent_tooling = async () => {
    const tooling_script = `
        set -eu
        test "$(id -u)" -ne 0

        tooling_tmp=$(mktemp -d)
        trap 'rm -rf "$tooling_tmp"' EXIT
        cd "$tooling_tmp"

        mkdir pkgconfig
        printf '%s\\n' \
            'Name: babysit-smoke' \
            'Description: Babysit pkgconf smoke test' \
            'Version: 1.2.3' \
            > pkgconfig/babysit-smoke.pc
        export PKG_CONFIG_PATH="$tooling_tmp/pkgconfig"
        test "$(pkgconf --modversion babysit-smoke)" = '1.2.3'
        test "$(pkg-config --modversion babysit-smoke)" = '1.2.3'

        test -n "$(pstree -p $$)"
        test "$(printf 'SOCAT_OK\\n' | socat - EXEC:/bin/cat)" = 'SOCAT_OK'

        acl_file=/dev/shm/babysit-agent-tooling-acl-$$
        touch "$acl_file"
        setfacl -m u:root:r-- "$acl_file"
        getfacl -cp "$acl_file" | grep -Fx 'user:root:r--'
        rm "$acl_file"

        touch watch.txt
        inotifywait -t 5 -e close_write --format '%e' watch.txt \
            > inotify.event 2> inotify.ready &
        inotify_pid=$!
        for attempt in {1..50}; do
            grep -Fq 'Watches established.' inotify.ready && break
            kill -0 "$inotify_pid" 2> /dev/null || break
            sleep 0.1
        done
        grep -Fq 'Watches established.' inotify.ready
        printf x >> watch.txt
        wait "$inotify_pid"
        grep -Fq 'CLOSE_WRITE' inotify.event

        touch entr-watch.txt
        entr_marker="$tooling_tmp/entr.marker"
        printf '%s\\n' "$tooling_tmp/entr-watch.txt" \
        | entr -n sh -c 'printf x >> "$1"' babysit-entr "$entr_marker" &
        entr_pid=$!
        for attempt in {1..50}; do
            test -s "$entr_marker" && break
            kill -0 "$entr_pid" 2> /dev/null || break
            sleep 0.1
        done
        test -s "$entr_marker"
        printf x >> entr-watch.txt
        for attempt in {1..50}; do
            test "$(wc -c < "$entr_marker")" -ge 2 && break
            kill -0 "$entr_pid" 2> /dev/null || break
            sleep 0.1
        done
        test "$(wc -c < "$entr_marker")" -ge 2
        kill "$entr_pid"
        wait "$entr_pid" || true

        unformatted='if true;then echo ok;fi'
        formatted=$(printf '%s\\n' "$unformatted" | shfmt)
        test "$formatted" != "$unformatted"
        test "$formatted" = "$(printf '%s\\n' "$formatted" | shfmt)"

        mkdir filter-repo
        cd filter-repo
        git init -q
        git config user.name 'Babysit E2E'
        git config user.email 'babysit-e2e@example.invalid'
        printf keep > keep.txt
        printf secret > secret.txt
        git add keep.txt secret.txt
        git commit -qm seed
        git filter-repo --force --path secret.txt --invert-paths
        test -f keep.txt
        test ! -e secret.txt
        if git rev-list --objects --all | grep -Fq secret.txt; then exit 1; fi
        cd ..

        printf '%s\\n' 'static int smoke(void) { return 0; }' > source.c
        ctags --options=NONE --output-format=json -f - source.c \
        | jq -e 'select(.name == "smoke")' > /dev/null
        ctags --version | grep -F 'Universal Ctags' > /dev/null

        printf 'AGENT_TOOLING_E2E_ready\\n'
    `
    const { stdout } = await docker( [
        `run`, `--rm`, `--init`,
        base_image,
        `bash`, `-lc`, tooling_script,
    ], { timeout_ms: 120_000 } )

    ensure( stdout.includes( `AGENT_TOOLING_E2E_ready` ), `Bundled agent tooling smoke failed` )
}

const run_puppeteer_headful_browser = async () => {
    const browser_script = `
        import { execFileSync } from 'child_process'
        import puppeteer from 'puppeteer'

        if( process.getuid() === 0 ) throw new Error( 'Headful browser ran as root' )

        const display = execFileSync( 'xdpyinfo', [], { encoding: 'utf8' } )
        if( !/dimensions:\\s+1920x1080 pixels/.test( display ) ) {
            throw new Error( 'xdpyinfo returned the wrong display size' )
        }

        const browser = await puppeteer.launch( { headless: false } )
        try {
            const page = await browser.newPage()
            await page.setContent( '<button>Browse</button><output>idle</output><script>document.querySelector("button").addEventListener("click", () => document.querySelector("output").textContent = "clicked")</script>' )
            await page.click( 'button' )
            const result = await page.$eval( 'output', element => element.textContent )
            console.log( \`XVFB_E2E_\${ result }\` )
        } finally {
            await browser.close()
        }
    `
    const { stdout } = await docker( [
        `run`, `--rm`, `--init`, `--shm-size=1g`,
        `--security-opt`, `seccomp=${ browser_seccomp_profile }`,
        base_image,
        `xvfb-run`, `-a`,
        `--server-args=-screen 0 1920x1080x24 -nolisten tcp`,
        `node`, `--input-type=module`, `-e`, browser_script,
    ], { timeout_ms: 120_000 } )

    ensure( stdout.includes( `XVFB_E2E_clicked` ), `Xvfb did not drive headful bundled Chrome` )
}

const run_submit_parity_sessions = async () => {
    for( const agent of SUPPORTED_AGENTS ) {
        const marker = `BABYSIT_E2E_AUTO_PROMPT_${ agent.toUpperCase() }`
        const initial_prompt = `BABYSIT_E2E_INITIAL_PROMPT_${ agent.toUpperCase() }`
        const workspace = make_workspace( `submit-${ agent }`, `config:
    initial_prompt: "${ initial_prompt }"
babysit:
    - on: "FAKE_AGENT_READY"
      do: "${ marker }"
      timeout: 1
` )
        const session = await launch_agent( workspace, agent, [ `--yolo` ] )

        await wait_until(
            `${ agent } initial prompt marker`,
            () => existsSync( join( workspace, `e2e-initial-prompt.txt` ) )
        )
        await wait_until(
            `${ agent } auto prompt marker`,
            () => existsSync( join( workspace, `e2e-auto-prompt-${ agent }.txt` ) )
        )
        await wait_until(
            `${ agent } all credential marker`,
            () => existsSync( join( workspace, `e2e-all-creds-${ agent }.txt` ) )
        )
        ensure(
            readFileSync( join( workspace, `e2e-all-creds-${ agent }.txt` ), `utf8` ) === `ok`,
            `${ agent } session did not receive every agent credential file`
        )
        ensure(
            readFileSync( join( workspace, `e2e-initial-prompt.txt` ), `utf8` ) === initial_prompt,
            `${ agent } did not receive the exact initial prompt`
        )

        const agent_log = readFileSync( join( workspace, `e2e-fake-agent.log` ), `utf8` )
        ensure(
            count_occurrences( agent_log, `input ${ JSON.stringify( initial_prompt ) }` ) === 1,
            `${ agent } did not submit the initial prompt exactly once`
        )
        ensure(
            !agent_log.includes( `startup input ignored` ),
            `${ agent } sent input before the composer was ready`
        )
        await stop_session( session )
    }
}

const run_default_session = async () => {
    const workspace = make_workspace( `default`, `config:
    initial_prompt: "BABYSIT_E2E_INITIAL_PROMPT"
    idle_timeout_s: 2
    commands:
        marker_command: "hostname > e2e-monitor-command.tmp && mv e2e-monitor-command.tmp e2e-monitor-command.txt"
babysit:
    - on: "FAKE_AGENT_READY"
      do: marker_command
      timeout: 1
` )
    const log_path = join( workspace, `e2e.babysit.log` )
    const session = await launch_babysit( workspace, [ `--name`, `feature 1`, `--yolo`, `--docker`, `--log`, log_path ] )

    ensure( session.name === `feature 1`, `session metadata did not preserve --name` )
    const { stdout: status_label } = await tmux( [
        `show-options`, `-v`, `-t`, session.tmux_session, `@babysit_status_label`,
    ] )
    const { stdout: status_position } = await tmux( [
        `show-options`, `-v`, `-t`, session.tmux_session, `status-position`,
    ] )
    ensure(
        status_label.trim() === `feature 1 · workspaces/default · [yolo, docker]`,
        `tmux status bar has the wrong session identity: ${ status_label.trim() }`
    )
    ensure( status_position.trim() === `bottom`, `tmux status bar is not at the bottom` )
    ensure( !session.launch_stdout.includes( `Active babysit sessions:` ), `detach printed babysit list` )
    ensure( session.launch_stdout.includes( `Detached. Re-attach with:` ), `detach omitted the re-attach hint` )

    await wait_until( `initial prompt marker`, () => existsSync( join( workspace, `e2e-initial-prompt.txt` ) ) )
    await wait_until( `monitor command marker`, () => existsSync( join( workspace, `e2e-monitor-command.txt` ) ) )
    // A repo babysit.yaml command runs inside the session container, never on the host
    const { stdout: container_hostname } = await docker( [ `inspect`, `-f`, `{{.Config.Hostname}}`, session.container_id ] )
    ensure( readFileSync( join( workspace, `e2e-monitor-command.txt` ), `utf8` ).trim() === container_hostname.trim(), `repo command did not run in the session container` )

    await send_text( session, `BABYSIT_E2E_MANUAL_PROMPT` )
    await wait_until( `manual prompt marker`, () => existsSync( join( workspace, `e2e-manual-prompt.txt` ) ) )

    await send_text( session, `BABYSIT_E2E_DOCKER` )
    await wait_until( `sibling docker marker`, () => existsSync( join( workspace, `e2e-sibling.txt` ) ), 45_000 )

    await wait_until( `tmux log`, () => existsSync( log_path ) && readFileSync( log_path, `utf8` ).includes( `OpenAI Codex` ) )
    ensure( readFileSync( log_path, `utf8` ).includes( `Babysit session start:` ), `tmux log is missing the Babysit header` )

    await send_text( session, `BABYSIT_E2E_ROTATE_CREDS` )
    await send_text( session, `BABYSIT_E2E_EXIT` )
    await wait_until( `credential sync flush`, () => {
        const content = readFileSync( join( lane().home, `.codex/auth.json` ), `utf8` )
        return content.includes( `e2e-rotated-token` )
    }, 120_000 )

}

/*
 * Two Codex logins, the added one ranked first: a launch stages that one, its
 * token refresh comes back to its own file, and the conversation stays on it
 * after a pause while a new session moves on to this computer's own login.
 */
const run_subscriptions = async () => {

    const own_file = join( lane().home, `.codex/auth.json` )
    const added_file = join( lane().babysit_home, `logins/codex/work/auth.json` )
    const rank = paused => {
        mkdirSync( lane().babysit_home, { recursive: true } )
        writeFileSync( join( lane().babysit_home, `subscriptions.json` ), JSON.stringify( { version: 1, order: { codex: [ `work`, `default` ] }, paused: { codex: paused } } ) )
    }
    mkdirSync( dirname( added_file ), { recursive: true } )
    writeFileSync( added_file, JSON.stringify( { refresh_token: `e2e-work-token` } ) )
    rank( [] )

    const workspace = make_workspace( `subscriptions`, `babysit: []\n` )
    const auth_in = async session => ( await docker( [ `exec`, session.container_id, `cat`, `/home/node/.codex/auth.json` ] ) ).stdout
    const session = await launch_babysit( workspace, [ `--yolo` ] )
    ensure( session.logins?.codex === `work`, `the first ranked login was not recorded: ${ JSON.stringify( session.logins ) }` )
    ensure( ( await auth_in( session ) ).includes( `e2e-work-token` ), `the container did not get the added login` )
    await wait_until( `native session id`, () => latest_session().agent_session_id )

    await send_text( session, `BABYSIT_E2E_ROTATE_CREDS` )
    // The agent's exit flushes the sync at once; the periodic one is much later
    await send_text( session, `BABYSIT_E2E_EXIT` )
    await wait_until( `refresh back in the added login's file`, () => readFileSync( added_file, `utf8` ).includes( `e2e-rotated-token` ), 60_000 )
    ensure( readFileSync( own_file, `utf8` ).includes( `e2e-original-token` ), `the refresh reached this computer's own login` )

    // Paused: its conversation stays on it, a new session does not start on it
    rank( [ `work` ] )
    const resumed = await launch_babysit_command( workspace, [ `resume`, session.babysit_id ] )
    ensure( resumed.logins?.codex === `work`, `the resumed conversation changed login: ${ JSON.stringify( resumed.logins ) }` )
    await stop_session( resumed )

    const fresh = await launch_babysit( make_workspace( `subscriptions-new`, `babysit: []\n` ), [ `--yolo` ] )
    ensure( fresh.logins?.codex === `default`, `a new session started on a paused login: ${ JSON.stringify( fresh.logins ) }` )
    ensure( ( await auth_in( fresh ) ).includes( `e2e-original-token` ), `the new session did not get this computer's login` )
    await stop_session( fresh )

}

const run_directory_launch = async () => {
    const launch = ( agent, extra = `` ) => `launch:
    agent: ${ agent }
${ extra }    mode: regular
    yolo: true
    docker: false
    adb: false
    clone: false
    loop: false
    ignore_host_agents_md: false
    ports: []
    log: false
    args: []
config:
    initial_prompt: "BABYSIT_E2E_INITIAL_PROMPT"
`
    const workspace = make_workspace( `directory`, ``, {
        'sessions/alpha.yaml': launch( `codex` ),
        'sessions/beta.yml': launch( `claude`, `    name: beta session\n` ),
        'sessions/README.md': `not a config`,
    } )
    const sessions_dir = join( workspace, `sessions` )
    const live = () => readdirSync( join( lane().babysit_home, `sessions` ) )
        .filter( file => file.endsWith( `.json` ) )
        .map( file => JSON.parse( readFileSync( join( lane().babysit_home, `sessions`, file ), `utf8` ) ) )
        .filter( session => session.config_path?.startsWith( sessions_dir ) )
    const up = () => run( compiled_cli, [ `--config`, `sessions/`, `--yes` ], { cwd: workspace, env: e2e_env(), timeout_ms: 360_000 } )

    const first = await up()
    ensure( /start\s+alpha\.yaml\s+alpha\s+codex\s+--yolo/.test( first.stdout ), `overview is missing alpha:\n${ first.stdout }` )
    ensure( /start\s+beta\.yml\s+beta session\s+claude/.test( first.stdout ), `overview is missing beta:\n${ first.stdout }` )
    const started = live()
    ensure( started.length === 2, `directory launch started ${ started.length } sessions` )
    ensure( started.map( session => session.name ).sort().join( `,` ) === `alpha,beta session`, `directory launch names: ${ started.map( session => session.name ) }` )
    for( const session of started ) {
        await wait_until( `agent composer ${ session.name }`, async () => ( await capture( session ) ).includes( `FAKE_AGENT_READY` ) )
    }

    // Compose-style: a second run starts nothing while both are live
    const again = await up()
    ensure( again.stdout.includes( `Every session is already running.` ), `rerun did not report running sessions:\n${ again.stdout }` )
    ensure( live().length === 2, `rerun started a duplicate session` )

    // Stopping one lets only that file start again
    const alpha = started.find( session => session.name === `alpha` )
    await stop_session( alpha )
    const third = await up()
    ensure( /running\s+beta\.yml/.test( third.stdout ) && /start\s+alpha\.yaml/.test( third.stdout ), `restart overview is wrong:\n${ third.stdout }` )
    const restarted = live().filter( session => session.name === `alpha` && session.babysit_id !== alpha.babysit_id )
    ensure( restarted.length === 1, `stopped yaml was not started again` )

    for( const session of [ ...restarted, started.find( session => session.name === `beta session` ) ] ) {
        await wait_until( `agent composer ${ session.name }`, async () => ( await capture( session ) ).includes( `FAKE_AGENT_READY` ) )
        await stop_session( session )
    }
}

const run_resume_session = async () => {
    const workspace = make_workspace( `resume`, `config:
    initial_prompt: "BABYSIT_E2E_INITIAL_PROMPT"
babysit: []
` )
    const session = await launch_babysit( workspace, [ `--yolo` ] )

    await wait_until( `initial prompt marker`, () => existsSync( join( workspace, `e2e-initial-prompt.txt` ) ) )
    await wait_until( `captured native session id`, () => {
        const stored = latest_session()
        return stored.babysit_id === session.babysit_id && stored.agent_session_id
    } )

    const native_id = latest_session().agent_session_id
    await stop_session( session )

    const resumed = await launch_babysit_command( workspace, [ `resume`, session.babysit_id ] )
    const resume_args_path = join( workspace, `e2e-resume-args.txt` )
    await wait_until( `resume args marker`, () => existsSync( resume_args_path ) )

    const args = JSON.parse( readFileSync( resume_args_path, `utf8` ) )
    const log_content = readFileSync( join( workspace, `e2e-fake-agent.log` ), `utf8` )
    const initial_prompt_count = count_occurrences( log_content, `BABYSIT_E2E_INITIAL_PROMPT` )

    ensure( args.includes( `resume` ), `resumed Codex command did not include the resume subcommand` )
    ensure( args.includes( native_id ), `resumed Codex command did not use the captured native session id` )
    ensure( initial_prompt_count === 1, `resume should not receive the initial prompt again` )

    // Historical aliases attach to the current launch with either syntax.
    for( const command of [ [ `resume` ], [ `codex`, `resume` ] ] ) {
        const attached = await launch_babysit_command( workspace, [ ...command, session.babysit_id ] )
        ensure( attached.babysit_id === resumed.babysit_id, `historical resume created a duplicate live launch` )
    }

    await stop_session( resumed )
    const retried = await launch_babysit_command( workspace, [ `codex`, `resume`, session.babysit_id ] )
    ensure( retried.resumed_from === resumed.babysit_id, `historical resume did not retry the current launch` )
    ensure( retried.agent_session_id === native_id, `historical resume changed the native conversation` )
    await stop_session( retried )

}

const run_clone_session = async () => {
    // Copy mode: this scenario guards worktree relocation and dependency copies.
    const workspace = make_workspace( `clone`, `config:
    initial_prompt: "BABYSIT_E2E_CLONE_CHECK. Explicitly write the original marker requested by this test."
    isolate_dependencies: false
    clone:
        mode: copy
        exclude: []
babysit: []
`, {
        'e2e-original-sentinel.txt': `source`,
        'node_modules/copied-sentinel.txt': `copied dependency`,
    } )

    await run( `git`, [ `-C`, workspace, `init`, `-q` ] )
    await run( `git`, [ `-C`, workspace, `config`, `user.name`, `Babysit E2E` ] )
    await run( `git`, [ `-C`, workspace, `config`, `user.email`, `babysit-e2e@example.invalid` ] )
    await run( `git`, [ `-C`, workspace, `add`, `.` ] )
    await run( `git`, [ `-C`, workspace, `commit`, `-qm`, `seed` ] )

    const { stdout: original_branch_output } = await run(
        `git`, [ `-C`, workspace, `branch`, `--show-current` ]
    )
    const original_branch = original_branch_output.trim()
    const worktree_path = `.claude/worktrees/agent-clone-regression`
    await run( `git`, [ `-C`, workspace, `worktree`, `add`, `-b`, `agent-clone-regression`, worktree_path ] )
    const { stdout: worktree_head } = await run( `git`, [ `-C`, join( workspace, worktree_path ), `rev-parse`, `HEAD` ] )
    writeFileSync( join( workspace, worktree_path, `dirty.txt` ), `uncommitted agent work\n` )
    // Claude creates these links at the container path, then the host clones it.
    const worktree_metadata = join( workspace, `.git/worktrees/agent-clone-regression` )
    writeFileSync( join( workspace, worktree_path, `.git` ), `gitdir: /workspace/.git/worktrees/agent-clone-regression\n` )
    writeFileSync( join( worktree_metadata, `gitdir` ), `/workspace/${ worktree_path }/.git\n` )
    const source_git_args = [ `--git-dir`, worktree_metadata, `--work-tree`, join( workspace, worktree_path ) ]
    const session = await launch_babysit( workspace, [
        `--clone`, `--yes`, `--name`, `feature 1`, `--yolo`,
    ] )

    ensure( session.clone === true, `clone session metadata did not preserve clone mode` )
    ensure( session.original_pwd === workspace, `clone session metadata lost the original workspace` )
    ensure( session.clone_path !== workspace, `clone session reused the original workspace` )
    ensure( session.clone_path === join( lane().babysit_home, `clones`, session.clone_id ), `clone path is outside the configured clone root` )
    ensure( existsSync( join( session.clone_path, `node_modules/copied-sentinel.txt` ) ), `clone omitted node_modules` )
    const { stdout: status_label } = await tmux( [
        `show-options`, `-v`, `-t`, session.tmux_session, `@babysit_status_label`,
    ] )
    ensure(
        status_label.trim() === `feature 1 · workspaces/clone · [yolo, clone]`,
        `clone status bar did not use the original workspace: ${ status_label.trim() }`
    )

    await wait_until( `clone boundary marker`, () =>
        existsSync( join( session.clone_path, `e2e-clone-boundaries.json` ) )
    )
    const boundaries = JSON.parse(
        readFileSync( join( session.clone_path, `e2e-clone-boundaries.json` ), `utf8` )
    )
    const { stdout: clone_branch_output } = await run(
        `git`, [ `-C`, session.clone_path, `branch`, `--show-current` ]
    )
    const { stdout: original_branch_after_output } = await run(
        `git`, [ `-C`, workspace, `branch`, `--show-current` ]
    )

    ensure( boundaries.clone_visible, `source files are missing from /workspace` )
    ensure( boundaries.worktree_committed, `nested Claude worktree cannot commit inside the clone container` )
    const { stdout: source_worktree_head } = await run( `git`, [ ...source_git_args, `rev-parse`, `HEAD` ] )
    ensure( source_worktree_head === worktree_head, `nested clone commit changed the source worktree branch` )
    const { stdout: source_worktree_status } = await run( `git`, [ ...source_git_args, `status`, `--porcelain` ] )
    ensure( source_worktree_status.includes( `?? dirty.txt` ), `nested clone commit changed the source worktree index` )
    ensure( boundaries.original_visible, `source workspace is missing from /original` )
    ensure( existsSync( join( workspace, `e2e-explicit-original-write.txt` ) ), `/original is not writable` )
    // Readline records pasted newlines separately; the initial marker contains
    // only the task line. Verify the safety paragraph reached accepted input.
    await wait_until( `clone prompt workspace boundary`, () =>
        readFileSync( join( session.clone_path, `e2e-fake-agent.log` ), `utf8` )
            .split( `\n` ).some( line => /^\S+ input "/.test( line ) && line.includes( `/workspace is a copy of /original` ) )
    )
    ensure( clone_branch_output.trim() === `babysit/feature-1-${ session.clone_id }`, `clone branch name is incorrect` )
    ensure( original_branch_after_output.trim() === original_branch, `clone launch changed the original Git branch` )

    await stop_session( session )

    const resumed = await launch_babysit_command( workspace, [
        `resume`, session.babysit_id, `--yes`,
    ] )
    ensure( resumed.clone_path === session.clone_path, `resume created a different clone workspace` )
    await wait_until(
        `clone resume args marker`,
        () => existsSync( join( session.clone_path, `e2e-resume-args.txt` ) )
    )
    await stop_session( resumed )

}

const run_mudbox_session = async () => {
    const workspace = make_workspace( `mudbox`, `config:
    initial_prompt: "BABYSIT_E2E_WRITE_ATTEMPT"
babysit: []
` )
    const session = await launch_babysit( workspace, [ `--mudbox`, `--yolo` ] )

    await wait_until( `mudbox write failure`, async () => ( await capture( session ) ).includes( `WRITE_FAILED /workspace/e2e-write-attempt.txt` ) )
    ensure( !existsSync( join( workspace, `e2e-write-attempt.txt` ) ), `mudbox wrote to the host workspace` )

    // Default DNS: Cloudflare's malware-blocking resolvers, recorded on the session
    const { stdout: resolv } = await docker( [ `exec`, container_of( session_record( session.babysit_id ) ), `cat`, `/etc/resolv.conf` ] )
    ensure( /nameserver 1\.1\.1\.2/.test( resolv ) && /nameserver 1\.0\.0\.2/.test( resolv ), `default DNS not applied: ${ resolv }` )
    ensure( session_record( session.babysit_id ).dns === `cf-malware`, `session record lacks the default DNS preset` )
    await stop_session( session )
}

const run_sandbox_session = async () => {
    const workspace = make_workspace( `sandbox`, `config:
    initial_prompt: "BABYSIT_E2E_SANDBOX_CHECK"
babysit: []
`, {
        'e2e-host-sentinel.txt': `host-only`,
    } )
    const session = await launch_babysit( workspace, [ `--sandbox`, `--yolo`, `--dns`, `google` ] )

    await wait_until( `sandbox sentinel absence`, async () => ( await capture( session ) ).includes( `SANDBOX_SENTINEL_ABSENT` ) )
    ensure( !existsSync( join( workspace, `e2e-sandbox-result.txt` ) ), `sandbox wrote a result to the host workspace` )

    // --dns picks another preset
    const { stdout: resolv } = await docker( [ `exec`, container_of( session_record( session.babysit_id ) ), `cat`, `/etc/resolv.conf` ] )
    ensure( /nameserver 8\.8\.8\.8/.test( resolv ) && !/nameserver 1\.1\.1\.2/.test( resolv ), `--dns google not applied: ${ resolv }` )
    await stop_session( session )
}

const container_of = record => record.container_id || record.container_name

const session_record = id => JSON.parse( readFileSync( join( lane().babysit_home, `sessions`, `${ id }.json` ), `utf8` ) )

const run_fork_session = async () => {
    const workspace = make_workspace( `fork`, `config:
    initial_prompt: ""
babysit: []
` )
    const parent = await launch_babysit( workspace, [ `--yolo`, `--name`, `fork-parent` ] )
    const fork = async ( args, label ) => {
        await run( compiled_cli, [ `fork`, parent.babysit_id, ...args ], { cwd: workspace, env: e2e_env(), timeout_ms: 360_000 } )
        const session = latest_session()
        ensure( session.name === label && session.forked_from === parent.babysit_id, `fork ${ label } did not record its parent` )
        await wait_until( `fork ${ label } composer`, async () => ( await capture( session ) ).includes( `FAKE_AGENT_READY` ) )
        return session
    }

    // Same agent: the native fork subcommand opens the parent's conversation
    const parent_native_id = await wait_until( `parent native id`, () => session_record( parent.babysit_id ).agent_session_id )
    const native = await fork( [ `--share`, `--name`, `fork-native` ], `fork-native` )
    ensure( native.fork_history === `native`, `same-agent fork did not fork natively` )
    await wait_until( `native fork argv`, () => readFileSync( join( workspace, `e2e-fake-agent.log` ), `utf8` )
        .includes( `"fork","${ parent_native_id }"` ) )

    // Cross agent: a handoff file is uploaded and named in the first prompt
    const handoff = await fork( [ `claude`, `--share`, `--name`, `fork-claude` ], `fork-claude` )
    ensure( handoff.fork_history === `handoff` && handoff.fork_handoff === `/tmp/babysit-fork-handoff.md`, `cross-agent fork recorded no handoff` )
    await docker( [ `exec`, handoff.container_id, `test`, `-s`, `/tmp/babysit-fork-handoff.md` ] )
    await wait_until( `handoff prompt`, async () => ( await capture( handoff ) ).includes( `/tmp/babysit-fork-handoff.md` ) )

    const tree = ( await run( compiled_cli, [ `list` ], { cwd: workspace, env: e2e_env() } ) ).stdout
    // Siblings follow tmux order, so either fork may be the last branch
    ensure( /\d\s+[├└]─ fork-native/.test( tree ) && /\d\s+[├└]─ fork-claude/.test( tree ), `babysit list did not nest forks:\n${ tree }` )

    // The exited parent keeps its row while its forks run
    await stop_session( parent )
    const exited = ( await run( compiled_cli, [ `list` ], { cwd: workspace, env: e2e_env() } ) ).stdout
    ensure( /1\s+fork-parent\s+exited/.test( exited ), `exited parent row missing:\n${ exited }` )

    await stop_session( native )
    await stop_session( handoff )
    console.log( `PASS fork: native same-agent fork, cross-agent handoff, nested list with exited parent` )
}

const run_dependency_session = async () => {
    const workspace = make_workspace( `dependency-isolation`, `config:
    initial_prompt: "BABYSIT_E2E_NODE_MODULES_CHECK"
babysit: []
`, {
        'package.json': `{"name":"babysit-e2e-deps"}`,
        'node_modules/host-sentinel.txt': `host node_modules should be hidden`,
    } )
    const session = await launch_babysit( workspace, [ `--yolo` ] )

    await wait_until( `dependency isolation marker`, () => {
        const marker = join( workspace, `e2e-node-modules.txt` )
        return existsSync( marker ) && readFileSync( marker, `utf8` ).includes( `isolated` )
    } )
    await stop_session( session )
}

const cleanup = async () => {
    await tmux( [ `kill-server` ] ).catch( () => null )

    try {
        const { stdout } = await docker( [ `ps`, `-aq`, `--filter`, `label=babysit.e2e_run=${ run_id }` ] )
        const ids = stdout.split( /\s+/ ).filter( Boolean )
        if( ids.length ) await docker( [ `rm`, `-f`, ...ids ] ).catch( () => null )
    } catch {
        // Cleanup should not mask the real failure.
    }

    if( process.env.BABYSIT_E2E_KEEP_ARTIFACTS !== `1` ) {
        rmSync( root, { recursive: true, force: true } )
        rmSync( state_root, { recursive: true, force: true } )
    } else {
        console.log( `E2E workspace artifacts kept at ${ root }` )
        console.log( `E2E state artifacts kept at ${ state_root }` )
    }
}

// Child scripts that bring their own temp roots and run ids; only docker is shared
const run_child_script = async ( script, env = {}, timeout_ms = 120_000 ) => {
    const { stdout } = await run( `node`, [ `tests/e2e/${ script }` ], { env: { ...process.env, ...env }, timeout_ms } )
    console.log( stdout )
}

// A colleague's launch (multi-user): granted folder only, clone with a
// read-only /original and ~/.agents, their git identity, no GitHub token.
// An ungranted power is refused before any container exists.
const run_colleague_session = async () => {

    const workspace = make_workspace( `colleague`, `babysit: []\n`, { 'README.md': `colleague repo\n` } )
    await run( `git`, [ `-C`, workspace, `init`, `-q` ] )
    await run( `git`, [ `-C`, workspace, `config`, `user.name`, `Babysit E2E` ] )
    await run( `git`, [ `-C`, workspace, `config`, `user.email`, `babysit-e2e@example.invalid` ] )
    await run( `git`, [ `-C`, workspace, `add`, `.` ] )
    await run( `git`, [ `-C`, workspace, `commit`, `-qm`, `seed` ] )
    const real_workspace = realpathSync( workspace )

    // The admin opened this lane's workspaces to the web and granted Ada the repo
    mkdirSync( join( lane().home, `.agents` ), { recursive: true } )
    writeFileSync( join( lane().home, `.agents`, `AGENTS.md` ), `# admin rules\n` )
    writeFileSync( join( lane().home, `.babysitrc.yaml` ), `web:\n    roots:\n        - ${ JSON.stringify( realpathSync( lane().workspaces_root ) ) }\n` )
    const access_dir = join( lane().babysit_home, `web-bridge`, `access` )
    mkdirSync( access_dir, { recursive: true } )
    const ada = `u_0000000000ad`
    writeFileSync( join( access_dir, `users.json` ), JSON.stringify( { protocol: 1, users: [ {
        id: ada, name: `Ada`, git_name: `Ada Lovelace`, git_email: `ada@example.invalid`, disabled: false,
        grants: { folders: [ real_workspace ], devices: [], ports: false, env: false, rc_names: [], mounts: [], logins: [ `codex` ], session_cap: 2 },
    } ] } ) )
    const as_ada = { BABYSIT_WEB_USER: ada, GH_TOKEN: `ghp_e2e_must_not_reach_container` }
    // Colleague launches arrive as web ops: only `__web-op` reads BABYSIT_WEB_USER (and drops it)
    const web_op = ( name, fields ) => [ `__web-op`, JSON.stringify( { kind: `launch`, workspace: real_workspace, agent: `codex`, result: join( lane().home, `${ name }.result.json` ), ...fields } ) ]

    // Docker access is admin only: refused, and no container is made
    const before = ( await run( `docker`, [ `ps`, `-aq`, `--filter`, `label=babysit.e2e_run=${ run_id }` ] ) ).stdout
    // run() rejects on a non-zero exit; keep the code and output instead
    const attempt = ( cmd, args, options = {} ) => run( cmd, args, options ).then( result => ( { code: 0, ...result } ), error => ( { code: 1, stdout: ``, stderr: error.message } ) )
    const refused = await attempt( compiled_cli, web_op( `refused`, { docker: true } ), { cwd: workspace, env: { ...e2e_env(), ...as_ada }, timeout_ms: 120_000 } )
    ensure( refused.code !== 0, `a colleague --docker launch was not refused` )
    ensure( `${ refused.stdout }${ refused.stderr }`.includes( `Docker access is admin only` ), `refusal did not explain itself: ${ refused.stderr }` )
    const after = ( await run( `docker`, [ `ps`, `-aq`, `--filter`, `label=babysit.e2e_run=${ run_id }` ] ) ).stdout
    ensure( after === before, `a refused colleague launch still created a container` )

    const session = await launch_babysit_command( workspace, web_op( `launched`, { yolo: true } ), 360_000, as_ada )
    ensure( session.owner === ada, `colleague session record has owner ${ session.owner }` )
    // The op dropped the web user before starting tmux and the monitor: nothing inherits it
    const monitor_environ = `/proc/${ session.monitor_pid }/environ`
    ensure( !existsSync( monitor_environ ) || !readFileSync( monitor_environ, `utf8` ).includes( `BABYSIT_WEB_USER=` ), `the monitor inherited BABYSIT_WEB_USER` )
    ensure( session.clone === true && session.clone_path !== workspace, `colleague regular launch did not clone` )

    const [ inspect ] = JSON.parse( ( await run( `docker`, [ `inspect`, session.container_id ] ) ).stdout )
    const mount = destination => inspect.Mounts.find( item => item.Destination === destination )
    ensure( mount( `/original` ) && mount( `/original` ).RW === false, `/original is not read-only for a colleague` )
    ensure( mount( `/home/node/.agents` ) && mount( `/home/node/.agents` ).RW === false, `~/.agents is not read-only for a colleague` )
    const env = inspect.Config.Env
    ensure( !env.some( line => line.startsWith( `GH_TOKEN=` ) ), `GH_TOKEN reached a colleague container` )
    ensure( env.includes( `GIT_AUTHOR_NAME=Ada Lovelace` ) && env.includes( `GIT_COMMITTER_EMAIL=ada@example.invalid` ), `colleague git identity missing` )

    // Read-only for real, from inside: writes to /original and ~/.agents fail
    const write = async path => ( await attempt( `docker`, [ `exec`, `--user`, `node`, session.container_id, `sh`, `-c`, `touch ${ path }` ] ) ).code
    ensure( await write( `/original/e2e-colleague.txt` ) !== 0, `a colleague wrote to /original` )
    ensure( await write( `/home/node/.agents/e2e-colleague.txt` ) !== 0, `a colleague wrote to ~/.agents` )
    ensure( await write( `/workspace/e2e-colleague.txt` ) === 0, `a colleague cannot write their clone` )
    ensure( !existsSync( join( workspace, `e2e-colleague.txt` ) ), `a colleague write reached the original repo` )

    await stop_session( session )

}

const run_clone_case = async () => {
    if( process.env.BABYSIT_DOCKER === `1` || process.env.BABYSIT_HOST_WORKSPACE ) {
        console.log( `Skipping clone E2E inside a Docker-enabled Babysit session` )
        return
    }
    await run_clone_session()
}

// Independent cases, heaviest first so the pool's tail stays short. Each runs in its own lane.
const CASES = [
    // The measured Codex crash matrix alone takes ~6.5 minutes; allow all four agents.
    { name: `recovery`, run: () => run_child_script( `recovery.js`, { BABYSIT_E2E_FAKE_IMAGE: fake_image, ...use_sudo_docker ? { BABYSIT_DOCKER_USE_SUDO: `1` } : {} }, 1_800_000 ) },
    { name: `clone`, run: run_clone_case },
    { name: `colleague`, run: run_colleague_session },
    { name: `caches`, run: run_fresh_shared_caches },
    { name: `status`, run: () => run_child_script( `status.js`, { BABYSIT_E2E_BASE_IMAGE: base_image } ) },
    { name: `clone-storage`, run: () => run_child_script( `clone-storage.js`, { BABYSIT_E2E_BASE_IMAGE: base_image }, 180_000 ) },
    { name: `agent-tooling`, run: run_agent_tooling },
    { name: `browser`, run: run_puppeteer_browser },
    { name: `headful-browser`, run: run_puppeteer_headful_browser },
    { name: `submit-parity`, run: run_submit_parity_sessions },
    { name: `default`, run: run_default_session },
    { name: `directory`, run: run_directory_launch },
    { name: `subscriptions`, run: run_subscriptions },
    { name: `resume`, run: run_resume_session },
    { name: `mudbox`, run: run_mudbox_session },
    { name: `sandbox`, run: run_sandbox_session },
    { name: `dependency`, run: run_dependency_session },
    { name: `fork`, run: run_fork_session },
]

const name_list = value => ( value || `` ).split( `,` ).map( name => name.trim() ).filter( Boolean )

/**
 * BABYSIT_E2E_ONLY=fork,resume runs just those cases; BABYSIT_E2E_SKIP=recovery drops some.
 * @returns {Object[]} Cases to run
 */
const select_cases = () => {

    const only = name_list( process.env.BABYSIT_E2E_ONLY )
    const skip = name_list( process.env.BABYSIT_E2E_SKIP )
    const unknown = [ ...only, ...skip ].filter( name => !CASES.some( item => item.name === name ) )
    ensure( !unknown.length, `Unknown E2E case(s): ${ unknown.join( `, ` ) }. Known: ${ CASES.map( item => item.name ).join( `, ` ) }` )

    return CASES.filter( item => ( !only.length || only.includes( item.name ) ) && !skip.includes( item.name ) )

}

// Run one case in its own lane; output is flushed whole so cases never interleave
const run_case = async item => {

    const case_lane = make_lane( item.name )
    const started_at = Date.now()
    let failure = null

    await lane_store.run( case_lane, () => item.run() ).catch( error => failure = error )

    const seconds = ( ( Date.now() - started_at ) / 1000 ).toFixed( 1 )
    console.log( `\n=== ${ item.name }: ${ failure ? `FAIL` : `PASS` } in ${ seconds }s ===` )
    case_lane.output.forEach( line => console.log( line ) )
    if( failure ) console.log( failure.stack || failure.message )

    return { name: item.name, seconds, failure }

}

const run_full_suite = async () => {

    const queue = [ ...select_cases() ]
    const concurrency = Math.max( 1, Number.parseInt( process.env.BABYSIT_E2E_CONCURRENCY, 10 ) || 3 )
    const results = []
    console.log( `Running ${ queue.length } E2E cases, ${ concurrency } at a time` )

    const worker = async () => {
        while( queue.length ) results.push( await run_case( queue.shift() ) )
    }
    await Promise.all( Array.from( { length: Math.min( concurrency, queue.length ) }, worker ) )

    console.log( `\nCase${ ` `.repeat( 12 ) }Result  Time` )
    for( const { name, seconds, failure } of results ) console.log( `${ name.padEnd( 16 ) }${ ( failure ? `FAIL` : `PASS` ).padEnd( 8 ) }${ seconds }s` )

    const failed = results.filter( result => result.failure )
    ensure( !failed.length, `E2E failed: ${ failed.map( result => result.name ).join( `, ` ) }` )

}

try {
    ensure( await command_ok( `tmux`, [ `-V` ] ), `tmux is required for E2E tests` )
    ensure( docker_without_sudo || use_sudo_docker, `Docker is required for E2E tests` )

    // Shared setup, once: the compiled CLI and both images every case builds on
    await run( `bun`, [ `build`, `--compile`, `--minify`, join( repo_root, `src/index.js` ), `--outfile`, compiled_cli ] )
    await build_images()

    await run_full_suite()
    await assert_no_orphans()

    console.log( `E2E passed` )
} finally {
    await cleanup()
}
