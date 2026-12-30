import { afterEach, beforeEach, describe, expect, it } from 'bun:test'
import { existsSync, mkdtempSync, readFileSync, rmSync, statSync, writeFileSync } from 'fs'
import { tmpdir } from 'os'
import { join } from 'path'

import { create_account_switcher } from '../src/babysit/account_switch.js'
import { list_claude_accounts, refuse_unusable_account, resolve_launch_account, save_account } from '../src/cli/claude_accounts.js'
import { folder_logins, latest_agent_session } from '../src/cli/start.js'
import { refuse_lookalike } from '../src/subscriptions/manage.js'
import { adopt_managed_token, drop_claude_token, has_managed_token, save_claude_token } from '../src/cli/claude_token.js'
import { setup_credentials } from '../src/credentials/index.js'
import { get_agent } from '../src/agents/index.js'
import { get_agent_state_mounts } from '../src/docker/run.js'
import { collect_usage } from '../src/docker/assets/usage/command.mjs'
import { choose_login, launch_logins, list_logins, login_file, login_readings, remove_login, save_login, session_account, session_logins } from '../src/subscriptions/logins.js'
import { apply_ranking, forget_ranked, pick_ranked, read_ranking, save_order, save_paused } from '../src/subscriptions/rank.js'
import { create_signins, link_in, token_in } from '../src/subscriptions/signin.js'
import { validate_host_request } from '../src/web_bridge/protocol.js'

let root

beforeEach( () => root = mkdtempSync( join( tmpdir(), `babysit-subscriptions-` ) ) )
afterEach( () => rmSync( root, { recursive: true, force: true } ) )

const names = list => list.map( ( { name } ) => name )
const ok = ( name, headroom ) => ( { name, status: `ok`, headroom } )
const jwt = `x.${ Buffer.from( JSON.stringify( { exp: 4_000_000_000 } ) ).toString( `base64url` ) }.x`
const codex_login = who => JSON.stringify( { tokens: { access_token: jwt, refresh_token: who, account_id: who } } )

it( `resume without an id goes on with the folder's newest thread of that agent and person`, () => {
    const at = ( agent, pwd, day, more = {} ) => ( { agent, pwd, started_at: `2026-12-${ day }T00:00:00.000Z`, ...more } )
    const sessions = () => [ at( `codex`, `/a`, 10, { id: 1 } ), at( `codex`, `/a`, 12, { id: 2 } ), at( `codex`, `/b`, 20 ), at( `claude`, `/a`, 21 ), at( `codex`, `/a`, 22, { owner: `u_aaaaaaaaaaaa` } ) ]
    expect( latest_agent_session( `codex`, `/a`, undefined, sessions ).id ).toBe( 2 )
    expect( latest_agent_session( `codex`, `/c`, undefined, sessions ) ).toBeNull()
    const mixed = () => [ ...sessions(), at( `codex`, `/a`, 23, { logins: { codex: `work` } } ), at( `codex`, `/a`, 24, { logins: { codex: `lab` }, modifiers: [ `sandbox` ] } ) ]
    expect( folder_logins( `codex`, `/a`, undefined, mixed ) ).toEqual( [ `default`, `work` ] )
} )

it( `a Claude subscription can't have an agent's name: grants list both`, () => {
    expect( () => save_account( `codex`, `sk-ant-oat01-x`, { path: join( root, `accounts.json` ) } ) ).toThrow( `agent's name` )
} )

it( `names that differ in case only are one subscription`, () => {
    expect( () => refuse_lookalike( `antigravity`, `Work`, [ `work` ] ) ).toThrow( `named work` )
    expect( () => refuse_lookalike( `antigravity`, `work`, [ `work`, `home` ] ) ).not.toThrow()
} )

it( `a token saved to the rc later reaches a running process, a set one stays`, () => {
    const path = join( root, `rc` )
    save_claude_token( `sk-ant-oat01-new`, { path } )
    const env = {}
    adopt_managed_token( { path, env } )
    expect( env ).toEqual( { CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat01-new` } )
    const other = { CLAUDE_CODE_OAUTH_TOKEN: `own` }
    adopt_managed_token( { path, env: other } )
    expect( other.CLAUDE_CODE_OAUTH_TOKEN ).toBe( `own` )
} )

it( `a paused account is refused before a restart closes the thread`, () => {
    const list = () => [ { name: `work`, paused: true }, { name: `home`, paused: false } ]
    expect( () => refuse_unusable_account( `work`, { list } ) ).toThrow( `paused` )
    expect( () => refuse_unusable_account( `gone`, { list } ) ).toThrow( `Unknown` )
    expect( () => refuse_unusable_account( `home`, { list } ) ).not.toThrow()
} )

it( `an added Antigravity login gets its own state volume, which holds the token; Codex keeps its login outside`, () => {
    const source = ( agent, login ) => get_agent_state_mounts( get_agent( agent ), `/dev/app`, {}, undefined, login ).map( mount => mount.source )
    expect( source( `antigravity`, `default` ) ).toEqual( source( `antigravity` ) )
    expect( source( `antigravity`, `work` ) ).toEqual( source( `antigravity` ).map( name => name.replace( `-state-`, `-state-login-work-` ) ) )
    // The owner stays last, where usage stats read it
    expect( get_agent_state_mounts( get_agent( `antigravity` ), `/dev/app`, {}, `u_aaaaaaaaaaaa`, `work` )[ 0 ].source ).toMatch( /-login-work-.*-u_a{12}$/ )
    expect( source( `codex`, `work` ) ).toEqual( source( `codex` ) )
} )

describe( `ranking`, () => {

    it( `keeps order and pauses per agent, new names last, and forgets a removed one`, () => {
        const path = join( root, `subscriptions.json` )
        save_order( `claude`, [ `work`, `default` ], { path } )
        save_paused( `claude`, `default`, true, { path } )
        save_paused( `codex`, `work`, true, { path } )

        const ranked = apply_ranking( `claude`, [ { name: `default` }, { name: `new` }, { name: `work` } ], read_ranking( { path } ) )
        expect( ranked ).toEqual( [ { name: `work`, paused: false }, { name: `default`, paused: true }, { name: `new`, paused: false } ] )

        forget_ranked( `claude`, `default`, { path } )
        expect( read_ranking( { path } ) ).toMatchObject( { order: { claude: [ `work` ] }, paused: { claude: [], codex: [ `work` ] } } )
    } )

    it( `refuses to write over a broken file`, () => {
        const path = join( root, `subscriptions.json` )
        writeFileSync( path, `{ half` )
        expect( () => save_paused( `claude`, `work`, true, { path } ) ).toThrow()
        expect( readFileSync( path, `utf8` ) ).toBe( `{ half` )
    } )

    it( `picks the first with room, else the one with most`, () => {
        expect( pick_ranked( [ ok( `a`, 20 ), ok( `b`, 90 ) ] ).name ).toBe( `a` )
        expect( pick_ranked( [ ok( `a`, 4 ), ok( `b`, 90 ) ] ).name ).toBe( `b` )
        expect( pick_ranked( [ ok( `a`, 1 ), ok( `b`, 3 ) ] ).name ).toBe( `b` )
        const unread = { name: `a`, status: `unknown`, headroom: null }
        expect( pick_ranked( [ unread, ok( `b`, 90 ) ] ).name ).toBe( `b` )
        expect( pick_ranked( [ unread, ok( `b`, 90 ) ], { unknown_ok: true } ).name ).toBe( `a` )
        expect( pick_ranked( [ unread ] ) ).toBeNull()
    } )

} )

describe( `Claude accounts`, () => {

    const ranking = { order: { claude: [ `work`, `default` ] }, paused: { claude: [ `work` ] } }
    const accounts = [ { name: `work`, paused: true }, { name: `default`, paused: false }, { name: `home`, paused: false } ]

    it( `lists by rank and marks the paused`, () => {
        const path = join( root, `accounts.json` )
        writeFileSync( path, JSON.stringify( { version: 1, accounts: { work: { token: `t1` } } } ) )
        const list = list_claude_accounts( { env: { CLAUDE_CODE_OAUTH_TOKEN: `t0` }, path, rc_path: join( root, `rc` ), ranking } )
        expect( list.map( ( { name, paused } ) => [ name, paused ] ) ).toEqual( [ [ `work`, true ], [ `default`, false ] ] )
    } )

    it( `never launches on a paused one, asked for or resumed`, async () => {
        const probe = async list => list.map( ( { name } ) => ok( name, 50 ) )
        const launch = options => resolve_launch_account( options, { list: () => accounts, probe } )
        expect( ( await launch( {} ) ).account.name ).toBe( `default` )
        expect( ( await launch( { stored: `work` } ) ).account.name ).toBe( `default` )
        expect( ( await launch( { stored: `home` } ) ).account.name ).toBe( `home` )
        await expect( launch( { requested: `work` } ) ).rejects.toThrow( `paused` )
        const all_paused = await resolve_launch_account( {}, { list: () => [ accounts[ 0 ] ], probe } )
        expect( all_paused ).toEqual( { account: null, reason: `all paused` } )
    } )

    it( `a limit moves a thread to the next in rank, past a paused one`, async () => {
        const session = { babysit_id: `s`, claude_account: `default`, claude_hot_swap: true, container_id: `c` }
        const swapped = []
        const handler = create_account_switcher( session, {
            list: () => [ ...accounts, { name: `spare`, paused: false } ],
            probe: async list => list.map( ( { name } ) => ok( name, { default: 0, home: 30, spare: 90 }[ name ] ) ),
            load: () => session, update: () => {}, attached: async () => true,
            swap: async ( _, account ) => swapped.push( account.name ),
        } )
        await handler()
        expect( swapped ).toEqual( [ `home` ] )
    } )

    it( `takes only its own token block out of the rc`, () => {
        const path = join( root, `rc` )
        writeFileSync( path, `export MINE=1\n` )
        save_claude_token( `sk-ant-oat01-abc`, { path } )
        const env = { CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat01-abc` }
        expect( has_managed_token( { path, env } ) ).toBe( true )
        expect( has_managed_token( { path, env: { CLAUDE_CODE_OAUTH_TOKEN: `sk-ant-oat01-other` } } ) ).toBe( false )
        drop_claude_token( { path, env } )
        expect( readFileSync( path, `utf8` ) ).toBe( `export MINE=1\n` )
        expect( env.CLAUDE_CODE_OAUTH_TOKEN ).toBeUndefined()
    } )

} )

describe( `Codex and Antigravity logins`, () => {

    const none = { order: {}, paused: {} }
    const list = ( ranking = none, own = true ) => agent => list_logins( agent, { root, ranking, own: () => own } )
    const unread = ( _, logins ) => logins.map( ( { name } ) => ( { name, status: `unknown`, headroom: null } ) )

    beforeEach( () => {
        save_login( `codex`, `work`, codex_login( `work` ), root )
        save_login( `codex`, `home`, codex_login( `home` ), root )
    } )

    it( `stores private files, replaces in place, and removes`, () => {
        const file = login_file( `codex`, `work`, root )
        expect( statSync( file ).mode & 0o777 ).toBe( 0o600 )
        save_login( `codex`, `work`, `again`, root )
        expect( readFileSync( file, `utf8` ) ).toBe( `again` )
        expect( names( list()( `codex` ) ).sort() ).toEqual( [ `default`, `home`, `work` ] )
        expect( remove_login( `codex`, `work`, root ) ).toBe( true )
        expect( existsSync( file ) ).toBe( false )
        expect( remove_login( `codex`, `work`, root ) ).toBe( false )
    } )

    it( `launches the first that is on, and keeps a conversation where it started`, () => {
        const ranked = list( { order: { codex: [ `work`, `home`, `default` ] }, paused: { codex: [ `work` ] } } )
        expect( choose_login( `codex`, { list: ranked, read: unread } ).name ).toBe( `home` )
        // Paused or not: another account may not be able to read the conversation
        expect( choose_login( `codex`, { stored: `work`, list: ranked, read: unread } ).name ).toBe( `work` )
        // Never another one: not when its login was removed, nor on request
        expect( () => choose_login( `codex`, { stored: `gone`, list: ranked, read: unread } ) ).toThrow( `was removed` )
        expect( () => choose_login( `codex`, { stored: `home`, requested: `default`, list: ranked } ) ).toThrow( `can't move to another` )
        expect( choose_login( `codex`, { stored: `default`, list: list( none, false ) } ) ).toEqual( { name: `default`, file: null } )
        expect( () => choose_login( `codex`, { requested: `work`, list: ranked } ) ).toThrow( `paused` )
        expect( choose_login( `antigravity`, { list: list( none, false ) } ) ).toBeUndefined()
        expect( choose_login( `antigravity`, { list: list( { order: {}, paused: { antigravity: [ `default` ] } } ) } ) ).toBeNull()
    } )

    it( `passes over a login the last usage read calls full`, () => {
        const path = join( root, `usage.json` )
        const report = fetched_at => writeFileSync( path, JSON.stringify( { fetched_at, agents: [ { agent: `codex`, account: `work`, limits: [ { used_percent: 99 } ] } ] } ) )
        const choose = () => choose_login( `codex`, { list: list( { order: { codex: [ `work`, `home` ] }, paused: {} } ), read: ( agent, logins ) => login_readings( agent, logins, { path } ) } ).name
        report( new Date().toISOString() )
        expect( choose() ).toBe( `home` )
        report( new Date( Date.now() - 3_600_000 ).toISOString() )
        expect( choose() ).toBe( `work` )
    } )

    it( `records names for the monitor and files for the launch`, () => {
        const choose = ( agent, { requested } ) => agent === `codex` ? { name: requested || `work`, file: `/f` } : null
        const { names: recorded, files } = launch_logins( `codex`, { requested: `home`, choose: ( agent, options ) => choose( agent, options ) } )
        // "None" is recorded too, or the monitor would lend out this computer's own
        expect( recorded ).toEqual( { codex: `home`, antigravity: false } )
        expect( session_logins( { logins: recorded }, root ).antigravity ).toBe( false )
        expect( files ).toEqual( { codex: `/f`, antigravity: false } )
        expect( session_logins( { logins: { codex: `home`, antigravity: `default` } }, root ) ).toEqual( { codex: login_file( `codex`, `home`, root ), antigravity: null } )
        expect( session_account( { agent: `codex`, claude_account: `x`, logins: { codex: `home` } } ) ).toBe( `home` )
        expect( session_account( { agent: `claude`, claude_account: `x`, logins: { codex: `home` } } ) ).toBe( `x` )
    } )

    it( `stages the chosen file for Codex and OpenCode, syncs refreshes back to it, and skips the API key`, async () => {
        const file = login_file( `codex`, `work`, root )
        const staged = await setup_credentials( get_agent( `codex` ), {
            platform: `linux`, state_dir: join( root, `state` ), logins: { codex: file, antigravity: false }, env: { OPENAI_API_KEY: `key` },
        } )
        try {
            expect( readFileSync( staged.tmpfiles.codex, `utf8` ) ).toBe( codex_login( `work` ) )
            expect( JSON.parse( readFileSync( staged.tmpfiles.opencode, `utf8` ) ).openai.accountId ).toBe( `work` )
            expect( staged.mounts.some( ( { type, key } ) => type === `env` && key === `CODEX_API_KEY` ) ).toBe( false )
            expect( staged.tmpfiles.antigravity ).toBeUndefined()

            // What Codex writes after a refresh lands in this login's own file
            writeFileSync( staged.tmpfiles.codex, codex_login( `rotated` ) )
            await staged.sync.flush( `codex` )
            expect( readFileSync( file, `utf8` ) ).toBe( codex_login( `rotated` ) )
        } finally {
            await staged.sync.stop()
        }
    } )

    it( `reads usage per Codex login`, async () => {
        const asked = []
        const fetch_fn = async ( url, { headers } ) => {
            asked.push( headers[ 'ChatGPT-Account-Id' ] )
            return new Response( JSON.stringify( {} ) )
        }
        const { agents } = await collect_usage( {
            credentials: { codex: JSON.parse( codex_login( `own` ) ), env: {} }, fetch_fn, agy_read: async () => ( { status: `unauthenticated`, limits: [] } ),
            codex_accounts: async () => [ { account: `default`, auth: null }, { account: `work`, auth: JSON.parse( codex_login( `work` ) ) } ],
        } )
        expect( agents.filter( ( { agent } ) => agent === `codex` ).map( ( { account } ) => account ) ).toEqual( [ `default`, `work` ] )
        expect( asked.sort() ).toEqual( [ `own`, `work` ] )
    } )

} )

describe( `sign-in`, () => {

    const token = `sk-ant-oat01-${ `a`.repeat( 40 ) }`

    const world = ( flow, save = async () => {} ) => {
        const stopped = []
        const saved = []
        const signins = create_signins( {
            flows: { codex: flow, claude: flow },
            save: async ( ...login ) => {
                await save()
                saved.push( login )
            },
            start_container: async () => {}, stop_container: async name => stopped.push( name ),
        } )
        return { signins, stopped, saved }
    }
    const link = Promise.resolve( { url: `https://auth.openai.com/codex/device`, code: `AAAA-BBBBB` } )

    it( `finishes by itself once ChatGPT says yes, and removes its container`, async () => {
        let approve
        const { signins, stopped, saved } = world( () => ( { link, finish: new Promise( resolve => approve = resolve ) } ) )
        const { id, code, needs_code } = await signins.start( { agent: `codex`, name: `work` } )
        expect( { code, needs_code } ).toEqual( { code: `AAAA-BBBBB`, needs_code: false } )
        expect( signins.check( { id } ).state ).toBe( `waiting` )
        approve( `login` )
        await new Promise( resolve => setTimeout( resolve, 5 ) )
        expect( signins.check( { id } ).state ).toBe( `done` )
        expect( saved ).toEqual( [ [ `codex`, `work`, `login` ] ] )
        expect( stopped ).toHaveLength( 1 )
    } )

    it( `saves nothing after a cancel`, async () => {
        let approve
        const { signins, stopped, saved } = world( () => ( { link, finish: new Promise( resolve => approve = resolve ) } ) )
        const { id } = await signins.start( { agent: `codex`, name: `work` } )
        signins.cancel( { id } )
        approve( `login` )
        await new Promise( resolve => setTimeout( resolve, 5 ) )
        expect( saved ).toEqual( [] )
        expect( stopped ).toHaveLength( 1 )
        expect( signins.check( { id } ).state ).toBe( `failed` )
    } )

    it( `takes a code once and passes on a refusal`, async () => {
        const claude_link = Promise.resolve( { url: `https://claude.ai/oauth/authorize?x`, code: null } )
        const { signins, saved } = world( () => ( { link: claude_link, finish: async code => {
            if( code !== `good` ) throw new Error( `Claude did not accept that code` )
            return token
        } } ) )
        const first = await signins.start( { agent: `claude`, name: `work` } )
        await expect( signins.code( { id: first.id, code: `bad` } ) ).rejects.toThrow( `did not accept` )
        const second = await signins.start( { agent: `claude`, name: `work` } )
        expect( await signins.code( { id: second.id, code: `good` } ) ).toEqual( { message: `Added work`, ref: { state: `done`, message: `Added work` } } )
        expect( saved ).toEqual( [ [ `claude`, `work`, token ] ] )
    } )

    it( `never offers a link outside the provider`, async () => {
        const { signins, stopped } = world( () => ( { link: Promise.resolve( { url: `https://evil.example/` } ), finish: async () => `` } ) )
        await expect( signins.start( { agent: `codex`, name: `work` } ) ).rejects.toThrow( `Unexpected` )
        expect( stopped ).toHaveLength( 1 )
    } )

    it( `reads links and tokens off a CLI's output`, () => {
        expect( link_in( `claude`, `see https://example.com or\nhttps://claude.ai/oauth/authorize?a=b\n` ) ).toBe( `https://claude.ai/oauth/authorize?a=b` )
        expect( link_in( `antigravity`, `https://accounts.google.com.evil.example/x` ) ).toBeNull()
        expect( token_in( `Your token:\n${ token }\nStore it` ) ).toBe( token )
    } )

} )

describe( `requests`, () => {

    const valid = request => {
        try {
            validate_host_request( { protocol: 1, request_id: `11111111-1111-4111-8111-111111111111`, created_at: new Date().toISOString(), ...request } )
            return true
        } catch ( error ) {
            return error.message
        }
    }

    it( `take exactly the fields of their operation`, () => {
        const good = [
            { kind: `subscription`, op: `order`, agent: `codex`, names: [ `work`, `default` ] },
            { kind: `subscription`, op: `pause`, agent: `claude`, name: `work` },
            { kind: `signin`, op: `start`, agent: `codex`, name: `work` },
            { kind: `signin`, op: `code`, id: `0123456789abcdef`, code: `abc#def` },
        ]
        const bad = [
            { kind: `subscription`, op: `order`, agent: `codex`, name: `work` },
            { kind: `subscription`, op: `pause`, agent: `opencode`, name: `work` },
            { kind: `subscription`, op: `remove`, agent: `codex`, name: `../../etc` },
            { kind: `signin`, op: `start`, agent: `codex`, name: `..` },
            { kind: `signin`, op: `code`, id: `0123456789abcdef`, code: `two\nlines` },
        ]
        expect( good.map( valid ) ).toEqual( good.map( () => true ) )
        expect( bad.map( valid ).filter( result => result === true ) ).toEqual( [] )
    } )

} )
