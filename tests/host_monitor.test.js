import { describe, expect, it } from 'bun:test'
import { tmpdir } from 'node:os'

import { host_judge, session_archiver } from '../src/cli/monitor.js'
import { judge_session } from '../src/babysit/judge.js'

describe( `host watchdog judge`, () => {

    const seams = ( overrides = {} ) => ( {
        env: { PATH: `/usr/bin:/home/u/.babysit/run/x/bin`, ANTHROPIC_API_KEY: `user-key`, SECRET: `x`, TMUX: `t` },
        accounts: () => [ { name: `default`, token: `rc` }, { name: `work`, token: `work-token` } ],
        resolve_bin: () => `/usr/bin/claude`,
        route: () => null,
        run_root: `/home/u/.babysit/run`,
        ...overrides,
    } )

    it( `uses the session's own account in a scrubbed host env and the real claude from PATH`, () => {
        const judge = host_judge( { claude_account: `work`, env_exclude: [ `SECRET` ], host_launch: { agent_bin: `/opt/claude` } }, seams() )
        expect( judge.claude_bin ).toBe( `/usr/bin/claude` )
        expect( judge.env ).toMatchObject( { CLAUDE_CODE_OAUTH_TOKEN: `work-token` } )
        for( const key of [ `ANTHROPIC_API_KEY`, `SECRET`, `TMUX` ] ) expect( judge.env[ key ] ).toBeUndefined()
    } )

    it( `a codex session resolves claude from PATH past session bin dirs, never host_launch.agent_bin`, () => {
        const resolved = []
        const resolve_bin = ( ...args ) => resolved.push( args ) && `/usr/bin/claude`
        const judge = host_judge( { agent: `codex`, claude_account: `work`, host_launch: { agent_bin: `/usr/bin/codex` } }, seams( { resolve_bin } ) )
        expect( judge.claude_bin ).toBe( `/usr/bin/claude` )
        expect( resolved ).toEqual( [ [ `claude`, `/usr/bin:/home/u/.babysit/run/x/bin`, { run_root: `/home/u/.babysit/run` } ] ] )
    } )

    it( `is explicitly unavailable without a real claude or a Claude login`, () => {
        expect( host_judge( { claude_account: `work` }, seams( { resolve_bin: () => null } ) ) ).toEqual( { unavailable: `no claude on PATH` } )
        expect( host_judge( { claude_account: null }, seams() ) ).toEqual( { unavailable: `no Claude login` } )
        expect( host_judge( { claude_account: `gone` }, seams() ) ).toEqual( { unavailable: `no Claude login` } )
        // A configured API route is a login
        expect( host_judge( { claude_account: null }, seams( { route: () => `ANTHROPIC_API_KEY` } ) ).claude_bin ).toBe( `/usr/bin/claude` )
    } )

    it( `an unavailable host judge gives no verdict and never falls through to Docker`, async () => {
        const calls = []
        const verdict = await judge_session( { container_id: null, screen: `idle`, status: `idle`, quiet_minutes: 5, host: { unavailable: `no claude on PATH` } }, {
            run_command: async ( command, args ) => calls.push( [ command, ...args ] ) && `{"nudge": true, "reason": "stalled"}`,
        } )
        expect( verdict ).toBeNull()
        expect( calls ).toEqual( [] )
    } )

    it( `runs claude -p locally from /tmp, detached, without docker or codex`, async () => {
        const calls = []
        const verdict = await judge_session( { screen: `idle`, status: `idle`, quiet_minutes: 5, host: { env: { A: `1` }, claude_bin: `/opt/claude` } }, {
            run_command: async ( command, args, options, timeout ) => {
                calls.push( { command, args, options, timeout } )
                return `{"nudge": true, "reason": "stalled"}`
            },
        } )
        expect( verdict ).toEqual( { nudge: true, reason: `stalled`, judge: `claude` } )
        expect( calls ).toHaveLength( 1 )
        expect( calls[ 0 ] ).toMatchObject( { command: `/opt/claude`, options: { env: { A: `1` }, cwd: tmpdir(), detached: true } } )
        expect( calls[ 0 ].args.slice( 0, 1 ) ).toEqual( [ `-p` ] )
    } )

    it( `gives up quietly when the host judge fails`, async () => {
        const verdict = await judge_session( { screen: ``, status: `idle`, quiet_minutes: 5, host: { env: {} } }, {
            run_command: async () => {
                throw new Error( `boom` )
            },
        } )
        expect( verdict ).toBeNull()
    } )

} )

describe( `host transcript archiver`, () => {

    it( `starts for a host session and archives its latest record`, () => {
        const record = { babysit_id: `h1`, runtime: `host`, agent: `codex` }
        const started = []
        session_archiver( record, {
            load: id => ( { ...record, babysit_id: id, agent_session_id: `native` } ),
            start: current => started.push( current() ),
        } )
        expect( started ).toEqual( [ { ...record, agent_session_id: `native` } ] )
    } )

} )
