import { describe, expect, it } from 'bun:test'
import { cmd_archive, select_active_session } from '../src/cli/archive.js'
import { cmd_open } from '../src/cli/open.js'
import { cmd_close } from '../src/cli/recover.js'
import { order_active_sessions, print_active_sessions_table } from '../src/cli/list.js'
import { parse_args } from '../src/cli/parse.js'

// Two workspaces, three sessions; the middle one is archived.
const tmux = [
    { name: `babysit_a1`, attached: false, agent_status: `running` },
    { name: `babysit_a2`, attached: false, agent_status: `idle` },
    { name: `babysit_b1`, attached: false, agent_status: `idle` },
]
const stored = [
    { tmux_session: `babysit_a1`, babysit_id: `a1`, name: `alpha one`, agent: `codex`, pwd: `/w/alpha`, archived_at: `2026-10-06T10:00:00.000Z` },
    { tmux_session: `babysit_a2`, babysit_id: `a2`, name: `alpha two`, agent: `codex`, pwd: `/w/alpha` },
    { tmux_session: `babysit_b1`, babysit_id: `b1`, name: `beta one`, agent: `claude`, pwd: `/w/beta` },
]

const capture = async render => {
    const original = console.log
    const lines = []
    console.log = ( ...args ) => lines.push( args.join( ` ` ) )
    try {
        await render()
    } finally {
        console.log = original
    }
    return lines.join( `\n` )
}

describe( `archived sessions`, () => {

    it( `sink to the bottom of their workspace, and fully archived workspaces sink to the bottom`, () => {
        expect( order_active_sessions( tmux, stored ).map( session => session.name ) ).toEqual( [ `babysit_a2`, `babysit_a1`, `babysit_b1` ] )

        const all_alpha_archived = stored.map( session => session.babysit_id === `a2` ? { ...session, archived_at: `2026-10-06T11:00:00.000Z` } : session )
        expect( order_active_sessions( tmux, all_alpha_archived ).map( session => session.name ) ).toEqual( [ `babysit_b1`, `babysit_a1`, `babysit_a2` ] )
    } )

    it( `render dimmed, trunk included when every session in it is archived`, async () => {
        const previous = process.env.FORCE_COLOR
        process.env.FORCE_COLOR = `1`
        try {
            const all_alpha_archived = stored.map( session => session.pwd === `/w/alpha` ? { ...session, archived_at: `2026-10-06T11:00:00.000Z` } : session )
            const ordered = order_active_sessions( tmux, all_alpha_archived )
            const output = await capture( () => print_active_sessions_table( ordered, all_alpha_archived, { numbered: true } ) )
            const lines = output.split( `\n` )
            expect( lines.find( line => line.includes( `w/alpha` ) ) ).toContain( `\x1b[2;38;5;242m` )
            expect( lines.find( line => line.includes( `w/beta` ) ) ).not.toContain( `\x1b[2;38;5;242m` )
            expect( lines.find( line => line.includes( `alpha one` ) ) ).toMatch( /^\s*\x1b\[2;38;5;242m.*alpha one/ )
            expect( lines.find( line => line.includes( `beta one` ) ) ).toContain( `\x1b[38;5;245midle` )
            // Numbers follow the displayed order: beta first
            expect( lines.find( line => line.includes( `beta one` ) ) ).toMatch( /└─ 1\s+beta one/ )
        } finally {
            if( previous === undefined ) delete process.env.FORCE_COLOR
            else process.env.FORCE_COLOR = previous
        }
    } )

    it( `archive resolves list numbers in display order, ids and unique names`, async () => {
        const ordered = order_active_sessions( tmux, stored )
        expect( select_active_session( `1`, ordered, stored ).babysit_id ).toBe( `a2` )
        expect( select_active_session( `b1`, ordered, stored ).babysit_id ).toBe( `b1` )
        expect( select_active_session( `beta one`, ordered, stored ).babysit_id ).toBe( `b1` )
        expect( () => select_active_session( `9`, ordered, stored ) ).toThrow( /numbered 9/ )
        expect( () => select_active_session( `nobody`, ordered, stored ) ).toThrow( /No active session/ )

        const updates = []
        const messages = []
        await cmd_archive( { session_id: `1` }, {
            list_sessions_fn: async () => tmux,
            list_stored_sessions_fn: () => stored,
            update_session_fn: ( id, changes ) => updates.push( [ id, Object.keys( changes ) ] ),
            print: message => messages.push( message ),
        } )
        expect( updates ).toEqual( [ [ `a2`, [ `archived_at` ] ] ] )
        expect( messages[0] ).toContain( `Archived alpha two` )

        await cmd_archive( { session_id: `a1` }, {
            list_sessions_fn: async () => tmux,
            list_stored_sessions_fn: () => stored,
            update_session_fn: () => {
                throw new Error( `must not rewrite an archived session` )
            },
            print: message => messages.push( message ),
        } )
        expect( messages[1] ).toContain( `already archived` )
    } )

    it( `archives several sessions by the numbers shown before the first archive`, async () => {
        // Display order: 1 a2, 2 a1 (archived rows sink within their workspace), 3 b1
        const updates = []
        const messages = []
        await cmd_archive( { session_ids: [ `1`, `2`, `3`, `a2` ] }, {
            list_sessions_fn: async () => tmux,
            list_stored_sessions_fn: () => stored,
            update_session_fn: id => updates.push( id ),
            print: message => messages.push( message ),
        } )
        expect( updates ).toEqual( [ `a2`, `b1` ] )
        expect( messages ).toHaveLength( 3 )
        expect( messages[1] ).toContain( `already archived` )

        // A bad selector archives nothing
        const none = []
        await expect( cmd_archive( { session_ids: [ `1`, `9` ] }, {
            list_sessions_fn: async () => tmux,
            list_stored_sessions_fn: () => stored,
            update_session_fn: id => none.push( id ),
        } ) ).rejects.toThrow( /numbered 9/ )
        expect( none ).toEqual( [] )

        expect( parse_args( [ `archive`, `1`, `2` ] ) ).toMatchObject( { verb: `archive`, session_id: `1`, session_ids: [ `1`, `2` ] } )
    } )

    it( `open un-archives and numbers the displayed order; close numbers it too`, async () => {
        const updates = []
        let attached = null
        await cmd_open( { session_id: `2` }, {
            has_session_fn: async () => false,
            list_sessions_fn: async () => tmux,
            list_stored_sessions_fn: () => stored,
            attach_session_fn: name => {
                attached = name
            },
            update_session_fn: ( id, changes ) => updates.push( [ id, changes ] ),
            exit_fn: code => {
                throw new Error( `Unexpected exit ${ code }` )
            },
        } )
        expect( attached ).toBe( `babysit_a1` )
        expect( updates ).toEqual( [ [ `a1`, { archived_at: null } ] ] )

        const closed = []
        await cmd_close( { session_id: `2` }, {
            inspect_records: () => ( { records: stored.map( session => ( { session } ) ) } ),
            sessions: async () => tmux,
            close: async session => closed.push( session.babysit_id ),
            print: () => {},
        } )
        expect( closed ).toEqual( [ `a1` ] )
    } )

    it( `parses the archive verb with or without selectors`, () => {
        expect( parse_args( [ `archive`, `3` ] ) ).toMatchObject( { verb: `archive`, session_id: `3` } )
        expect( parse_args( [ `archive` ] ) ).toMatchObject( { verb: `archive`, session_id: null, session_ids: [] } )
        expect( parse_args( [ `archive`, `--yes` ] ).flags.yes ).toBe( true )
    } )


} )


describe( `archive without selectors`, () => {

    const now = 1_800_000_000_000
    const hours_ago = hours => now / 1_000 - hours * 3_600
    const active = [
        { name: `babysit_old`, attached: false, agent_status: `idle`, idle_since: hours_ago( 30 ) },
        { name: `babysit_fresh`, attached: false, agent_status: `idle`, idle_since: hours_ago( 2 ) },
        { name: `babysit_unread`, attached: false, agent_status: `idle`, unread: true, idle_since: hours_ago( 30 ) },
        { name: `babysit_busy`, attached: false, agent_status: `running`, idle_since: hours_ago( 30 ) },
        { name: `babysit_stuck`, attached: false, agent_status: `idle`, idle_since: hours_ago( 30 ) },
        { name: `babysit_put_away`, attached: false, agent_status: `idle`, idle_since: hours_ago( 30 ) },
        { name: `babysit_older`, attached: false, agent_status: `idle`, idle_since: hours_ago( 72 ) },
    ]
    const records = [
        { tmux_session: `babysit_old`, babysit_id: `old`, name: `old one`, pwd: `/w` },
        { tmux_session: `babysit_fresh`, babysit_id: `fresh`, pwd: `/w` },
        { tmux_session: `babysit_unread`, babysit_id: `unread`, pwd: `/w` },
        { tmux_session: `babysit_busy`, babysit_id: `busy`, pwd: `/w` },
        { tmux_session: `babysit_stuck`, babysit_id: `stuck`, pwd: `/w`, stuck_at: `2026-11-01T00:00:00.000Z` },
        { tmux_session: `babysit_put_away`, babysit_id: `put_away`, pwd: `/w`, archived_at: `2026-11-01T00:00:00.000Z` },
        { tmux_session: `babysit_older`, babysit_id: `older`, name: `older one`, pwd: `/w` },
    ]

    const run = async ( { answer = true, yes = false, interactive = true } = {} ) => {
        const updates = []
        const printed = []
        const asked = []
        const code = await cmd_archive( { session_id: null, session_ids: [], flags: { yes } }, {
            list_sessions_fn: async () => active,
            list_stored_sessions_fn: () => records,
            update_session_fn: ( id, patch ) => updates.push( [ id, patch ] ),
            ask_fn: async question => ( asked.push( question ), answer ),
            interactive,
            now,
            print: message => printed.push( message ),
        } )
        return { updates, printed, asked, code }
    }

    it( `offers only grey-dot sessions and archives them on yes`, async () => {
        const { updates, printed, asked } = await run()

        expect( asked ).toEqual( [ `Archive 2 sessions? [Y/n] ` ] )
        expect( updates.map( ( [ id ] ) => id ) ).toEqual( [ `old`, `older` ] )
        expect( updates[0][1].archived_at ).toBe( new Date( now ).toISOString() )
        expect( printed.some( line => /old one\s+idle 1d 6h/.test( line ) ) ).toBe( true )
        expect( printed.at( -1 ) ).toMatch( /Archived 2 sessions/ )
    } )

    it( `archives nothing on no`, async () => {
        const { updates } = await run( { answer: false } )
        expect( updates ).toEqual( [] )
    } )

    it( `skips the question with --yes and refuses scripts without it`, async () => {
        expect( ( await run( { yes: true, interactive: false } ) ).updates ).toHaveLength( 2 )

        const { updates, printed, asked, code } = await run( { interactive: false } )
        expect( code ).toBe( 1 )
        expect( process.exitCode ).toBeFalsy()
        expect( updates ).toEqual( [] )
        expect( asked ).toEqual( [] )
        expect( printed.at( -1 ) ).toMatch( /pass --yes/ )
    } )

} )
