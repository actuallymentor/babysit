import { describe, it, expect } from 'bun:test'
import { createHash } from 'crypto'
import { chmodSync, existsSync, mkdtempSync, readdirSync, rmSync, statSync, writeFileSync, readFileSync } from 'fs'
import { join } from 'path'
import { tmpdir, totalmem } from 'os'
import { fileURLToPath } from 'url'
import { parse } from 'yaml'
import { parse as parse_toml } from 'smol-toml'
import { codex_launch_plan } from '../src/docker/assets/effort/launch.mjs'
import { get_image_name } from '../src/docker/update.js'
import {
    CHROME_SECCOMP_SOURCE,
    CHROME_SECCOMP_SOURCE_SHA256,
    ensure_chrome_seccomp_profile,
} from '../src/docker/chrome-seccomp.js'
import {
    BABYSIT_HOST_RC_ENV,
    BABYSIT_RC_EXCLUDE_ENV,
    BABYSIT_RC_CONTAINER_PATH,
    WATCHTOWER_DISABLE_LABEL,
    build_agent_command,
    build_agent_state_volume_name,
    build_docker_command,
    build_docker_command_args,
    docker_daemon_status,
    docker_host_socket_path,
    get_agent_state_mounts,
    prepare_nested_file_mountpoint,
    resolve_docker_socket_path,
    resolve_workspace_mount_source,
    should_mount_user_globals,
} from '../src/docker/run.js'
import { claude } from '../src/agents/claude.js'
import { codex } from '../src/agents/codex.js'
import { OPENCODE_OPENROUTER_DEFAULT_MODEL, opencode } from '../src/agents/opencode.js'

const chrome_seccomp_profile_path = fileURLToPath(
    new URL( `../src/docker/chrome-seccomp.json`, import.meta.url )
)

const make_options = ( overrides = {} ) => ( {
    agent: codex,
    workspace: `/tmp/empty`,
    mode: { yolo: true },
    agent_args: [],
    creds_mounts: [],
    config: { isolate_dependencies: false },
    extra_env: {},
    modifiers: [ `yolo` ],
    chrome_seccomp_profile_path,
    gpu_probe: { endpoint: `context:default`, exists: () => false, list: () => [], stat: () => { throw new Error( `ENOENT` ) } },
    ...overrides,
} )

// A Strix Halo-like host: compute node plus card + render nodes in render/video
const AMD_NODES = { '/dev/kfd': 993, '/dev/dri/card0': 44, '/dev/dri/renderD128': 993, '/dev/accel/accel0': 993 }
const amd_host = {
    endpoint: `context:default`,
    exists: path => path in AMD_NODES,
    list: dir => dir === `/dev/dri` ? [ `by-path`, `card0`, `renderD128` ] : [ `accel0` ],
    stat: path => {
        if( !( path in AMD_NODES ) ) throw new Error( `ENOENT` )
        return { gid: AMD_NODES[ path ] }
    },
}

const with_env = async ( values, fn ) => {

    const previous = Object.fromEntries(
        Object.keys( values ).map( key => [ key, process.env[ key ] ] )
    )

    try {
        for( const [ key, value ] of Object.entries( values ) ) {
            if( value === undefined ) delete process.env[ key ]
            else process.env[ key ] = value
        }

        return await fn()
    } finally {
        for( const [ key, value ] of Object.entries( previous ) ) {
            if( value === undefined ) delete process.env[ key ]
            else process.env[ key ] = value
        }
    }

}

describe( `release workflow`, () => {

    it( `lets follow-up commits retry an untagged release`, () => {

        const source = readFileSync( new URL( `../.github/workflows/publish.yml`, import.meta.url ), `utf8` )
        const workflow = parse( source )

        expect( workflow.on.push ).toEqual( { branches: [ `main` ] } )
        expect( workflow.on ).toHaveProperty( `workflow_dispatch` )

    } )

} )

describe( `docker image`, () => {

    it( `points at the published image (actuallymentor/babysit)`, () => {

        // The publish workflow tags as actuallymentor/babysit — if these drift,
        // `docker pull` and `docker run` will both fail at runtime
        expect( get_image_name() ).toBe( `actuallymentor/babysit:latest` )
        expect( get_image_name( `0.3.0` ) ).toBe( `actuallymentor/babysit:0.3.0` )

    } )

    it( `can be overridden for local E2E images`, async () => {
        await with_env( { BABYSIT_DOCKER_IMAGE: `babysit:e2e-fake` }, () => {
            expect( get_image_name() ).toBe( `babysit:e2e-fake` )
            expect( get_image_name( `0.3.0` ) ).toBe( `babysit:e2e-fake` )
        } )
    } )

    it( `installs ripgrep through apt instead of an arch-guessed GitHub .deb`, () => {

        // BurntSushi/ripgrep publishes .deb release assets for amd64 only.
        // Debian's package is available for both amd64 and arm64, which keeps
        // local Apple Silicon builds and multi-arch published images aligned.
        const dockerfile = readFileSync( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )

        expect( dockerfile ).toContain( `shellcheck sqlite3 tree ripgrep` )
        expect( dockerfile ).not.toContain( `ripgrep_\${` )
        expect( dockerfile ).not.toContain( `/tmp/rg.deb` )

    } )

    it( `puts the claude shim ahead of the real claude so nested calls keep the session account`, () => {

        const dockerfile = readFileSync( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )

        expect( dockerfile ).toContain( `COPY claude-shim.sh /opt/babysit-bin/claude` )
        expect( dockerfile ).toContain( `/opt/babysit-bin/claude\n` )
        expect( dockerfile ).toMatch( /ENV PATH="\/opt\/babysit-bin:\/home\/node\/\.npm-global\/bin:\/home\/node\/\.local\/bin:/ )

    } )

    it( `fails the image build instead of masking install failures`, () => {

        const dockerfile = readFileSync( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )

        expect( dockerfile ).toContain( `SHELL ["/bin/bash", "-o", "pipefail", "-c"]` )
        expect( dockerfile ).not.toContain( `|| true` )
        expect( dockerfile ).not.toContain( `2>/dev/null` )

    } )

    it( `bundles high-value agent tooling from multi-arch Debian packages`, () => {

        const dockerfile = readFileSync( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )
        const base_apt_layer = dockerfile.slice(
            dockerfile.indexOf( `RUN apt-get update && apt-get install` ),
            dockerfile.indexOf( `# GitHub CLI` )
        )
        const base_packages = base_apt_layer
            .split( `\n` )
            .filter( line => !line.trimStart().startsWith( `#` ) )
            .join( ` ` )
            .split( /[\s\\]+/ )
        const runtime_layer = dockerfile.slice(
            dockerfile.indexOf( `ARG RUNTIME_REFRESH` ),
            dockerfile.indexOf( `# Non-root user` )
        )
        const command_gate = dockerfile.slice(
            dockerfile.indexOf( `RUN set -eux; \\\n    for cmd in` ),
            dockerfile.indexOf( `WORKDIR /workspace` )
        )

        for( const package_name of [
            `pkgconf`, `psmisc`, `socat`, `acl`, `inotify-tools`, `entr`,
            `shfmt`, `git-filter-repo`, `universal-ctags`,
        ] ) {
            expect( base_packages ).toContain( package_name )
        }

        expect( base_packages ).not.toContain( `qpdf` )
        expect( runtime_layer ).toContain( `xvfb xauth x11-utils poppler-utils qpdf` )
        expect( command_gate ).toContain( `gosu node sh -c 'command -v "$1"' babysit-command "$cmd"` )

        for( const cmd of [
            `pkgconf`, `pkg-config`, `pstree`, `fuser`, `killall`, `socat`,
            `getfacl`, `setfacl`, `inotifywait`, `inotifywatch`, `entr`, `shfmt`,
            `git-filter-repo`, `ctags`, `ctags-universal`, `readtags`, `qpdf`,
        ] ) {
            expect( command_gate ).toContain( ` ${ cmd }` )
        }

        expect( command_gate ).toContain( `ctags --version | grep -F 'Universal Ctags'` )

    } )

    it( `bundles multi-arch Google Chrome and globally resolvable Puppeteer`, () => {

        const dockerfile = readFileSync( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )
        const workflow = readFileSync( new URL( `../.github/workflows/docker.yml`, import.meta.url ), `utf8` )
        const publish_workflow = readFileSync( new URL( `../.github/workflows/publish.yml`, import.meta.url ), `utf8` )

        expect( dockerfile ).toContain( `https://dl.google.com/linux/chrome/deb/ stable main` )
        expect( dockerfile ).toContain( `arch=$(dpkg --print-architecture)` )
        expect( dockerfile ).toContain( `signed-by=/etc/apt/keyrings/google-chrome.gpg` )
        expect( dockerfile ).toContain( `google-chrome-stable` )
        expect( dockerfile ).toContain( `ENV PUPPETEER_EXECUTABLE_PATH=/usr/bin/google-chrome-stable` )
        expect( dockerfile ).toContain( `ENV PUPPETEER_SKIP_DOWNLOAD=true` )
        expect( dockerfile ).toContain( `npm install -g @openai/codex@latest opencode-ai@latest puppeteer` )
        expect( dockerfile ).toContain( `/node_modules/puppeteer` )
        expect( dockerfile ).not.toContain( `--no-sandbox` )
        expect( workflow ).toContain( `RUNTIME_REFRESH=\${{ github.run_id }}-\${{ github.run_attempt }}` )
        expect( publish_workflow ).toContain( `LICENSES/Moby-Apache-2.0.txt` )
        expect( publish_workflow ).toContain( `LICENSES/Moby-NOTICE.txt` )
        expect( publish_workflow ).toContain( `THIRD_PARTY_NOTICES.md` )

    } )

    it( `bundles on-demand headful browser and PDF tooling`, () => {

        const dockerfile = readFileSync( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )
        const package_group = `xvfb xauth x11-utils poppler-utils qpdf`
        const runtime_layer = dockerfile.slice(
            dockerfile.indexOf( `ARG RUNTIME_REFRESH` ),
            dockerfile.indexOf( `# Non-root user` )
        )

        expect( runtime_layer ).toContain( `apt-get install -y --no-install-recommends` )
        expect( runtime_layer ).toContain( package_group )
        expect( dockerfile ).not.toContain( `ENV DISPLAY=` )

        for( const cmd of [ `Xvfb`, `xvfb-run`, `xauth`, `xdpyinfo`, `pdfinfo`, `pdftotext`, `pdftoppm`, `pdftocairo` ] ) {
            expect( dockerfile ).toContain( ` ${ cmd }` )
        }

    } )

    it( `retains Docker's seccomp allowlist while permitting Chrome namespaces`, () => {

        const profile_path = new URL( `../src/docker/chrome-seccomp.json`, import.meta.url )
        const profile = JSON.parse( readFileSync( profile_path, `utf8` ) )
        const upstream_profile = {
            ...profile,
            syscalls: profile.syscalls.slice( 0, -2 ),
        }
        const upstream_digest = createHash( `sha256` )
            .update( JSON.stringify( upstream_profile ) )
            .digest( `hex` )
        const chrome_rule = profile.syscalls.find( rule =>
            rule.action === `SCMP_ACT_ALLOW`
            && rule.names.length === 2
            && rule.names.includes( `clone` )
            && rule.names.includes( `unshare` )
        )

        expect( CHROME_SECCOMP_SOURCE ).toBe( `moby/moby@b612274c5489b546ff8b4a4f93f25a0b8952713a` )
        expect( CHROME_SECCOMP_SOURCE_SHA256 ).toBe( `536529b665dd0972c37bfb569f5d4ac8a53592e7b00752bc39ff063ca9864c74` )
        expect( upstream_digest ).toBe( `afb4934b023cfceaaec1a9d752ca3f801aaa96eb2e59abe6e7ea16976948e080` )
        expect( profile.defaultAction ).toBe( `SCMP_ACT_ERRNO` )
        expect( chrome_rule ).toBeDefined()
        expect( chrome_rule.args ).toEqual( [ {
            index: 0,
            value: 235012096,
            op: `SCMP_CMP_MASKED_EQ`,
        } ] )

    } )

    it( `materializes the embedded seccomp profile atomically`, () => {

        const directory = mkdtempSync( join( tmpdir(), `babysit-seccomp-` ) )
        const profile_path = join( directory, `chrome-seccomp.json` )

        try {
            writeFileSync( profile_path, `stale` )

            expect( ensure_chrome_seccomp_profile( { path: profile_path } ) ).toBe( profile_path )
            expect( JSON.parse( readFileSync( profile_path, `utf8` ) ).defaultAction ).toBe( `SCMP_ACT_ERRNO` )
            expect( statSync( profile_path ).mode & 0o777 ).toBe( 0o600 )

            chmodSync( profile_path, 0o666 )
            expect( ensure_chrome_seccomp_profile( { path: profile_path } ) ).toBe( profile_path )
            expect( statSync( profile_path ).mode & 0o777 ).toBe( 0o600 )
            expect( readdirSync( directory ).filter( file => file.endsWith( `.tmp` ) ) ).toEqual( [] )
        } finally {
            rmSync( directory, { recursive: true, force: true } )
        }

    } )

    it( `verifies expected container tools are on PATH`, () => {

        const dockerfile = readFileSync( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )

        for( const cmd of [ `rg`, `fd`, `bat`, `fzf`, `yq`, `gh`, `scc`, `uv`, `uvx`, `bun`, `pnpm`, `yarn`, `pipx`, `just`, `docker`, `codex`, `claude`, `opencode` ] ) {
            expect( dockerfile ).toContain( ` ${ cmd }` )
        }
        expect( dockerfile ).toContain( `command -v "$1"' babysit-command "$cmd"` )
        expect( dockerfile ).toContain( `docker compose version` )
        expect( dockerfile ).toContain( `docker buildx version` )

    } )

    it( `installs Docker CLI packages without installing the daemon`, () => {

        const dockerfile = readFileSync( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )

        expect( dockerfile ).toContain( `download.docker.com/linux/debian` )
        expect( dockerfile ).toContain( `docker-ce-cli docker-buildx-plugin docker-compose-plugin` )
        expect( dockerfile ).not.toContain( `apt-get install -y --no-install-recommends docker-ce ` )
        expect( dockerfile ).not.toContain( `containerd.io` )

    } )

    it( `pre-creates the GitHub CLI config directory for auth mounts`, () => {

        const dockerfile = readFileSync( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )

        expect( dockerfile ).toContain( `/home/node/.config/gh` )

    } )

    it( `sources the host-mounted babysit rc before launching the agent`, () => {

        const entrypoint = readFileSync( new URL( `../src/docker/assets/entrypoint.sh`, import.meta.url ), `utf8` )

        expect( entrypoint ).toContain( `/home/node/.babysitrc` )
        expect( entrypoint ).toContain( `gosu node env HOME=/home/node bash -c` )
        expect( entrypoint ).toContain( `set -a` )
        expect( entrypoint ).toContain( `source /home/node/.babysitrc` )
        expect( entrypoint ).toContain( `exec "$@"` )

    } )

    it( `materializes isolated GitHub credentials privately and drops the payload`, () => {

        const entrypoint = readFileSync( new URL( `../src/docker/assets/entrypoint.sh`, import.meta.url ), `utf8` )

        expect( entrypoint ).toContain( `/tmp/.babysit-gh-hosts.yml` )
        expect( entrypoint ).toContain( `install -m 600` )
        expect( entrypoint ).toContain( `chmod 600` )
        expect( entrypoint ).toContain( `rm -f "$GH_CREDENTIALS_BOOTSTRAP"` )
        expect( entrypoint ).not.toContain( `BABYSIT_GH_CREDENTIALS_B64` )

    } )

    it( `imports staged credential environment values without evaluating shell code`, () => {

        const entrypoint = readFileSync( new URL( `../src/docker/assets/entrypoint.sh`, import.meta.url ), `utf8` )

        expect( entrypoint ).toContain( `/tmp/.babysit-credentials.env` )
        expect( entrypoint ).toContain( `IFS= read -r credential_line` )
        expect( entrypoint ).toContain( `export "\${credential_line?}"` )
        expect( entrypoint ).toContain( `rm -f "$CREDENTIAL_ENV_BOOTSTRAP"` )
        expect( entrypoint ).not.toContain( `source "$CREDENTIAL_ENV_BOOTSTRAP"` )

    } )

    it( `installs just outside apt so slim-base package availability cannot break builds`, () => {

        const dockerfile = readFileSync( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )
        const [ apt_install_block ] = dockerfile.match( /RUN apt-get update && apt-get install[\s\S]*?&& rm -rf \/var\/lib\/apt\/lists\/\*/ )

        expect( apt_install_block ).not.toMatch( /\bjust\b/ )
        expect( dockerfile ).toContain( `JUST_VERSION=` )
        expect( dockerfile ).toContain( `just-\${JUST_VERSION}-\${JUST_ARCH}-unknown-linux-musl.tar.gz` )
        expect( dockerfile ).toContain( `| tar xz -C /usr/local/bin just` )

    } )

    it( `installs nvm for the node user and smoke-tests it through bash`, () => {

        const dockerfile = readFileSync( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )

        expect( dockerfile ).toContain( `NVM_VERSION="v0.40.6"` )
        expect( dockerfile ).toContain( `https://github.com/nvm-sh/nvm.git` )
        expect( dockerfile ).toContain( `source "$NVM_DIR/nvm.sh" && command -v nvm` )

    } )

    it( `enables common JS package managers through corepack`, () => {

        const dockerfile = readFileSync( new URL( `../src/docker/assets/Dockerfile`, import.meta.url ), `utf8` )

        expect( dockerfile ).toContain( `corepack enable` )
        expect( dockerfile ).toContain( ` pnpm ` )
        expect( dockerfile ).toContain( ` yarn ` )

    } )

} )

describe( `codex adapter`, () => {

    it( `resumes interactively (no exec subcommand)`, () => {
        // codex exec resume launches non-interactive mode, which can't be supervised
        // through tmux — must be the bare `resume` subcommand
        const args = codex.flags.resume( `abc-123` )
        expect( args ).toEqual( [ `resume`, `abc-123` ] )
        expect( args ).not.toContain( `exec` )
    } )

    it( `falls back to codex latest-session resume when Babysit lacks a native id`, () => {
        expect( codex.flags.resume_latest() ).toEqual( [ `resume`, `--last` ] )
    } )

    it( `injects reasoning effort via -c model_reasoning_effort override`, () => {
        // The bare `reasoning_effort` key is silently ignored by codex; the real
        // config knob is `model_reasoning_effort`. Quote the value so it survives
        // YAML/TOML parsing inside codex's -c handler.
        expect( codex.flags.effort( `xhigh` ) ).toEqual( [ `-c`, `model_reasoning_effort="xhigh"` ] )
    } )

    it( `defaults to the latest frontier model at medium effort`, () => {
        expect( codex.defaults.model ).toBe( `gpt-6-astra` )
        expect( codex.defaults.effort ).toBe( `medium` )
    } )

    it( `skip_permissions bypasses both approvals and the internal sandbox`, () => {
        // We already wrap codex in our own docker sandbox; --full-auto would leave
        // codex's internal sandbox active and block edits inside babysit --yolo.
        expect( codex.flags.skip_permissions() ).toBe( `--dangerously-bypass-approvals-and-sandbox` )
    } )

    it( `can bypass the internal sandbox without skipping approvals`, () => {
        expect( codex.flags.bypass_sandbox() ).toEqual( [ `--sandbox`, `danger-full-access` ] )
    } )

} )

describe( `restricted host codex`, () => {

    const options = { workspace: `/w`, restricted: true, scratch: `/s/thread-1`, control_dir: `/tmp/.babysit-control-x`, deny: [ `/home/u/.ssh`, `/tmp/tmux-1000` ] }
    const restricted = ( mode = {}, args = [] ) => build_agent_command( codex, mode, args, options )

    // The inline table as Codex reads it: `-c key=value` is TOML
    const profile = args => parse_toml( `p=${ args[ args.indexOf( `default_permissions="babysit"` ) - 2 ].replace( /^permissions\.babysit=/, `` ) }` ).p

    it( `uses a permission profile: approvals per yolo, cwd scratch, never -s or a bypass flag`, () => {
        for( const yolo of [ true, false ] ) {
            const args = restricted( { yolo } )
            expect( args.slice( 0, 5 ) ).toEqual( [ `codex`, `-a`, yolo ? `never` : `on-request`, `-C`, `/s/thread-1` ] )
            expect( args ).toContain( `default_permissions="babysit"` )
            for( const banned of [ `-s`, `--sandbox`, `--dangerously-bypass-approvals-and-sandbox`, `--yolo`, `danger-full-access` ] ) expect( args ).not.toContain( banned )
        }
    } )

    it( `start passes only restricted + scratch: a profile without extra entries (prepare completes it)`, () => {
        const args = build_agent_command( codex, {}, [], { workspace: `/w`, restricted: true, scratch: `/s/t` } )
        expect( profile( args ) ).toEqual( { extends: `:workspace`, network: { enabled: false }, filesystem: { ':slash_tmp': `read`, ':tmpdir': `read` } } )
    } )

    it( `profile: extends :workspace, network pinned off, /tmp and $TMPDIR read-only, own control dir writable, secrets denied`, () => {
        expect( profile( restricted() ) ).toEqual( {
            extends: `:workspace`,
            network: { enabled: false },
            filesystem: { ':slash_tmp': `read`, ':tmpdir': `read`, '/tmp/.babysit-control-x': `write`, '/home/u/.ssh': `deny`, '/tmp/tmux-1000': `deny` },
        } )
    } )

    it( `keeps an explicit model and the default effort after the profile`, () => {
        const args = restricted( {}, [ `-m`, `gpt-x` ] )
        expect( args ).not.toContain( `gpt-6-astra` )
        expect( args.indexOf( `model_reasoning_effort="medium"` ) ).toBeGreaterThan( args.indexOf( `default_permissions="babysit"` ) )
    } )

    it( `managed launch forwards the profile to the app-server; resume falls back to native`, () => {
        const fresh = codex_launch_plan( restricted( { yolo: true } ).slice( 1 ) )
        expect( fresh ).toMatchObject( { managed: true, cwd: `/s/thread-1` } )
        expect( fresh.server_args ).toContain( `default_permissions="babysit"` )
        expect( fresh.server_args ).toContain( `approval_policy="never"` )
        expect( fresh.server_args.some( arg => arg.startsWith( `permissions.babysit={` ) ) ).toBe( true )
        expect( fresh.server_args ).not.toContain( `sandbox_mode="danger-full-access"` )

        const resumed = codex_launch_plan( [ ...restricted().slice( 1 ), `resume`, `abc` ] )
        expect( resumed ).toMatchObject( { managed: false, command: `resume` } )
        expect( resumed.warning ).toMatch( /native CLI/ )
    } )

    it( `Docker and Claude are unchanged`, () => {
        expect( build_agent_command( codex, { yolo: true }, [], { workspace: `/w` } )[ 1 ] ).toBe( `--dangerously-bypass-approvals-and-sandbox` )
        expect( build_agent_command( codex, {}, [], { workspace: `/w` } ).slice( 1, 3 ) ).toEqual( [ `--sandbox`, `danger-full-access` ] )
        expect( build_agent_command( claude, { yolo: true }, [], options )[ 1 ] ).toBe( `--dangerously-skip-permissions` )
    } )

} )

describe( `resume fallback flags`, () => {

    it( `uses native latest-session flags for agents when Babysit only has metadata`, () => {
        expect( claude.flags.resume_latest() ).toEqual( [ `--continue` ] )
        expect( opencode.flags.resume_latest() ).toEqual( [ `--continue` ] )
    } )

    it( `builds a supervisable codex latest-session command`, () => {

        const cmd = build_docker_command( make_options( {
            agent: codex,
            agent_args: codex.flags.resume_latest(),
        } ) )

        expect( cmd ).toContain( ` codex ` )
        expect( cmd ).toContain( ` resume --last` )
        expect( cmd ).not.toContain( ` exec resume` )
        expect( cmd ).toContain( `:/home/node/.codex/sessions` )

    } )

} )

describe( `user-globals bind-mount target`, () => {

    // Each non-claude agent declares the container path where the host's
    // ~/.agents/AGENTS.md gets bind-mounted (read-only) so the agent picks
    // it up via its own native discovery — codex's CODEX_HOME/AGENTS.md,
    // opencode's AGENTS.md, claude's CLAUDE.md.
    // Targets must be container-local — /workspace is read-only in mudbox
    // and ephemeral in sandbox, so the bind would silently fail there.

    it( `codex uses ~/.codex/AGENTS.md (NOT instructions.md — that file is no longer read)`, () => {
        // Per current OpenAI Codex docs, the global scope reads
        // AGENTS.override.md then AGENTS.md from CODEX_HOME. The legacy
        // instructions.md path is silently ignored.
        expect( codex.container_paths.user_globals_file ).toBe( `/home/node/.codex/AGENTS.md` )
        expect( codex.container_paths.user_globals_file ).not.toMatch( /instructions\.md$/ )
        expect( codex.container_paths.user_globals_file ).not.toMatch( /^\/workspace/ )
    } )

    it( `opencode uses ~/.config/opencode/AGENTS.md`, () => {
        expect( opencode.container_paths.user_globals_file ).toBe( `/home/node/.config/opencode/AGENTS.md` )
        expect( opencode.container_paths.user_globals_file ).not.toMatch( /^\/workspace/ )
    } )

    it( `claude uses ~/.claude/CLAUDE.md`, () => {
        expect( claude.container_paths.user_globals_file ).toBe( `/home/node/.claude/CLAUDE.md` )
        expect( claude.container_paths.user_globals_file ).not.toMatch( /^\/workspace/ )
    } )

    it( `skips a dedicated bind when an extra mount already supplies globals`, () => {

        expect( should_mount_user_globals(
            codex,
            [ { host: `/tmp/codex-home`, container: `/home/node/.codex`, provides_user_globals: true } ],
            true
        ) ).toBe( false )

        expect( should_mount_user_globals( codex, [], true ) ).toBe( true )
        expect( should_mount_user_globals( codex, [], false ) ).toBe( false )

    } )

} )

describe( `agent home env vars`, () => {

    // Each adapter declares an `home` block so build_docker_command can pin
    // the agent's home/config dir to a known container path — preventing a
    // host-leaked value from redirecting the agent to an unmounted location
    // and giving babysit a single source of truth for where global
    // instructions live.

    it( `codex declares CODEX_HOME pointing at the container codex dir`, () => {
        expect( codex.home.env_var ).toBe( `CODEX_HOME` )
        expect( codex.home.dir ).toBe( `/home/node/.codex` )
    } )

    it( `opencode declares OPENCODE_CONFIG_DIR pointing at the config dir directly`, () => {
        expect( opencode.home.env_var ).toBe( `OPENCODE_CONFIG_DIR` )
        expect( opencode.home.dir ).toBe( `/home/node/.config/opencode` )
    } )

    it( `claude declares CLAUDE_CONFIG_DIR pointing at /home/node/.claude`, () => {
        expect( claude.home.env_var ).toBe( `CLAUDE_CONFIG_DIR` )
        expect( claude.home.dir ).toBe( `/home/node/.claude` )
    } )

    it( `user_globals_file lives under the declared home dir for codex/opencode`, () => {
        // Sanity: bind-mounting the user globals to a path outside the home
        // dir would land outside the agent's native discovery scope and the
        // file would never get loaded.
        expect( codex.container_paths.user_globals_file.startsWith( codex.home.dir + `/` ) ).toBe( true )
        expect( opencode.container_paths.user_globals_file.startsWith( opencode.home.dir + `/` ) ).toBe( true )
    } )

} )

describe( `build_docker_command`, () => {

    it( `passes the host GPU through with its device groups`, () => {
        const args = build_docker_command_args( make_options( { gpu_probe: amd_host } ) )
        const pairs = flag => args.flatMap( ( arg, index ) => arg === flag ? [ args[ index + 1 ] ] : [] )

        if( process.platform !== `linux` ) return expect( args ).not.toContain( `BABYSIT_GPU=1` )
        expect( pairs( `--device` ) ).toEqual( [ `/dev/kfd`, `/dev/dri/card0`, `/dev/dri/renderD128`, `/dev/accel/accel0` ] )
        expect( pairs( `--ulimit` ) ).toEqual( [] )
        expect( args ).toContain( `BABYSIT_NPU=1` )
        expect( pairs( `--group-add` ) ).toEqual( expect.arrayContaining( [ `993`, `44` ] ) )
        expect( args ).toContain( `BABYSIT_GPU=1` )
    } )

    it( `lifts memlock for the NPU only on request`, () => {
        const args = build_docker_command_args( make_options( { gpu_probe: amd_host, config: { npu_memlock: true } } ) )
        if( process.platform !== `linux` ) return
        expect( args ).toContain( `memlock=-1:-1` )

        const gpu_only = { ...amd_host, list: dir => dir === `/dev/dri` ? [ `renderD128` ] : [] }
        const gpu_args = build_docker_command_args( make_options( { gpu_probe: gpu_only, config: { npu_memlock: true } } ) )
        expect( gpu_args ).not.toContain( `memlock=-1:-1` )
        expect( gpu_args ).not.toContain( `BABYSIT_NPU=1` )
    } )

    it( `drops device nodes that vanish before launch`, () => {
        const vanished = { ...amd_host, stat: path => {
            if( path.startsWith( `/dev/accel/` ) ) throw new Error( `ENOENT` )
            return amd_host.stat( path )
        } }
        const args = build_docker_command_args( make_options( { gpu_probe: vanished } ) )
        expect( args ).not.toContain( `/dev/accel/accel0` )
    } )

    it( `skips the GPU when absent, unreadable, opted out, probing auth or on another daemon`, () => {
        const unreadable = { ...amd_host, list: () => { throw new Error( `EACCES` ) }, stat: () => { throw new Error( `ENOENT` ) } }
        const cases = [
            {},
            { gpu_probe: unreadable },
            { gpu_probe: amd_host, config: { gpu: false } },
            { gpu_probe: amd_host, auth_probe: true },
            { gpu_probe: { ...amd_host, endpoint: `context:/home/u/.docker:desktop-linux` } },
            { gpu_probe: { ...amd_host, endpoint: `host:ssh://gpu-box` } },
            { gpu_probe: { ...amd_host, endpoint: `host:unix:///home/u/.docker/desktop/docker.sock` } },
        ]
        for( const options of cases ) {
            const args = build_docker_command_args( make_options( options ) )
            expect( args ).not.toContain( `--device` )
            expect( args ).not.toContain( `BABYSIT_GPU=1` )
        }
    } )

    it( `disables copy-up for caches shared by concurrent auth probes`, () => {
        const args = build_docker_command_args( make_options( { auth_probe: true } ) )

        expect( args ).toContain( `babysit-npm-cache:/home/node/.npm:nocopy` )
        expect( args ).toContain( `babysit-npm-global:/home/node/.npm-global:nocopy` )
        expect( args ).toContain( `babysit-uv-cache:/home/node/.cache:nocopy` )
    } )

    it( `inherits the host timezone`, async () => {

        const args = await with_env( { TZ: `Europe/Amsterdam` }, () => build_docker_command_args( make_options() ) )

        expect( args ).toContain( `TZ=Europe/Amsterdam` )
        expect( args.indexOf( `TZ=Europe/Amsterdam` ) ).toBeLessThan( args.indexOf( get_image_name() ) )

    } )

    it( `prevents Watchtower from replacing active agent containers`, () => {

        const args = build_docker_command_args( make_options() )
        const label_index = args.indexOf( `--label` )

        expect( label_index ).toBeGreaterThan( -1 )
        expect( args[label_index + 1] ).toBe( WATCHTOWER_DISABLE_LABEL )

    } )

    it( `supervises interactive agent exit without changing headless probes`, () => {
        const interactive_args = build_docker_command_args( make_options() )
        const headless_args = build_docker_command_args( make_options( { interactive: false } ) )

        expect( interactive_args ).toContain( `--init` )
        expect( interactive_args ).toContain( `BABYSIT_SUPERVISED_SESSION=1` )
        expect( headless_args ).toContain( `--init` )
        expect( headless_args ).not.toContain( `BABYSIT_SUPERVISED_SESSION=1` )
        // The bootstrap gate is opt-in and interactive only.
        expect( interactive_args ).not.toContain( `BABYSIT_BOOTSTRAP_WAIT=1` )
        expect( build_docker_command_args( make_options( { bootstrap_gate: true } ) ) ).toContain( `BABYSIT_BOOTSTRAP_WAIT=1` )
        expect( build_docker_command_args( make_options( { interactive: false, bootstrap_gate: true } ) ) ).not.toContain( `BABYSIT_BOOTSTRAP_WAIT=1` )
    } )

    it( `keeps agents out of swap without capping them below host RAM`, () => {
        const args = build_docker_command_args( make_options() )
        const memory = args.find( arg => arg.startsWith( `--memory=` ) )

        // macOS: totalmem() is the Mac, not Docker Desktop's VM, so no limit is set
        if( process.platform !== `linux` ) return expect( memory ).toBeUndefined()

        // Equal memory and memory-swap limits mean zero swap allowance
        expect( memory ).toBe( `--memory=${ Math.floor( totalmem() / 1_048_576 ) }m` )
        expect( args ).toContain( memory.replace( `--memory=`, `--memory-swap=` ) )
    } )

    it( `supports Chrome's sandbox without granting SYS_ADMIN`, () => {
        const args = build_docker_command_args( make_options() )
        const security_profile = args[ args.indexOf( `--security-opt` ) + 1 ]

        expect( args ).toContain( `--shm-size=1g` )
        expect( security_profile ).toMatch( /seccomp=.*chrome-seccomp\.json$/ )
        expect( security_profile ).not.toBe( `seccomp=unconfined` )
        expect( args ).not.toContain( `--cap-add` )
        expect( args ).not.toContain( `SYS_ADMIN` )
    } )

    it( `fails clearly when a low-level caller has not materialized seccomp`, () => {
        expect( () => build_docker_command_args( make_options( {
            chrome_seccomp_profile_path: null,
        } ) ) ).toThrow( `materialized Chrome seccomp profile` )
    } )

    it( `can build noninteractive argv without mounting the workspace`, () => {

        const args = build_docker_command_args( make_options( {
            interactive: false,
            mount_workspace: false,
            include_agents_dir: false,
            include_user_globals: false,
            include_loop_deadline: false,
            include_agent_state: false,
            agent_command: [ `codex`, `exec`, `hello` ],
        } ) )

        expect( args.slice( 0, 3 ) ).toEqual( [ `docker`, `run`, `--rm` ] )
        expect( args ).not.toContain( `-it` )
        expect( args.some( arg => arg.includes( `/tmp/empty:/workspace` ) ) ).toBe( false )
        expect( args.some( arg => arg.includes( `/home/node/.agents` ) ) ).toBe( false )
        expect( args.some( arg => arg.includes( `/home/node/.codex/sessions` ) ) ).toBe( false )
        expect( args.slice( -3 ) ).toEqual( [ `codex`, `exec`, `hello` ] )

    } )

    it( `uses collision-resistant container names for concurrent launches`, () => {

        const names = [ 1, 2 ].map( () => {
            const args = build_docker_command_args( make_options() )
            return args[ args.indexOf( `--name` ) + 1 ]
        } )

        expect( names[0] ).not.toBe( names[1] )
        expect( names.every( name => name.startsWith( `babysit-codex-` ) ) ).toBe( true )

    } )

    it( `mounts clone and original workspaces at distinct paths`, () => {

        const args = build_docker_command_args( make_options( {
            workspace: `/tmp/babysit-clone`,
            original_workspace: `/tmp/original-project`,
            mode: { clone: true },
            modifiers: [ `clone` ],
            container_name: `babysit-codex-session-id`,
        } ) )

        expect( args ).toContain( `/tmp/babysit-clone:/workspace` )
        expect( args ).toContain( `/tmp/original-project:/original` )
        expect( args ).not.toContain( `/tmp/original-project:/workspace` )
        expect( args[ args.indexOf( `--name` ) + 1 ] ).toBe( `babysit-codex-session-id` )

        const without_original = build_docker_command_args( make_options( {
            workspace: `/tmp/babysit-clone`,
            mode: { clone: true },
        } ) )
        expect( without_original.some( arg => arg.endsWith( `:/original` ) ) ).toBe( false )

    } )

    it( `isolates host agent profiles while preserving credential mounts`, () => {

        for( const agent of [ claude, codex, opencode ] ) {
            const credential_source = `/tmp/${ agent.name }-credential`
            const args = build_docker_command_args( make_options( {
                agent,
                mode: {
                    yolo: true,
                    ignore_host_agents_md: true,
                },
                creds_mounts: [
                    {
                        type: `volume`,
                        source: credential_source,
                        target: agent.container_paths.creds,
                    },
                    {
                        type: `env`,
                        key: `BABYSIT_TEST_CREDENTIAL`,
                        value: `available`,
                    },
                ],
                babysit_rc_path: `/tmp/host-profile-babysitrc`,
                include_loop_deadline: false,
            } ) )

            expect( args ).toContain( `${ credential_source }:${ agent.container_paths.creds }` )
            expect( args ).toContain( `BABYSIT_TEST_CREDENTIAL=available` )
            expect( args.some( arg => arg.endsWith( `:/home/node/.agents` ) ) ).toBe( false )
            expect( args.some( arg => arg.includes( `:${ agent.container_paths.user_globals_file }` ) ) ).toBe( false )
            expect( args.some( arg => arg.includes( BABYSIT_RC_CONTAINER_PATH ) ) ).toBe( false )
            expect( args.some( arg => arg.startsWith( `${ BABYSIT_HOST_RC_ENV }=` ) ) ).toBe( false )

            if( agent.name === `codex` ) {
                const config_mount = args.find( arg => arg.endsWith( `:/home/node/.codex` ) )
                const codex_home = config_mount.slice( 0, -`:/home/node/.codex`.length )
                const config = readFileSync( join( codex_home, `config.toml` ), `utf-8` )

                expect( existsSync( join( codex_home, `AGENTS.md` ) ) ).toBe( false )
                expect( config ).toContain( `[projects."/workspace"]` )
            }
        }

    } )

    it( `pre-creates nested file mountpoints inside tmpdir-backed config homes`, () => {

        const dir = mkdtempSync( join( tmpdir(), `babysit-nested-mount-` ) )

        try {

            expect( prepare_nested_file_mountpoint(
                [ { host: dir, container: `/home/node/.codex` } ],
                `/home/node/.codex/auth.json`
            ) ).toBe( true )

            const mountpoint = join( dir, `auth.json` )
            expect( existsSync( mountpoint ) ).toBe( true )
            expect( statSync( mountpoint ).mode & 0o777 ).toBe( 0o666 )

        } finally {
            rmSync( dir, { recursive: true, force: true } )
        }

    } )

    it( `escapes embedded single quotes in shell values`, () => {

        const cmd = build_docker_command( make_options( {
            agent: claude,
            agent_args: [ `--model`, `it's complicated` ],
        } ) )

        // 'foo'\''bar' is the POSIX way to embed a single quote in a single-quoted string
        expect( cmd ).toContain( `'it'\\''s complicated'` )

    } )

    it( `keeps initial prompts out of the docker command`, () => {

        for( const a of [ claude, codex, opencode ] ) {
            const cmd = build_docker_command( make_options( {
                agent: a,
                config: {
                    isolate_dependencies: false,
                    initial_prompt: `Use $HOME wisely`,
                },
            } ) )

            // Initial prompts are sent through tmux send-keys after launch, not
            // as shell-visible CLI args or env vars in the docker command.
            expect( cmd ).not.toContain( `Use $HOME wisely` )
            expect( cmd ).not.toContain( `--append-system-prompt` )
            expect( cmd ).not.toContain( `--prompt` )
            expect( cmd ).not.toContain( ` -i ` )
            expect( cmd ).not.toContain( `BABYSIT_SYSTEM_PROMPT` )
        }

    } )

    it( `pins each agent's home dir via its own env var`, () => {

        // CODEX_HOME / OPENCODE_CONFIG_DIR / CLAUDE_CONFIG_DIR
        // are baked into the docker run so the agent reads global
        // instructions from a path babysit controls.
        expect( build_docker_command( make_options( { agent: codex } ) ) )
            .toContain( `CODEX_HOME=/home/node/.codex` )

        expect( build_docker_command( make_options( { agent: opencode } ) ) )
            .toContain( `OPENCODE_CONFIG_DIR=/home/node/.config/opencode` )

        expect( build_docker_command( make_options( { agent: claude } ) ) )
            .toContain( `CLAUDE_CONFIG_DIR=/home/node/.claude` )

    } )

    it( `mounts host ~/.babysitrc read-only when present`, async () => {

        const dir = mkdtempSync( join( tmpdir(), `babysit-rc-` ) )
        const babysit_rc_path = join( dir, `.babysitrc` )

        try {
            writeFileSync( babysit_rc_path, `PLAIN_ASSIGNMENT=available\nexport EXPORTED_ASSIGNMENT=available\n` )

            await with_env( { [ BABYSIT_HOST_RC_ENV ]: undefined }, () => {

                const args = build_docker_command_args( make_options( {
                    babysit_rc_path,
                    include_agents_dir: false,
                    include_user_globals: false,
                    include_loop_deadline: false,
                } ) )

                expect( args ).toContain( `${ babysit_rc_path }:${ BABYSIT_RC_CONTAINER_PATH }:ro` )
                expect( args ).toContain( `${ BABYSIT_HOST_RC_ENV }=${ babysit_rc_path }` )

            } )

        } finally {
            rmSync( dir, { recursive: true, force: true } )
        }

    } )

    it( `names excluded rc variables for the entrypoint and keeps excluded git identity out`, async () => {

        const dir = mkdtempSync( join( tmpdir(), `babysit-rc-exclude-` ) )
        const babysit_rc_path = join( dir, `.babysitrc` )

        try {
            writeFileSync( babysit_rc_path, `GH_TOKEN=secret\nGIT_AUTHOR_EMAIL=me@example.com\n` )

            await with_env( { [ BABYSIT_HOST_RC_ENV ]: undefined, GIT_AUTHOR_EMAIL: `me@example.com`, GIT_AUTHOR_NAME: `Me` }, () => {

                const args = build_docker_command_args( make_options( {
                    babysit_rc_path,
                    mode: { yolo: true, env_exclude: [ `GH_TOKEN`, `GIT_AUTHOR_EMAIL` ] },
                } ) )

                expect( args ).toContain( `${ BABYSIT_RC_EXCLUDE_ENV }=GH_TOKEN,GIT_AUTHOR_EMAIL` )
                expect( args ).toContain( `GIT_AUTHOR_NAME=Me` )
                expect( args.some( arg => arg.startsWith( `GIT_AUTHOR_EMAIL=` ) ) ).toBe( false )
                // Values never reach the command line
                expect( args.join( ` ` ) ).not.toContain( `secret` )

            } )

        } finally {
            rmSync( dir, { recursive: true, force: true } )
        }

    } )

    it( `unsets excluded rc variables after sourcing, before the account file`, () => {

        const entrypoint = readFileSync( new URL( `../src/docker/assets/entrypoint.sh`, import.meta.url ), `utf8` )
        const sourced = entrypoint.indexOf( `source /home/node/.babysitrc` )
        const unset = entrypoint.indexOf( `IFS=, read -ra babysit_rc_excluded <<< "\${BABYSIT_RC_EXCLUDE:-}"` )

        expect( sourced ).toBeGreaterThan( -1 )
        expect( unset ).toBeGreaterThan( sourced )
        expect( unset ).toBeLessThan( entrypoint.indexOf( `.babysit-claude-account.env ]` ) )

    } )

    it( `does not source host ~/.babysitrc when agent profiles are isolated`, async () => {

        const dir = mkdtempSync( join( tmpdir(), `babysit-isolated-rc-` ) )
        const babysit_rc_path = join( dir, `.babysitrc` )

        try {
            writeFileSync( babysit_rc_path, `HOST_MODEL=host-preference\n` )

            await with_env( { [ BABYSIT_HOST_RC_ENV ]: undefined }, () => {

                const args = build_docker_command_args( make_options( {
                    mode: { ignore_host_agents_md: true },
                    babysit_rc_path,
                    include_agents_dir: false,
                    include_user_globals: false,
                    include_loop_deadline: false,
                    creds_mounts: [
                        { type: `env`, key: `OPENAI_API_KEY`, value: `credential` },
                    ],
                } ) )

                expect( args.some( arg => arg.includes( BABYSIT_RC_CONTAINER_PATH ) ) ).toBe( false )
                expect( args.some( arg => arg.startsWith( `${ BABYSIT_HOST_RC_ENV }=` ) ) ).toBe( false )
                expect( args ).toContain( `OPENAI_API_KEY=credential` )

            } )

        } finally {
            rmSync( dir, { recursive: true, force: true } )
        }

    } )

    it( `skips the babysit rc mount when the host file is absent`, async () => {

        await with_env( { [ BABYSIT_HOST_RC_ENV ]: undefined }, () => {

            const args = build_docker_command_args( make_options( {
                babysit_rc_path: `/tmp/definitely-missing-babysitrc`,
                include_agents_dir: false,
                include_user_globals: false,
                include_loop_deadline: false,
            } ) )

            expect( args.some( arg => arg.includes( BABYSIT_RC_CONTAINER_PATH ) ) ).toBe( false )

        } )

    } )

    it( `uses the carried host babysit rc path for nested Docker sessions`, async () => {

        await with_env( { [ BABYSIT_HOST_RC_ENV ]: `/Users/alice/.babysitrc` }, () => {

            const args = build_docker_command_args( make_options( {
                babysit_rc_path: `/home/node/.babysitrc`,
                include_agents_dir: false,
                include_user_globals: false,
                include_loop_deadline: false,
            } ) )

            expect( args ).toContain( `/Users/alice/.babysitrc:${ BABYSIT_RC_CONTAINER_PATH }:ro` )
            expect( args ).toContain( `${ BABYSIT_HOST_RC_ENV }=/Users/alice/.babysitrc` )

        } )

    } )

    it( `publishes requested ports before the Docker image`, () => {

        const args = build_docker_command_args( make_options( {
            ports: [ `80`, `663:12345` ],
            include_agents_dir: false,
            include_user_globals: false,
            include_loop_deadline: false,
        } ) )

        const image_index = args.indexOf( get_image_name() )
        const first_publish_index = args.indexOf( `-p` )

        expect( args ).toContain( `80:80` )
        expect( args ).toContain( `663:12345` )
        expect( first_publish_index ).toBeGreaterThan( -1 )
        expect( first_publish_index ).toBeLessThan( image_index )

        const published_ports = args
            .map( ( arg, index ) => arg === `-p` ? args[ index + 1 ] : null )
            .filter( Boolean )
        expect( published_ports ).toEqual( [ `80:80`, `663:12345` ] )

    } )

    it( `renders port publishes in the shell command`, () => {

        const cmd = build_docker_command( make_options( {
            ports: [ `663:12345` ],
            include_agents_dir: false,
            include_user_globals: false,
            include_loop_deadline: false,
        } ) )

        expect( cmd ).toContain( ` -p 663:12345 ` )

    } )

    it( `auto-applies Codex medium-effort and latest-model defaults`, () => {

        const cmd = build_docker_command( make_options( { agent: codex } ) )

        // Babysit pins the current frontier model and preferred effort.
        expect( cmd ).toContain( `--model gpt-6-astra` )
        // model_reasoning_effort is the real codex config key (not reasoning_effort).
        // The full-quoted form is shell_quote'd into a single arg by build_docker_command.
        expect( cmd ).toContain( `'model_reasoning_effort="medium"'` )

    } )

    it( `auto-applies Claude's recommended model and effort`, () => {

        const cmd = build_docker_command( make_options( { agent: claude } ) )

        // `opus` is the latest Opus on any login; Claude starts
        // with balanced reasoning.
        expect( cmd ).toContain( ` claude --dangerously-skip-permissions --model opus --effort medium` )

    } )

    it( `preserves explicit native model arguments without injecting a second model`, () => {

        for( const agent of [ codex, claude, opencode ] ) {
            const forms = [ [ `--model`, `chosen-model` ], [ `--model=chosen-model` ] ]
            if( agent.name !== `claude` ) forms.push( [ `-m`, `chosen-model` ], [ `-m=chosen-model` ] )
            if( agent.name === `codex` ) forms.push( [ `-mchosen-model` ] )

            for( const agent_args of forms ) {
                const args = build_docker_command_args( make_options( {
                    agent: { ...agent, defaults: { ...agent.defaults, model: () => {
                        throw new Error( `Explicit models must not resolve a fallback.` )
                    } } },
                    agent_args,
                } ) )
                const command = args.slice( args.lastIndexOf( agent.bin ) + 1 )

                expect( command.slice( -agent_args.length ) ).toEqual( agent_args )
                expect( command.filter( argument => /^--model(?:=|$)/.test( argument ) || /^-m/.test( argument ) ) ).toHaveLength( 1 )
            }
        }

    } )

    it( `keeps native resume model overrides intact`, () => {

        const agent_args = [ `resume`, `thread-id`, `--model`, `chosen-model` ]
        const args = build_docker_command_args( make_options( { agent: codex, agent_args } ) )
        expect( args.slice( -agent_args.length ) ).toEqual( agent_args )
        expect( args.filter( argument => argument === `--model` ) ).toHaveLength( 1 )
        expect( args ).not.toContain( codex.defaults.model )

    } )

    it( `preserves Claude defaults when option-looking tokens are required values`, () => {

        for( const option of [ `--append-system-prompt`, `--system-prompt`, `--name`, `-n`, `--agents` ] ) {
            const agent_args = [ option, `--model=sonnet` ]
            const args = build_docker_command_args( make_options( { agent: claude, agent_args } ) )
            expect( args ).toContain( claude.defaults.model )
            expect( args.slice( -agent_args.length ) ).toEqual( agent_args )
        }

    } )

    it( `finds Claude model flags after a required value containing --`, () => {

        const agent_args = [ `--append-system-prompt`, `--`, `--model`, `sonnet` ]
        const args = build_docker_command_args( make_options( { agent: claude, agent_args } ) )
        expect( args ).not.toContain( claude.defaults.model )
        expect( args.filter( argument => argument === `--model` ) ).toHaveLength( 1 )
        expect( args.slice( -agent_args.length ) ).toEqual( agent_args )

    } )

    it( `distinguishes required values from inline values and boolean or optional flags`, () => {

        for( const agent_args of [ [ `-p`, `--model`, `sonnet` ], [ `--resume`, `--model=sonnet` ], [ `--append-system-prompt=--`, `--model=sonnet` ] ] ) {
            const args = build_docker_command_args( make_options( { agent: claude, agent_args } ) )
            expect( args ).not.toContain( claude.defaults.model )
            expect( args.slice( -agent_args.length ) ).toEqual( agent_args )
        }
        const profile_args = [ `-p`, `work`, `--model`, `chosen-model` ]
        const args = build_docker_command_args( make_options( { agent: codex, agent_args: profile_args } ) )
        expect( args ).not.toContain( codex.defaults.model )
        expect( args.slice( -profile_args.length ) ).toEqual( profile_args )

    } )

    it( `does not mistake model text or positional arguments after -- for model options`, () => {

        for( const agent_args of [ [ `--`, `--model=literal-prompt` ], [ `--`, `-mliteral-prompt` ], [ `Explain --model=chosen-model` ], [ `-c`, `developer_instructions="Discuss --model"` ] ] ) {
            const args = build_docker_command_args( make_options( { agent: codex, agent_args } ) )
            expect( args ).toContain( codex.defaults.model )
            expect( args.slice( -agent_args.length ) ).toEqual( agent_args )
        }

    } )

    it( `disables codex's internal sandbox without bypassing approvals outside yolo`, () => {

        const cmd = build_docker_command( make_options( {
            agent: codex,
            mode: { yolo: false },
            modifiers: [],
        } ) )

        expect( cmd ).toContain( ` codex --sandbox danger-full-access --model gpt-6-astra` )
        expect( cmd ).not.toContain( `--dangerously-bypass-approvals-and-sandbox` )

    } )

    it( `renders exact native-id resume commands for each agent`, () => {

        const uuid = `019df81b-ce45-70f0-ab6e-3cbd64c83397`

        expect( build_docker_command( make_options( {
            agent: claude,
            agent_args: claude.flags.resume( uuid ),
        } ) ) ).toContain( ` claude --dangerously-skip-permissions --model opus --effort medium --resume ${ uuid }` )

        expect( build_docker_command( make_options( {
            agent: codex,
            agent_args: codex.flags.resume( uuid ),
        } ) ) ).toContain( ` codex --dangerously-bypass-approvals-and-sandbox --model gpt-6-astra -c 'model_reasoning_effort="medium"' resume ${ uuid }` )

        const opencode_session_id = `ses_66a71b6f4ffeq796jvvOpJQ04m`
        const opencode_args = build_docker_command_args( make_options( {
            agent: opencode,
            agent_args: opencode.flags.resume( opencode_session_id ),
            agent_context: {
                route: {},
                path_exists: () => true,
                read_file: () => JSON.stringify( {
                    openrouter: { type: `api`, key: `redacted` },
                } ),
            },
        } ) )

        expect( opencode_args.slice( -6 ) ).toEqual( [
            `opencode`,
            `--dangerously-skip-permissions`,
            `--model`, OPENCODE_OPENROUTER_DEFAULT_MODEL,
            `--session`, opencode_session_id,
        ] )

    } )

    it( `mounts persistent native resume state for every non-sandbox agent`, () => {

        expect( get_agent_state_mounts( claude, `/tmp/empty`, { yolo: true } ) ).toEqual( [
            { source: `babysit-claude-projects`, target: `/home/node/.claude/projects` },
            { source: `babysit-claude-plans`, target: `/home/node/.claude/plans` },
            { source: `babysit-claude-todos`, target: `/home/node/.claude/todos` },
        ] )

        const codex_cmd = build_docker_command( make_options( { agent: codex } ) )
        const codex_cmd_with_env = build_docker_command( make_options( {
            agent: codex,
            extra_env: codex.extra_env(),
        } ) )
        const opencode_cmd = build_docker_command( make_options( { agent: opencode } ) )

        expect( codex_cmd ).toContain( `:/home/node/.codex/sessions` )
        expect( codex_cmd ).toContain( `:/home/node/.codex/sqlite` )
        expect( codex_cmd_with_env ).toContain( `CODEX_SQLITE_HOME=/home/node/.codex/sqlite` )
        expect( opencode_cmd ).toContain( `:/home/node/.local/share/opencode` )

    } )

    it( `scopes non-Claude state volumes to the host-visible workspace`, async () => {

        await with_env( { BABYSIT_HOST_WORKSPACE: `/host/project` }, () => {
            const volume_name = build_agent_state_volume_name( `codex`, `sessions`, `/workspace/packages/app` )
            expect( volume_name ).toBe( build_agent_state_volume_name( `codex`, `sessions`, `/host/project/packages/app` ) )
            expect( volume_name ).toMatch( /^babysit-codex-sessions-[0-9a-f]{12}$/ )
        } )

    } )

    // Pinned names: a renamed volume strands every saved conversation
    it( `keeps the exact state volume names and order from adapter data`, () => {

        const scoped = `9c9eb14b4640` // sha256( '/tmp/empty' )
        for( const mode of [ {}, { yolo: true } ] ) {
            expect( get_agent_state_mounts( codex, `/tmp/empty`, mode ) ).toEqual( [
                { source: `babysit-codex-sessions-${ scoped }`, target: `/home/node/.codex/sessions` },
                { source: `babysit-codex-sqlite-${ scoped }`, target: `/home/node/.codex/sqlite` },
            ] )
            expect( get_agent_state_mounts( opencode, `/tmp/empty`, mode ) ).toEqual( [
                { source: `babysit-opencode-data-${ scoped }`, target: `/home/node/.local/share/opencode` },
            ] )
            // Claude's volumes are global: every workspace shares them
            expect( get_agent_state_mounts( claude, `/elsewhere`, mode ).map( mount => mount.source ) )
                .toEqual( [ `babysit-claude-projects`, `babysit-claude-plans`, `babysit-claude-todos` ] )
        }
        expect( get_agent_state_mounts( { name: `bare` }, `/tmp/empty` ) ).toEqual( [] )

    } )

    it( `skips persistent native resume state in sandbox mode`, () => {

        for( const a of [ claude, codex, opencode ] ) {
            expect( get_agent_state_mounts( a, `/tmp/empty`, { sandbox: true } ) ).toEqual( [] )
        }

    } )

    it( `mounts Codex config home before narrower auth mounts`, () => {

        const cmd = build_docker_command( make_options( {
            agent: codex,
            creds_mounts: [
                { type: `volume`, source: `/tmp/codex-auth.json`, target: `/home/node/.codex/auth.json` },
            ],
        } ) )

        const home_mount_index = cmd.indexOf( `:/home/node/.codex ` )
        const auth_mount_index = cmd.indexOf( `:/home/node/.codex/auth.json` )

        expect( home_mount_index ).toBeGreaterThan( -1 )
        expect( auth_mount_index ).toBeGreaterThan( home_mount_index )

    } )

    it( `renders read-only credential directory mounts`, () => {

        const cmd = build_docker_command( make_options( {
            agent: codex,
            creds_mounts: [
                { type: `volume`, source: `/tmp/gh-config`, target: `/home/node/.config/gh`, ro: true },
                { type: `env`, key: `GH_CONFIG_DIR`, value: `/home/node/.config/gh` },
                { type: `env`, key: `GH_TOKEN`, value: `fake-token` },
            ],
        } ) )

        expect( cmd ).toContain( `/tmp/gh-config:/home/node/.config/gh:ro` )
        expect( cmd ).toContain( `GH_CONFIG_DIR=/home/node/.config/gh` )
        expect( cmd ).toContain( `GH_TOKEN=fake-token` )

    } )

    it( `keeps staged credential files out of Docker create metadata`, () => {

        const args = build_docker_command_args( make_options( {
            creds_mounts: [
                {
                    type: `copy`,
                    source: `/tmp/private/hosts.yml`,
                    target: `/tmp/.babysit-gh-hosts.yml`,
                    cleanup: `/tmp/private`,
                },
            ],
        } ) )

        expect( args ).not.toContain( `--env-file` )
        expect( args.some( arg => arg.includes( `/tmp/private` ) ) ).toBe( false )
        expect( args.some( arg => arg.includes( `.babysit-gh-hosts.yml` ) ) ).toBe( false )

    } )

    it( `can mount credentials for inactive agents into the active agent container`, () => {

        const cmd = build_docker_command( make_options( {
            agent: codex,
            creds_mounts: [
                { type: `volume`, source: `/tmp/claude-creds.json`, target: `/home/node/.claude/.credentials.json` },
                { type: `volume`, source: `/tmp/codex-auth.json`, target: `/home/node/.codex/auth.json` },
                { type: `volume`, source: `/tmp/opencode-auth.json`, target: `/home/node/.local/share/opencode/auth.json` },
            ],
        } ) )

        expect( cmd ).toContain( `/tmp/claude-creds.json:/home/node/.claude/.credentials.json` )
        expect( cmd ).toContain( `/tmp/codex-auth.json:/home/node/.codex/auth.json` )
        expect( cmd ).toContain( `/tmp/opencode-auth.json:/home/node/.local/share/opencode/auth.json` )

    } )

    it( `does not bind-mount claude's writable session dirs in sandbox mode`, () => {

        // RO-mounting projects/plans/todos in sandbox would crash claude on its
        // first session-state write — sandbox should let claude write
        // ephemerally inside the container instead.
        const cmd = build_docker_command( make_options( {
            agent: claude,
            mode: { sandbox: true },
            modifiers: [ `sandbox` ],
        } ) )

        expect( cmd ).not.toContain( `/home/node/.claude/projects` )
        expect( cmd ).not.toContain( `/home/node/.claude/plans` )
        expect( cmd ).not.toContain( `/home/node/.claude/todos` )

    } )

    it( `mounts ~/.agents read-write with --group-add when present`, async () => {

        // The host directory is often owned by a uid/gid that doesn't match
        // the container's `node` user. RO mounting silently broke reads under
        // restrictive group perms; RW + supplementary group means the agent
        // can read AND persist memories/skills back, with files inheriting the
        // host gid (via SGID on the dir) so they stay editable on the host.
        const { existsSync, statSync } = await import( `fs` )
        const { homedir } = await import( `os` )
        const { join } = await import( `path` )

        const real_agents = join( homedir(), `.agents` )
        if( !existsSync( real_agents ) ) return // host has no ~/.agents — nothing to assert

        const cmd = build_docker_command( make_options() )
        expect( cmd ).toContain( `:/home/node/.agents ` ) // mount target without :ro
        expect( cmd ).not.toContain( `/home/node/.agents:ro` )
        const { gid } = statSync( real_agents )
        expect( cmd ).toContain( `--group-add ${ gid }` )

    } )

    it( `mounts the host Docker socket when --docker is enabled`, () => {

        const tmpdir_path = mkdtempSync( join( tmpdir(), `babysit-docker-socket-` ) )
        const socket_path = join( tmpdir_path, `docker.sock` )

        try {
            writeFileSync( socket_path, `` )
            chmodSync( socket_path, 0o660 )

            const cmd = build_docker_command( make_options( {
                mode: { yolo: true, docker: true },
                modifiers: [ `yolo`, `docker` ],
                docker_socket_path: socket_path,
            } ) )

            expect( cmd ).toContain( `${ socket_path }:/var/run/docker.sock` )
            expect( cmd ).toContain( `DOCKER_HOST=unix:///var/run/docker.sock` )
            expect( cmd ).toContain( `BABYSIT_DOCKER=1` )
            expect( cmd ).toContain( `BABYSIT_HOST_WORKSPACE=/tmp/empty` )
            expect( cmd ).toContain( `BABYSIT_MODIFIERS=yolo·docker` )
        } finally {
            rmSync( tmpdir_path, { recursive: true, force: true } )
        }

    } )

    it( `mounts the shared iOS pairing volume when --ios is enabled`, () => {

        const cmd = build_docker_command( make_options( { mode: { ios: true }, modifiers: [ `ios` ] } ) )

        expect( cmd ).toContain( `babysit-ios:/opt/babysit-ios` )
        expect( cmd ).toContain( `BABYSIT_IOS=1` )
        expect( cmd ).not.toContain( `babysit-adb` )

        const plain = build_docker_command( make_options( {} ) )
        expect( plain ).not.toContain( `babysit-ios` )
        expect( plain ).not.toContain( `BABYSIT_IOS` )

    } )

    it( `mounts the shared adb key volume and host route when --adb is enabled`, () => {

        const cmd = build_docker_command( make_options( { mode: { adb: true }, modifiers: [ `adb` ] } ) )

        expect( cmd ).toContain( `babysit-adb:/opt/babysit-adb` )
        expect( cmd ).toContain( `--add-host host.docker.internal:host-gateway` )
        expect( cmd ).toContain( `BABYSIT_ADB=1` )

        const plain = build_docker_command( make_options( {} ) )
        expect( plain ).not.toContain( `babysit-adb` )
        expect( plain ).not.toContain( `BABYSIT_ADB` )

    } )

    it( `extracts local Unix sockets from DOCKER_HOST`, () => {

        expect( docker_host_socket_path( `unix:///tmp/docker.sock` ) ).toBe( `/tmp/docker.sock` )
        expect( docker_host_socket_path( `tcp://127.0.0.1:2375` ) ).toBe( null )
        expect( docker_host_socket_path( `` ) ).toBe( null )

    } )

    it( `reports when the Docker daemon is reachable`, () => {

        const status = docker_daemon_status( {
            spawn_sync: ( cmd, args, options ) => {
                expect( cmd ).toBe( `docker` )
                expect( args ).toEqual( [ `version`, `--format`, `{{.Server.Version}}` ] )
                expect( options.stdio ).toEqual( [ `ignore`, `pipe`, `pipe` ] )

                return { status: 0, stdout: `26.1.0\n` }
            },
        } )

        expect( status ).toEqual( { available: true, id: null, version: `26.1.0` } )

    } )

    it( `surfaces Docker daemon connection errors`, () => {

        const status = docker_daemon_status( {
            spawn_sync: () => ( {
                status: 1,
                stderr: `Cannot connect to the Docker daemon\n`,
            } ),
        } )

        expect( status ).toEqual( {
            available: false,
            reason: `Cannot connect to the Docker daemon`,
        } )

    } )

    it( `reports Docker spawn errors`, () => {

        const status = docker_daemon_status( {
            spawn_sync: () => ( {
                error: new Error( `docker not found` ),
            } ),
        } )

        expect( status ).toEqual( {
            available: false,
            reason: `docker not found`,
        } )

    } )

    it( `resolves Docker Desktop's macOS user socket`, () => {

        const socket_path = `/Users/mentor/.docker/run/docker.sock`

        expect( resolve_docker_socket_path( {
            env: {},
            home: `/Users/mentor`,
            platform: `darwin`,
            exists: path => path === socket_path,
            spawn_sync: () => ( { status: 1 } ),
        } ) ).toBe( socket_path )

    } )

    it( `resolves a local Unix socket from DOCKER_HOST`, () => {

        const socket_path = `/tmp/custom-docker.sock`

        expect( resolve_docker_socket_path( {
            env: { DOCKER_HOST: `unix://${ socket_path }` },
            exists: path => path === socket_path,
            spawn_sync: () => {
                throw new Error( `Docker context should not be inspected when DOCKER_HOST exists` )
            },
        } ) ).toBe( socket_path )

    } )

    it( `prefers the active Docker context over the default socket`, () => {

        const socket_path = `/Users/mentor/.docker/context/docker.sock`

        expect( resolve_docker_socket_path( {
            env: {},
            home: `/Users/mentor`,
            platform: `darwin`,
            exists: path => path === socket_path || path === `/var/run/docker.sock`,
            spawn_sync: () => ( {
                status: 0,
                stdout: `unix://${ socket_path }\n`,
            } ),
        } ) ).toBe( socket_path )

    } )

    it( `falls back to the active Docker context socket`, () => {

        const socket_path = `/Users/mentor/.docker/custom/docker.sock`

        expect( resolve_docker_socket_path( {
            env: {},
            home: `/Users/mentor`,
            platform: `darwin`,
            exists: path => path === socket_path,
            spawn_sync: () => ( {
                status: 0,
                stdout: `unix://${ socket_path }\n`,
            } ),
        } ) ).toBe( socket_path )

    } )

    it( `can run docker through sudo for containerized E2E hosts`, async () => {
        await with_env( { BABYSIT_DOCKER_USE_SUDO: `1` }, () => {
            const cmd = build_docker_command( make_options() )
            expect( cmd.startsWith( `sudo docker run` ) ).toBe( true )
        } )
    } )

    it( `labels and forwards E2E metadata when present`, async () => {
        await with_env( {
            BABYSIT_E2E_RUN_ID: `run-123`,
            BABYSIT_E2E_SIBLING_IMAGE: `babysit:e2e-fake`,
            BABYSIT_DOCKER_IMAGE: `babysit:e2e-fake`,
        }, () => {
            const cmd = build_docker_command( make_options() )
            expect( cmd ).toContain( `--label babysit.e2e_run=run-123` )
            expect( cmd ).toContain( `BABYSIT_E2E_RUN_ID=run-123` )
            expect( cmd ).toContain( `BABYSIT_E2E_SIBLING_IMAGE=babysit:e2e-fake` )
            expect( cmd ).toContain( ` babysit:e2e-fake ` )
        } )
    } )

    it( `maps nested /workspace paths back to the host workspace`, () => {

        const previous = process.env.BABYSIT_HOST_WORKSPACE
        process.env.BABYSIT_HOST_WORKSPACE = `/host/project`

        try {
            expect( resolve_workspace_mount_source( `/workspace` ) ).toBe( `/host/project` )
            expect( resolve_workspace_mount_source( `/workspace/packages/app` ) ).toBe( `/host/project/packages/app` )
            expect( resolve_workspace_mount_source( `/tmp/other` ) ).toBe( `/tmp/other` )
        } finally {
            if( previous === undefined ) delete process.env.BABYSIT_HOST_WORKSPACE
            else process.env.BABYSIT_HOST_WORKSPACE = previous
        }

    } )

    it( `maps all /workspace bind mount sources back to the host workspace`, async () => {
        await with_env( { BABYSIT_HOST_WORKSPACE: `/host/project` }, () => {
            const cmd = build_docker_command( make_options( {
                workspace: `/workspace/e2e`,
                creds_mounts: [
                    { type: `volume`, source: `/workspace/tmp/auth.json`, target: `/home/node/.codex/auth.json` },
                ],
            } ) )

            expect( cmd ).toContain( `/host/project/e2e:/workspace` )
            expect( cmd ).toContain( `/host/project/tmp/auth.json:/home/node/.codex/auth.json` )
        } )
    } )

} )

describe( `dependency-volume detection`, () => {

    // Importing inside the test keeps the module lookup explicit
    it( `detects bun.lock (Bun 1.2+ text format) as a Node project`, async () => {

        const { detect_dependency_volumes } = await import( `../src/docker/volumes.js` )
        const { mkdtempSync, writeFileSync, rmSync } = await import( `fs` )
        const { join: pjoin } = await import( `path` )
        const { tmpdir: ostmp } = await import( `os` )

        const dir = mkdtempSync( pjoin( ostmp(), `babysit-buntest-` ) )
        try {
            writeFileSync( pjoin( dir, `bun.lock` ), `# bun lockfile` )
            const volumes = detect_dependency_volumes( dir )
            const node_volume = volumes.find( v => v.container_path === `/workspace/node_modules` )
            expect( node_volume ).toBeDefined()
        } finally {
            rmSync( dir, { recursive: true, force: true } )
        }

    } )

} )
