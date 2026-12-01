import { describe, expect, it } from 'bun:test'
import { tmpdir } from 'node:os'

import { host_judge } from '../src/cli/monitor.js'
import { judge_session } from '../src/babysit/judge.js'

describe( `host watchdog judge`, () => {

    it( `uses the session's own account in a scrubbed host env and the recorded binary`, () => {
        const judge = host_judge( { claude_account: `work`, env_exclude: [ `SECRET` ], host_launch: { agent_bin: `/opt/claude` } }, {
            env: { PATH: `/usr/bin`, ANTHROPIC_API_KEY: `user-key`, SECRET: `x`, TMUX: `t` },
            accounts: () => [ { name: `default`, token: `rc` }, { name: `work`, token: `work-token` } ],
        } )
        expect( judge.claude_bin ).toBe( `/opt/claude` )
        expect( judge.env ).toMatchObject( { PATH: `/usr/bin`, CLAUDE_CODE_OAUTH_TOKEN: `work-token` } )
        for( const key of [ `ANTHROPIC_API_KEY`, `SECRET`, `TMUX` ] ) expect( judge.env[ key ] ).toBeUndefined()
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
