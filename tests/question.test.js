import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

import { parse_question } from '../src/agents/question.js'
import { needs_of, question_of, shows_dialog } from '../src/threads/readiness.js'
import { get_agent } from '../src/agents/index.js'
import { is_key, normalize_question } from '../src/web_bridge/protocol.js'
import { press_keys } from '../src/web_bridge/bridge.js'

const fixture = path => readFileSync( new URL( `./fixtures/${ path }`, import.meta.url ), `utf8` )
const labels = question => question.options.map( option => option.label )

describe( `parse_question: real panes`, () => {

    test( `Claude AskUserQuestion: question, options, descriptions, tabs, cursor`, () => {
        const question = parse_question( fixture( `claude/ask-user-question-2.1.333.txt` ) )
        expect( question.text ).toBe( `Which database should we use?` )
        expect( labels( question ) ).toEqual( [ `Postgres`, `SQLite`, `DuckDB`, `Type something`, `Chat about this` ] )
        expect( question.options[ 0 ] ).toMatchObject( { key: `1`, cursor: true, checked: null, free_text: false } )
        expect( question.options[ 0 ].description ).toStartWith( `Relational, mature.` )
        expect( question.options.slice( 3 ).every( option => option.free_text ) ).toBe( true )
        expect( question.tabs.map( tab => tab.label ) ).toEqual( [ `Database`, `Features`, `Submit` ] )
        expect( question.multi ).toBe( false )
        expect( parse_question( fixture( `claude/ask-user-question-cursor-2.1.333.txt` ) ).options[ 1 ].cursor ).toBe( true )
    } )

    test( `Claude multi-select: checkboxes, no stray Submit/Next description`, () => {
        const question = parse_question( fixture( `claude/ask-user-question-multi-checked-2.1.333.txt` ) )
        expect( question.multi ).toBe( true )
        expect( question.options.map( option => option.checked ) ).toEqual( [ true, false, true, false, null ] )
        expect( question.options[ 3 ].description ).toBe( `` )
        expect( parse_question( fixture( `claude/ask-user-question-multi-next-2.1.333.txt` ) ).options[ 3 ].description ).toBe( `` )
    } )

    test( `Claude review tab has no footer; the tab bar anchors it`, () => {
        const question = parse_question( fixture( `claude/ask-user-question-review-2.1.333.txt` ) )
        expect( question ).toMatchObject( { text: `Review your answers`, review: true } )
        expect( labels( question ) ).toEqual( [ `Submit answers`, `Cancel` ] )
    } )

    test( `permission prompts carry what they approve`, () => {
        const question = parse_question( fixture( `claude/dangerous-rm-glob-2.1.322.txt` ) )
        expect( question.context.join( `\n` ) ).toContain( `rm -rf ./*` )
        expect( question.context[ 0 ].trim() ).toBe( `Bash command` )
        // That fixture starts at the dialog's first line: no top border seen, so it may be cut
        expect( question.truncated ).toBe( true )
        expect( parse_question( fixture( `claude/dangerous-rm-substitution.txt` ) ).truncated ).toBe( false )
        // AskUserQuestion: the tab bar closes the block; OpenCode: the blank gap does
        expect( parse_question( fixture( `claude/ask-user-question-2.1.333.txt` ) ).context ).toEqual( [] )
        expect( parse_question( fixture( `opencode/question-1.19.6.txt` ) ).context ).toEqual( [] )
    } )

    test( `fingerprint: full dialog text, blind to toggles and the countdown`, () => {
        const multi = parse_question( fixture( `claude/ask-user-question-multi-2.1.333.txt` ) )
        const checked = parse_question( fixture( `claude/ask-user-question-multi-checked-2.1.333.txt` ) )
        expect( multi.fingerprint ).toMatch( /^[0-9a-f]{8}$/ )
        expect( normalize_question( JSON.parse( JSON.stringify( multi ) ) ).fingerprint ).toBe( multi.fingerprint )
        expect( checked.fingerprint ).toBe( multi.fingerprint )

        const pane = fixture( `claude/dangerous-rm-glob-2.1.322.txt` )
        const glob = parse_question( pane )
        expect( parse_question( pane.replace( `1:59`, `1:58` ) ).fingerprint ).toBe( glob.fingerprint )
        // Only the countdown is masked: a time inside the command still counts
        expect( parse_question( pane.replace( `./*`, `./12:30` ) ).fingerprint ).not.toBe( parse_question( pane.replace( `./*`, `./12:31` ) ).fingerprint )
        // A description-only change (same labels) is a different dialog
        const ask = fixture( `claude/ask-user-question-2.1.333.txt` )
        expect( parse_question( ask.replace( `Analytics.`, `Analytics!` ) ).fingerprint ).not.toBe( parse_question( ask ).fingerprint )
        expect( parse_question( fixture( `claude/dangerous-rm-substitution.txt` ) ).fingerprint ).not.toBe( glob.fingerprint )

        // A command differing only past the display cut still changes the fingerprint, and says it is cut
        const long = command => pane.replace( `cd victim && rm -rf ./*`, `echo ${ `x`.repeat( 250 ) } && ${ command }` )
        const [ safe, unsafe ] = [ long( `ls` ), long( `rm -rf ~` ) ].map( parse_question )
        expect( safe.context ).toEqual( unsafe.context )
        expect( safe.truncated ).toBe( true )
        expect( safe.fingerprint ).not.toBe( unsafe.fingerprint )
    } )

    test( `a numbered list inside a description stays a description`, () => {
        const question = parse_question( [
            `When should I run it?`,
            `❯ 1. Morning`,
            `     Before standup:`,
            `       1. Check calendar`,
            `       2. Pull main`,
            `  2. Evening`,
            `Enter to select · Esc to cancel`,
        ].join( `\n` ) )
        expect( question.options.map( option => option.label ) ).toEqual( [ `Morning`, `Evening` ] )
        expect( question.options[ 0 ].description ).toContain( `1. Check calendar` )
    } )

    test( `bidi controls are made visible, never applied`, () => {
        const question = parse_question( `Run it?\n echo safe\u202e;fr- mr\n❯ 1. Yes\n  2. No\nEnter to confirm · Esc to cancel` )
        expect( question.context.join( `` ) ).toContain( `safe�;fr- mr` )
    } )

    test( `free-text rows are exact: "Other databases" is a real option`, () => {
        const question = parse_question( `Which?\n❯ 1. Other databases\n  2. Other\nEnter to select · Esc to cancel` )
        expect( question.options.map( option => option.free_text ) ).toEqual( [ false, true ] )
    } )

    test( `Claude permission and limit prompts read as questions`, () => {
        expect( parse_question( fixture( `claude/dangerous-rm-glob-2.1.322.txt` ) ).text ).toBe( `Do you want to proceed?` )
        expect( labels( parse_question( fixture( `claude/usage-limit-opus-dialog.txt` ) ) ) ).toHaveLength( 3 )
    } )

    test( `Codex request_user_input: description split off the option row`, () => {
        const question = parse_question( fixture( `codex/request-user-input-0.172.txt` ) )
        expect( question.text ).toBe( `Which database should we use?` )
        expect( question.options[ 0 ] ).toMatchObject( { label: `Postgres (relational) (Recommended)`, description: `Use a server-based relational database.`, cursor: true } )
        expect( question.options[ 3 ].free_text ).toBe( true )
    } )

    test( `OpenCode question tool behind its ┃ gutter`, () => {
        const question = parse_question( fixture( `opencode/question-1.19.6.txt` ) )
        expect( question.text ).toBe( `Which database should we use?` )
        expect( labels( question ) ).toEqual( [ `Postgres (relational)`, `SQLite (embedded)`, `DuckDB (analytics)`, `Type your own answer` ] )
        expect( question.options[ 0 ].description ).toBe( `Relational database` )
    } )

    test( `idle and working panes are not questions`, () => {
        for( const path of [ `codex/idle-placeholder-0.171.txt`, `codex/draft-0.171.txt`, `opencode/ready.txt`, `opencode/loading.txt`, `claude/resumed-long-conversation-2.1.322.txt` ] ) {
            expect( parse_question( fixture( path ) ) ).toBeNull()
        }
        // A numbered list in a reply above the composer
        expect( parse_question( `Steps:\n1. one\n2. two\n❯ \n⏵⏵ bypass permissions on (shift+tab to cycle)` ) ).toBeNull()
    } )

} )

describe( `readiness`, () => {

    test( `a question is a dialog and the top Needs-you reason`, () => {
        const claude = get_agent( `claude` )
        expect( shows_dialog( claude, fixture( `claude/ask-user-question-2.1.333.txt` ) ) ).toBe( true )
        expect( needs_of( { ready: false, blocked: `dialog`, question: true, ask: true } ) ).toBe( `question` )
        expect( needs_of( { ready: false, blocked: `dialog` } ) ).toBeNull()
    } )

    test( `frozen panes and Babysit's own pickers are not questions`, () => {
        const claude = get_agent( `claude` )
        const screen = fixture( `claude/ask-user-question-2.1.333.txt` )
        expect( question_of( claude, screen, true ) ).toBeNull()
        expect( question_of( { screen: { owned_dialog: () => true } }, screen ) ).toBeNull()
        expect( question_of( claude, screen ) ).not.toBeNull()
    } )

} )

describe( `keys`, () => {

    test( `protocol: named keys and single printable characters only`, () => {
        for( const key of [ `enter`, `left`, `shift_tab`, `1`, `a`, `;`, `é`, ` ` ] ) expect( is_key( key ) ).toBe( true )
        for( const key of [ `rm -rf`, `\n`, `\t`, `\u001b`, ``, 1, null ] ) expect( is_key( key ) ).toBe( false )
    } )

    test( `press_keys: names as tmux keys, character runs literally, in order`, async () => {
        const calls = []
        await press_keys( async ( ...args ) => calls.push( args ), `%1`, [ `h`, `i`, `enter`, `;`, `2`, `up` ], { settle_ms: 1 } )
        expect( calls ).toEqual( [ [ `%1`, `-H`, `68`, `69` ], [ `%1`, `Enter` ], [ `%1`, `-H`, `3b`, `32` ], [ `%1`, `Up` ] ] )
        calls.length = 0
        await press_keys( async ( ...args ) => calls.push( args ), `%1`, [ `é` ] )
        expect( calls ).toEqual( [ [ `%1`, `-H`, `c3`, `a9` ] ] )
        calls.length = 0
        await press_keys( async ( ...args ) => calls.push( args ), `%1`, [ `down`, `down`, `enter` ] )
        expect( calls ).toEqual( [ [ `%1`, `Down`, `Down`, `Enter` ] ] )
    } )

} )
