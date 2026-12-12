import { describe, it, expect } from 'bun:test'
import { get_agent, SUPPORTED_AGENTS, is_agent, retired_agent_message } from '../src/agents/index.js'
import { extract_session_id } from '../src/sessions/extract.js'

describe( `agent registry`, () => {

    it( `supports four agents`, () => {
        expect( SUPPORTED_AGENTS ).toEqual( [ `claude`, `codex`, `opencode`, `antigravity` ] )
    } )

    it( `resolves the agy alias to Antigravity`, () => {
        expect( get_agent( `agy` ) ).toBe( get_agent( `antigravity` ) )
        expect( is_agent( `agy` ) ).toBe( true )
    } )

    it( `returns null for unknown agent`, () => {
        expect( get_agent( `unknown` ) ).toBeNull()
    } )

    it( `identifies known agents`, () => {
        expect( is_agent( `claude` ) ).toBe( true )
        expect( is_agent( `invalid` ) ).toBe( false )
    } )

} )

describe( `agent session id capture`, () => {

    const uuid = `019df81b-ce45-70f0-ab6e-3cbd64c83397`

    it( `captures Claude status and resume-hint ids`, () => {
        const claude = get_agent( `claude` )
        expect( extract_session_id( `Session ID: ${ uuid }`, claude.session_id_pattern ) ).toBe( uuid )
        expect( extract_session_id( `To continue, run claude --resume ${ uuid }`, claude.session_id_pattern ) ).toBe( uuid )
    } )

    it( `captures Codex resume hints`, () => {
        const codex = get_agent( `codex` )
        expect( extract_session_id( `To continue this session, run codex resume ${ uuid }`, codex.session_id_pattern ) ).toBe( uuid )
        expect( extract_session_id( `Session ID: ${ uuid }`, codex.session_id_pattern ) ).toBe( uuid )
    } )

    it( `captures OpenCode ses_ ids`, () => {
        const opencode = get_agent( `opencode` )
        const opencode_id = `ses_66a71b6f4ffeq796jvvOpJQ04m`

        expect( extract_session_id( `opencode --session ${ opencode_id }`, opencode.session_id_pattern ) ).toBe( opencode_id )
        expect( extract_session_id( `Session ID: ${ opencode_id }`, opencode.session_id_pattern ) ).toBe( opencode_id )
    } )

} )

describe( `agent adapter shape`, () => {

    for( const name of SUPPORTED_AGENTS ) {

        describe( name, () => {

            const agent = get_agent( name )

            it( `has required fields`, () => {
                expect( agent.name ).toBe( name )
                expect( typeof agent.bin ).toBe( `string` )
                expect( agent.credentials ).toBeDefined()
                expect( agent.flags ).toBeDefined()
                expect( agent.session_id_pattern ).toBeInstanceOf( RegExp )
            } )

            it( `has skip_permissions flag`, () => {
                expect( typeof agent.flags.skip_permissions ).toBe( `function` )
            } )

            it( `has extra_env function`, () => {
                expect( typeof agent.extra_env ).toBe( `function` )
                expect( typeof agent.extra_env() ).toBe( `object` )
            } )

            it( `has credentials for both platforms`, () => {
                expect( agent.credentials.sources.darwin.length ).toBeGreaterThan( 0 )
                expect( agent.credentials.sources.linux.length ).toBeGreaterThan( 0 )
            } )

        } )

    }

} )

describe( `credential coverage`, () => {

    // Each adapter must expose a credential source the platform layer can load.
    // Symptom of forgetting this: babysit launches the agent in the container
    // unauthenticated even though the user logged in on the host. Was true for
    // Codex OAuth and OpenCode on Darwin before the fix.

    const claude = get_agent( `claude` )
    const codex = get_agent( `codex` )
    const opencode = get_agent( `opencode` )

    it( `codex pins its SQLite home only inside Docker`, () => {
        // /home/node is the container's home; host Codex keeps its own paths
        expect( codex.extra_env() ).toEqual( { CODEX_SQLITE_HOME: `/home/node/.codex/sqlite` } )
        expect( codex.extra_env( { yolo: true } ) ).toEqual( { CODEX_SQLITE_HOME: `/home/node/.codex/sqlite` } )
        expect( codex.extra_env( { host: true } ) ).toEqual( {} )
    } )

    it( `codex resolves the OAuth auth.json file from host CODEX_HOME`, () => {
        // codex login writes to `${CODEX_HOME}/auth.json` when CODEX_HOME is
        // set. Hardcoding ~/.codex/auth.json silently mounts stale creds for
        // users who keep Codex state somewhere else.
        const original_codex_home = process.env.CODEX_HOME

        try {

            delete process.env.CODEX_HOME
            expect( codex.credentials.sources.darwin[0].file() ).toBe( `~/.codex/auth.json` )
            expect( codex.credentials.sources.linux[0].file() ).toBe( `~/.codex/auth.json` )

            process.env.CODEX_HOME = `/tmp/host-codex-home/`
            expect( codex.credentials.sources.darwin[0].file() ).toBe( `/tmp/host-codex-home/auth.json` )
            expect( codex.credentials.sources.linux[0].file() ).toBe( `/tmp/host-codex-home/auth.json` )

        } finally {
            if( original_codex_home === undefined ) delete process.env.CODEX_HOME
            else process.env.CODEX_HOME = original_codex_home
        }

        // env-key fallback for API-key users stays available
        expect( codex.credentials.env_key ).toBe( `CODEX_API_KEY` )
        expect( codex.credentials.file_required ).toBe( true )
    } )

    it( `claude reads the Keychain before its /login file on macOS, the file on Linux`, () => {
        expect( claude.credentials.env_key ).toBe( `CLAUDE_CODE_OAUTH_TOKEN` )
        expect( claude.credentials.sources.darwin ).toEqual( [ { keychain: `Claude Code-credentials` }, { file: `~/.claude/.credentials.json` } ] )
        expect( claude.credentials.sources.linux ).toEqual( [ { file: `~/.claude/.credentials.json` } ] )
    } )

    it( `opencode declares its file path on darwin (no Keychain — opencode does not use it)`, () => {
        // opencode stores tokens in a plain file even on macOS. Pre-fix, darwin
        // adapter only handled keychain_service + fallback_file, so opencode's
        // creds were silently skipped.
        expect( opencode.credentials.sources.darwin ).toEqual( [ { file: `~/.local/share/opencode/auth.json` } ] )
        expect( opencode.credentials.sources.linux ).toEqual( [ { file: `~/.local/share/opencode/auth.json` } ] )
    } )

    it( `each agent declares a container target for its credential file`, () => {
        // The darwin/linux setup_credentials code stages the host tmpfile at
        // agent.container_paths.creds — null targets silently drop the file.
        expect( claude.container_paths.creds ).toBe( `/home/node/.claude/.credentials.json` )
        expect( codex.container_paths.creds ).toBe( `/home/node/.codex/auth.json` )
        expect( opencode.container_paths.creds ).toBe( `/home/node/.local/share/opencode/auth.json` )
    } )

    it( `each credential mount target is an absolute container path`, () => {
        // Targets must be absolute and container-local — relative paths confuse
        // docker's bind-mount, and host paths would point at user files.
        for( const a of [ claude, codex, opencode ] ) {
            expect( a.container_paths.creds.startsWith( `/home/node/` ) ).toBe( true )
        }
    } )

} )

describe( `Claude login staging`, () => {

    it( `stages only the setup-token: no adapter refreshes on --version, Claude's host /login stays home`, () => {
        expect( SUPPORTED_AGENTS.filter( name => get_agent( name ).credential_preflight ) ).toEqual( [] )
        expect( SUPPORTED_AGENTS.filter( name => get_agent( name ).credentials?.stage_host_login === false ) ).toEqual( [ `claude` ] )
    } )

} )

describe( `model defaults`, () => {

    // OpenCode resolves a current model against the authenticated provider.

    it( `opencode resolves the frontier model through the authenticated provider`, () => {
        const resolve_model = get_agent( `opencode` ).defaults.model

        expect( typeof resolve_model ).toBe( `function` )
        expect( resolve_model( {
            route: {},
            path_exists: () => true,
            read_file: () => JSON.stringify( {
                openrouter: { type: `api`, key: `redacted` },
            } ),
        } ) ).toBe( `openrouter/openai/gpt-5.6-sol` )
    } )

    it( `claude pins its preferred model; codex leaves the model to Codex`, () => {
        expect( get_agent( `claude` ).defaults.model ).toBe( `opus` )
        expect( get_agent( `claude` ).defaults.effort ).toBe( `medium` )
        // Codex picks its own newest default; a pinned slug goes stale
        expect( get_agent( `codex` ).defaults.model ).toBeUndefined()
        expect( get_agent( `codex` ).defaults.effort ).toBe( `medium` )
    } )

} )

describe( `retired agents`, () => {

    it( `are no longer registered`, () => {
        for( const name of [ `gemini` ] ) {
            expect( get_agent( name ) ).toBeNull()
            expect( is_agent( name ) ).toBe( false )
            expect( retired_agent_message( name ) ).toContain( `support was removed` )
        }
        expect( retired_agent_message( `claude` ) ).toBeNull()
    } )

} )
