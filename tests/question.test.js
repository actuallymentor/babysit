import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'

import { CUT_MARK, is_esc_footer, parse_question } from '../src/agents/question.js'
import { assess_readiness, interruptible, needs_of, question_of, shows_dialog } from '../src/threads/readiness.js'
import { agent_activity } from '../src/babysit/activity.js'
import { get_agent } from '../src/agents/index.js'
import { find_yolo_dialog } from '../src/agents/claude.js'
import { screen_view } from '../src/agents/screen_view.js'
import { is_key, normalize_question } from '../src/web_bridge/protocol.js'
import { press_keys } from '../src/web_bridge/bridge.js'

const fixture = path => readFileSync( new URL( `./fixtures/${ path }`, import.meta.url ), `utf8` )
const labels = question => question.options.map( option => option.label )
// A pane as the monitor observes it: captured, then through the agent's screen view
const viewed = ( agent, path ) => screen_view( agent, fixture( path ) )

describe( `parse_question: Claude 2.1.346 question dialog`, () => {

    const claude = get_agent( `claude` )
    const read = name => question_of( claude, viewed( claude, `claude/ask-user-question-${ name }-2.1.346.txt` ) )
    const tab_state = question => question.tabs.map( ( { label, done, submit } ) => `${ label }${ done ? ` ✔` : `` }${ submit ? ` (submit)` : `` }` )

    test( `\`Ask  A   B   Submit\` is the tab bar: full question, no bar in context, free text marked`, () => {
        const question = read( `tabs` )
        expect( question.text ).toBe( `Which database should we use for the new service, considering long-term maintenance and the team experience?` )
        expect( question.context ).toEqual( [] )
        expect( tab_state( question ) ).toEqual( [ `Database`, `Color`, `Submit ✔ (submit)` ] )
        expect( labels( question ) ).toEqual( [ `Postgres`, `SQLite`, `Type something else` ] )
        expect( question.options.map( option => option.free_text ) ).toEqual( [ false, false, true ] )
        expect( tab_state( read( `tabs-answered` ) ) ).toEqual( [ `Database ✔`, `Color`, `Submit ✔ (submit)` ] )
    } )

    test( `wrapped \`│\` question joins; multi-select footer without enter still anchors`, () => {
        const question = read( `multi-wrapped` )
        expect( question ).toMatchObject( { multi: true, next: [ `right` ], context: [] } )
        expect( question.text ).toBe( `Which toppings should go on the pizza we order tonight for the whole team, keeping vegetarians and the budget in mind?` )
    } )

    test( `\`Ask · X\` lone multi-select: → lands on its Submit row, Enter submits (verified live)`, () => {
        const question = read( `single-multi-header` )
        expect( question ).toMatchObject( { multi: true, next: [ `right`, `enter` ] } )
        expect( tab_state( question ) ).toEqual( [ `Toppings` ] )
        expect( read( `single-multi-submit-row` ).options[ 0 ].checked ).toBe( true )
    } )

    test( `Submit tab keeps its footer and reads as review`, () => {
        const question = read( `submit-tab` )
        expect( question ).toMatchObject( { text: `Review your answers`, review: true, multi: false } )
        expect( question.context.map( line => line.trim() ) ).toEqual( [ `Database:  Postgres`, `Color:     Red` ] )
        expect( labels( question ) ).toEqual( [ `Submit answers`, `Cancel` ] )
    } )

    test( `tab bar and header count only right under the dialog's top border`, () => {
        const pane = fixture( `claude/ask-user-question-single-multi-header-2.1.346.txt` )
        // The same `Ask · X` row with transcript text above it is not a header
        const moved = pane.replace( /─{20,}\n(\s*Ask · )/, `  some transcript line\n$1` )
        expect( question_of( claude, screen_view( claude, moved ) ).tabs ).toEqual( [] )
        // OpenCode never reads Claude's shapes
        expect( parse_question( pane, `opencode` )?.tabs ?? [] ).toEqual( [] )
    } )

    test( `only the exact Submit answers / Cancel pair is the Submit tab`, () => {
        const pane = fixture( `claude/ask-user-question-tabs-2.1.346.txt` ).replace( `1. Postgres`, `1. Submit answers` )
        const question = question_of( claude, screen_view( claude, pane ) )
        expect( question.review ).toBe( false )
        expect( question.text ).toStartWith( `Which database` )
    } )

    test( `fingerprint holds across toggles, the cursor and the footer change`, () => {
        expect( read( `single-multi-submit-row` ).fingerprint ).toBe( read( `single-multi-header` ).fingerprint )
    } )

    test( `YOLO never answers an AskUserQuestion, even one whose default is Yes`, () => {
        const yes_no = fixture( `claude/ask-user-question-tabs-2.1.346.txt` )
            .replace( `1. Postgres`, `1. Yes` ).replace( `2. SQLite`, `2. No` )
            .replace( /\n\s+Relational, mature/, `` ).replace( /\n\s+Embedded/, `` )
        expect( find_yolo_dialog( yes_no ) ).toBeNull()
        // A lone header and no free-text row: the title alone vetoes it
        const lone = yes_no.replace( `Ask  Database   Color   Submit`, `Ask · Deploy` ).replace( /\n\s+3\. Type something else/, `` )
        expect( find_yolo_dialog( lone ) ).toBeNull()
    } )

    test( `every 2.1.346 shape blocks the queue as a dialog (the multi-select footer has no enter)`, () => {
        for( const name of [ `tabs`, `multi-wrapped`, `single-multi-header`, `single-multi-submit-row`, `submit-tab` ] ) {
            const screen = viewed( claude, `claude/ask-user-question-${ name }-2.1.346.txt` )
            expect( shows_dialog( claude, screen ) ).toBe( true )
            expect( assess_readiness( { agent: claude, screen, activity: agent_activity( screen, `claude` ), idle_seconds: 600 } ).blocked ).toBe( `dialog` )
        }
    } )

} )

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
        expect( parse_question( fixture( `opencode/question-1.19.6.txt` ), `opencode` ).context ).toEqual( [] )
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
        expect( question.options[ 0 ] ).toMatchObject( { label: `Postgres (relational)`, recommended: true, description: `Use a server-based relational database.`, cursor: true } )
        // `None of the above`: its digit submits it (notes are optional), no text field opens
        expect( question.options[ 3 ] ).toMatchObject( { label: `None of the above`, free_text: false, recommended: false } )
    } )

    test( `OpenCode question tool behind its ┃ gutter`, () => {
        const question = parse_question( fixture( `opencode/question-1.19.6.txt` ), `opencode` )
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

describe( `parse_question: live 220x50 panes (Claude 2.1.333, Codex 0.172, OpenCode 1.19.6)`, () => {

    const claude = get_agent( `claude` )
    const codex = get_agent( `codex` )
    const opencode = get_agent( `opencode` )
    const keys = question => question.options.map( option => option.keys )

    test( `OpenCode wide-pane sidebar is cut before parsing`, () => {
        const wide = fixture( `opencode/question-sidebar-1.19.6.txt` )
        // Raw, the sidebar badge ends the pane: no footer on the last line
        expect( parse_question( wide ) ).toBeNull()
        const question = question_of( opencode, screen_view( opencode, wide ) )
        expect( question.text ).toBe( `Which size?` )
        expect( question.truncated ).toBe( false )
        expect( labels( question ) ).toEqual( [ `Small`, `Medium`, `Large`, `Type your own answer` ] )
        // Same dialog as the 176-column capture without a sidebar
        expect( question.fingerprint ).toBe( question_of( opencode, viewed( opencode, `opencode/question-narrow-1.19.6.txt` ) ).fingerprint )
        // Narrow panes pass through untouched
        const narrow = fixture( `opencode/question-1.19.6.txt` )
        expect( opencode.screen.view( narrow ) ).toBe( narrow )
    } )

    test( `OpenCode sidebar cut needs the • OpenCode badge: an aligned wide table stays whole`, () => {
        // The sidebar question minus its badge: rows still align at column 180
        const wide = fixture( `opencode/question-sidebar-1.19.6.txt` ).replace( /•\s*OpenCode\s+[\d.]+/, `` )
        const table = [ ...Array( 8 ).keys() ].map( row => `  row ${ row }`.padEnd( 180 ) + `value ${ row }` ).join( `\n` )
        for( const screen of [ wide, table ] ) expect( opencode.screen.view( screen ) ).toBe( screen )
    } )

    test( `OpenCode sidebar cut that drops dialog text marks the question truncated`, () => {
        // Option 1's description runs into the sidebar column with no gap before it
        const question = question_of( opencode, viewed( opencode, `opencode/question-overrun-sidebar-1.19.6.txt` ) )
        expect( question.truncated ).toBe( true )
        // Shown cut, never silently: the description ends in the cut mark
        expect( question.options[ 0 ].description ).toEndWith( CUT_MARK )
        expect( labels( question ) ).toEqual( [ `Small`, `Medium`, `Large`, `Type your own answer` ] )
    } )

    test( `OpenCode wide pane: the composer behind the sidebar reads as empty once viewed`, () => {
        // A short pane: the sidebar's Context/LSP rows share the composer rows
        const raw = fixture( `opencode/composer-short-sidebar-1.19.6.txt` )
        expect( opencode.screen.composer_draft( raw ) ).not.toBeNull()
        expect( opencode.screen.composer_draft( screen_view( opencode, raw ) ) ).toBeNull()
    } )

    test( `next: [] when no key moves on (Codex, single choice), never absent`, () => {
        expect( question_of( codex, viewed( codex, `codex/request-user-input-0.172.txt` ) ).next ).toEqual( [] )
        expect( question_of( claude, viewed( claude, `claude/ask-user-question-single-2.1.333.txt` ) ).next ).toEqual( [] )
        expect( question_of( opencode, viewed( opencode, `opencode/question-confirm-sidebar-1.19.6.txt` ) ).next ).toEqual( [] )
    } )

    test( `OpenCode tab row: plain labels ending in Confirm; multi-select moves on with Tab`, () => {
        const single = question_of( opencode, viewed( opencode, `opencode/question-tabs-sidebar-1.19.6.txt` ) )
        expect( single.tabs.map( tab => tab.label ) ).toEqual( [ `Color`, `Toppings`, `Confirm` ] )
        expect( single.tabs.map( tab => tab.submit ) ).toEqual( [ false, false, true ] )
        expect( single ).toMatchObject( { multi: false, next: [] } )

        const multi = question_of( opencode, viewed( opencode, `opencode/question-multi-sidebar-1.19.6.txt` ) )
        expect( multi ).toMatchObject( { text: `Which toppings?`, multi: true, next: [ `tab` ] } )
        const checked = question_of( opencode, viewed( opencode, `opencode/question-multi-checked-sidebar-1.19.6.txt` ) )
        expect( checked.options.map( option => option.checked ) ).toEqual( [ true, false, true, false ] )
        // A toggle is the answer landing, not a new dialog
        expect( checked.fingerprint ).toBe( multi.fingerprint )
        // One multi-select question still has a tab row (`Toppings   Confirm`)
        expect( question_of( opencode, viewed( opencode, `opencode/question-single-multi-sidebar-1.19.6.txt` ) ) ).toMatchObject( { multi: true, next: [ `tab` ] } )
    } )

    test( `OpenCode Confirm tab: no numbered rows, Enter submits, Escape dismisses`, () => {
        const question = question_of( opencode, viewed( opencode, `opencode/question-confirm-sidebar-1.19.6.txt` ) )
        expect( question ).toMatchObject( { text: `Review`, review: true, context: [ `Color: Green`, `Toppings: Cheese, Basil` ] } )
        expect( labels( question ) ).toEqual( [ `Submit answers`, `Dismiss` ] )
        expect( keys( question ) ).toEqual( [ [ `enter` ], [ `esc` ] ] )
        expect( normalize_question( JSON.parse( JSON.stringify( question ) ) ).options.map( option => option.keys ) ).toEqual( [ [ `enter` ], [ `esc` ] ] )
    } )

    test( `OpenCode panel bounds the dialog: the transcript above is never context`, () => {
        const question = question_of( opencode, viewed( opencode, `opencode/question-after-transcript-sidebar-1.19.6.txt` ) )
        expect( question ).toMatchObject( { text: `Which size?`, context: [], truncated: false } )
        // Same dialog as the bare single question
        expect( question.fingerprint ).toBe( question_of( opencode, viewed( opencode, `opencode/question-sidebar-1.19.6.txt` ) ).fingerprint )
    } )

    test( `OpenCode free-text field open: editing, digits would type into it`, () => {
        const closed = question_of( opencode, viewed( opencode, `opencode/question-sidebar-1.19.6.txt` ) )
        const open = question_of( opencode, viewed( opencode, `opencode/question-field-open-sidebar-1.19.6.txt` ) )
        const typed = question_of( opencode, viewed( opencode, `opencode/question-field-typed-sidebar-1.19.6.txt` ) )
        expect( closed.editing ).toBe( false )
        expect( open.editing ).toBe( true )
        expect( typed ).toMatchObject( { editing: true } )
        expect( typed.options[ 3 ] ).toMatchObject( { label: `Type your own answer`, description: `2`, free_text: true } )
        expect( new Set( [ closed, open, typed ].map( question => question.fingerprint ) ).size ).toBe( 3 )
    } )

    test( `OpenCode editing needs the real field row, not any row under the free-text option`, () => {
        const open = fixture( `opencode/question-field-open-sidebar-1.19.6.txt` )
        const field = /\n {2}┃ {5}Type your own answer\n/
        expect( open ).toMatch( field )
        // A stray hint at the option column; the field row with no gap row before the footer
        for( const stray of [ `\n  ┃  press tab to type your own answer\n`, `\n  ┃     Type your own answer\n  ┃     Type your own answer\n  ┃  ↑↓ select  enter submit  esc dismiss\n` ] ) {
            const question = question_of( opencode, screen_view( opencode, open.replace( field, stray ) ) )
            expect( question.editing ).toBe( false )
        }
    } )

    test( `Claude preview: box cut off, digit then Enter, fingerprint blind to the cursor`, () => {
        const question = question_of( claude, viewed( claude, `claude/ask-user-question-preview-2.1.333.txt` ) )
        expect( question ).toMatchObject( { text: `Which layout?`, preview: true, context: [] } )
        expect( labels( question ) ).toEqual( [ `Grid`, `List`, `Cards` ] )
        // No box slices, no `Notes:` row, no unnumbered `Chat about this` in a description
        expect( question.options.every( option => option.description === `` ) ).toBe( true )
        expect( keys( question ) ).toEqual( [ [ `1`, `enter` ], [ `2`, `enter` ], [ `3`, `enter` ] ] )
        // Moving the cursor redraws the box: same dialog
        const moved = question_of( claude, viewed( claude, `claude/ask-user-question-preview-cursor-2.1.333.txt` ) )
        expect( moved.options[ 1 ].cursor ).toBe( true )
        expect( moved.fingerprint ).toBe( question.fingerprint )
    } )

    test( `Claude single question: its header is a tab, not context`, () => {
        const question = question_of( claude, viewed( claude, `claude/ask-user-question-single-2.1.333.txt` ) )
        expect( question ).toMatchObject( { text: `Which color?`, context: [], truncated: false, preview: false } )
        expect( question.tabs ).toEqual( [ { label: `Color`, done: false, submit: false } ] )
        expect( keys( question )[ 0 ] ).toEqual( [ `1` ] )
    } )

    test( `Claude free-text field focused: editing, fingerprinted, the draft row is free text`, () => {
        const idle = question_of( claude, viewed( claude, `claude/ask-user-question-long-2.1.333.txt` ) )
        const editing = question_of( claude, viewed( claude, `claude/ask-user-question-editing-2.1.333.txt` ) )
        expect( idle.editing ).toBe( false )
        expect( editing.editing ).toBe( true )
        expect( editing.fingerprint ).not.toBe( idle.fingerprint )
        // The person typed `2` into the field: a draft, not option 2
        const typed = question_of( claude, viewed( claude, `claude/ask-user-question-editing-typed-2.1.333.txt` ) )
        expect( typed.options[ 3 ] ).toMatchObject( { label: `2`, cursor: true, free_text: true } )
    } )

    test( `wrapped questions are read whole; Codex context stops at its Question N/M row`, () => {
        const start = `Considering the deployment constraints we discussed`
        const end = `which region should we deploy to first so that latency stays low for our European customers?`
        for( const [ agent, path ] of [ [ claude, `claude/ask-user-question-long-2.1.333.txt` ], [ codex, `codex/request-user-input-long-0.172.txt` ], [ opencode, `opencode/question-long-sidebar-1.19.6.txt` ] ] ) {
            const question = question_of( agent, viewed( agent, path ) )
            expect( question.text ).toStartWith( start )
            expect( question.text ).toEndWith( end )
            expect( question.context ).toEqual( [] )
            expect( question.truncated ).toBe( false )
        }
        // The wrapped description stays one description
        expect( question_of( codex, viewed( codex, `codex/request-user-input-long-0.172.txt` ) ).options[ 0 ].description ).toEndWith( `delay the rollout by several weeks` )
    } )

    test( `permission dialogs never join rows into the question: the command above stays context`, () => {
        // The real 2.1.322 dangerous-rm dialog with its command right above the `?`, same indent
        const question = question_of( claude, viewed( claude, `claude/permission-command-adjacent-2.1.322.txt` ) )
        expect( question.text ).toBe( `Do you want to proceed?` )
        expect( question.context ).toContain( ` cd victim && rm -rf ./* && echo "cleaned the whole victim fixture directory"` )
        expect( question.context.some( line => line.includes( `automatically block` ) ) ).toBe( true )
    } )

    test( `Codex multi-question: the transcript above stays out, Question N/M is fingerprinted`, () => {
        const pane = fixture( `codex/request-user-input-multi-0.172.txt` )
        const first = question_of( codex, pane )
        expect( first ).toMatchObject( { text: `Which color do you want?`, context: [], truncated: false } )
        expect( first.options[ 0 ] ).toMatchObject( { label: `Red`, recommended: true, description: `Warm.` } )
        expect( question_of( codex, pane.replace( `Question 1/2`, `Question 2/2` ) ).fingerprint ).not.toBe( first.fingerprint )
        expect( question_of( codex, viewed( codex, `codex/request-user-input-multi-last-0.172.txt` ) ).text ).toBe( `Which size?` )
    } )

    test( `Claude tab labels are part of the fingerprint`, () => {
        const pane = fixture( `claude/ask-user-question-single-multi-2.1.333.txt` )
        const question = question_of( claude, pane )
        expect( question ).toMatchObject( { multi: true, next: [ `right` ] } )
        expect( question_of( claude, pane.replace( `☐ Toppings`, `☐ Cheeses` ) ).fingerprint ).not.toBe( question.fingerprint )
    } )

    test( `fingerprint carries answer semantics: a preview dialog and its plain twin differ`, () => {
        // The real preview pane with its box cut away: same wording, plain digits
        const pane = viewed( claude, `claude/ask-user-question-preview-2.1.333.txt` ).split( `\n` )
        const box_row = pane.findIndex( line => /\s{3}┌─/.test( line ) && /[1-9]\.\s/.test( line ) )
        const column = pane[ box_row ].search( /\s{3}┌─/ )
        const plain_pane = pane.map( ( line, index ) => index >= box_row ? line.slice( 0, column ).trimEnd() : line ).join( `\n` )

        const preview = question_of( claude, pane.join( `\n` ) )
        const plain = question_of( claude, plain_pane )
        expect( preview.preview ).toBe( true )
        expect( plain.preview ).toBe( false )
        expect( [ plain.text, labels( plain ) ] ).toEqual( [ preview.text, labels( preview ) ] )
        expect( plain.fingerprint ).not.toBe( preview.fingerprint )
    } )

    test( `OpenCode: a numbered list in the transcript above the panel is never options`, () => {
        // Crafted from real captures: `1. foo / 2. bar` in the reply and the prompt above the Confirm tab
        const review = question_of( opencode, viewed( opencode, `opencode/question-confirm-after-list-sidebar-1.19.6.txt` ) )
        expect( review ).toMatchObject( { text: `Review`, review: true, context: [ `Color: Green`, `Toppings: Cheese, Basil` ] } )
        expect( keys( review ) ).toEqual( [ [ `enter` ], [ `esc` ] ] )
        expect( review.fingerprint ).toBe( question_of( opencode, viewed( opencode, `opencode/question-confirm-sidebar-1.19.6.txt` ) ).fingerprint )

        // A flush-left list (tool output) above a question: outer column, yet outside the panel
        const question = question_of( opencode, viewed( opencode, `opencode/question-after-list-sidebar-1.19.6.txt` ) )
        expect( question ).toMatchObject( { text: `Which size?`, context: [], truncated: false } )
        expect( labels( question ) ).toEqual( [ `Small`, `Medium`, `Large`, `Type your own answer` ] )
        expect( question.fingerprint ).toBe( question_of( opencode, viewed( opencode, `opencode/question-sidebar-1.19.6.txt` ) ).fingerprint )
    } )

    test( `OpenCode editing: a draft starting with spaces still opens the field`, () => {
        const typed = fixture( `opencode/question-field-typed-sidebar-1.19.6.txt` )
        expect( typed ).toContain( `\n  ┃     2\n` )
        const indented = question_of( opencode, screen_view( opencode, typed.replace( `\n  ┃     2\n`, `\n  ┃        2\n` ) ) )
        expect( indented.editing ).toBe( true )
        expect( indented.options[ 3 ] ).toMatchObject( { label: `Type your own answer`, free_text: true } )
    } )

    test( `OpenCode editing: wrapped and whitespace-only drafts open the field; a saved answer under a closed field does not`, () => {
        const typed = fixture( `opencode/question-field-typed-sidebar-1.19.6.txt` )
        const closed = fixture( `opencode/question-sidebar-1.19.6.txt` )
        const draft = `\n  ┃     2\n`
        const editing = screen => question_of( opencode, screen_view( opencode, screen ) ).editing
        // A draft wrapped over three rows (the textarea grows to 4–6)
        expect( editing( typed.replace( draft, `\n  ┃     a long answer that OpenCode\n  ┃     wraps inside its textarea\n  ┃     over three rows\n` ) ) ).toBe( true )
        // Only spaces typed: the field row is blank, yet still there above the gap
        expect( editing( typed.replace( draft, `\n  ┃        \n` ) ) ).toBe( true )
        // Closed, nothing saved: the gap row follows the label directly
        expect( editing( closed ) ).toBe( false )
        // Closed with the saved answer picked: OpenCode marks it ✓ (single) or [✓] (multi)
        expect( editing( typed.replace( `4. Type your own answer\n`, `4. Type your own answer ✓\n` ) ) ).toBe( false )
        const multi = typed.replace( / {2}([1-4])\. (\S)/g, `  $1. [ ] $2` ).replace( `4. [ ] Type your own answer`, `4. [✓] Type your own answer` )
        expect( question_of( opencode, screen_view( opencode, multi ) ) ).toMatchObject( { multi: true, editing: false } )
    } )

    test( `OpenCode long Confirm tab: the tab row may sit far above the footer; readiness blocks even unparsed`, () => {
        const long = viewed( opencode, `opencode/question-confirm-long-sidebar-1.19.6.txt` )
        const review = question_of( opencode, long )
        expect( review ).toMatchObject( { text: `Review`, review: true, truncated: true } )
        expect( keys( review ) ).toEqual( [ [ `enter` ], [ `esc` ] ] )

        // Without its tab row nothing parses, but the live panel and its footer still block typing
        const unknown = long.replace( `Color   Toppings   Confirm`, `` )
        expect( question_of( opencode, unknown ) ).toBeNull()
        for( const activity of [ `idle`, `running` ] ) {
            const readiness = assess_readiness( { agent: opencode, screen: unknown, activity, idle_seconds: 30 } )
            expect( readiness ).toEqual( { ready: false, blocked: `dialog` } )
            expect( interruptible( readiness ) ).toBe( false )
        }
        // An answered dialog is no panel
        expect( shows_dialog( opencode, viewed( opencode, `opencode/answered-sidebar-1.19.6.txt` ) ) ).toBe( false )
    } )

    test( `Claude approval under an earlier numbered box drawing: the live dialog decides preview`, () => {
        // Crafted from the real 2.1.322 dialog: a transcript list with a box above it
        const question = question_of( claude, viewed( claude, `claude/permission-after-box-2.1.322.txt` ) )
        expect( question ).toMatchObject( { text: `Do you want to proceed?`, preview: false } )
        expect( question.context ).toContain( ` cd victim && rm -rf ./*` )
        expect( keys( question ) ).toEqual( [ [ `1` ], [ `2` ] ] )
        expect( question.fingerprint ).toBe( question_of( claude, viewed( claude, `claude/dangerous-rm-glob-2.1.322.txt` ) ).fingerprint )
    } )

    test( `OpenCode sidebar cut counts terminal cells: wide CJK text keeps its row clean`, () => {
        // The real wide pane with a CJK description sharing its row with a sidebar line:
        // 小さいサイズ is 6 characters but 12 cells, so the sidebar starts 6 characters early
        const rows = fixture( `opencode/question-sidebar-1.19.6.txt` ).split( `\n` )
        const at = rows.indexOf( `  ┃     Small` )
        const badge = rows.findLast( line => line.trim() )
        const column = badge.indexOf( `•` )
        const text = `  ┃     小さいサイズ`
        rows[ at ] = text + ` `.repeat( column - ( text.length + 6 ) ) + `Context`
        const question = question_of( opencode, screen_view( opencode, rows.join( `\n` ) ) )
        expect( question.options[ 0 ].description ).toBe( `小さいサイズ` )
        expect( question.truncated ).toBe( false )
    } )

    test( `OpenCode sidebar badge counts only on the pane's last non-blank row`, () => {
        // A badge-shaped line in the transcript of a narrow pane: nothing is cut
        const narrow = fixture( `opencode/question-narrow-1.19.6.txt` ).split( `\n` )
        const at = narrow.findIndex( ( line, index ) => index > 2 && !line.trim() )
        narrow[ at ] = `     release notes`.padEnd( 150 ) + `• OpenCode 1.19.6`
        const screen = narrow.join( `\n` )
        expect( opencode.screen.view( screen ) ).toBe( screen )
        // The real sidebar still cuts
        expect( opencode.screen.view( fixture( `opencode/question-sidebar-1.19.6.txt` ) ) ).not.toBe( fixture( `opencode/question-sidebar-1.19.6.txt` ) )
    } )

    test( `OpenCode-only shapes need the agent: Confirm tab and plain tab rows`, () => {
        const confirm = viewed( opencode, `opencode/question-confirm-sidebar-1.19.6.txt` )
        expect( parse_question( confirm, `opencode` ) ).toMatchObject( { review: true } )
        for( const agent of [ `claude`, `codex`, null ] ) expect( parse_question( confirm, agent ) ).toBeNull()

        // A Claude/Codex row ending in `  Confirm` is a line of text, not a tab bar
        const pane = `Deploy   staging   Confirm\nWhich region?\n❯ 1. Europe\n  2. America\nEnter to select · Esc to cancel`
        expect( parse_question( pane, `claude` ).tabs ).toEqual( [] )
        expect( parse_question( pane, `codex` ).tabs ).toEqual( [] )
        expect( parse_question( pane, `opencode` ).tabs.map( tab => tab.label ) ).toEqual( [ `Deploy`, `staging`, `Confirm` ] )
    } )

    test( `trailing period dropped only on Claude's Type something. row`, () => {
        const question = parse_question( `Which version?\n❯ 1. Use v2.\n  2. Keep v1 (Recommended)\n  3. Type something.\nEnter to select · Esc to cancel`, `claude` )
        expect( labels( question ) ).toEqual( [ `Use v2.`, `Keep v1`, `Type something` ] )
        expect( question.options[ 2 ].free_text ).toBe( true )
    } )

    test( `cursor on an unnumbered Claude AUX row (Next / Submit / Chat about this) still parses`, () => {
        const next_focused = fixture( `claude/ask-user-question-multi-next-2.1.333.txt` )
            .replace( `❯ 1. [✔] Auth`, `  1. [✔] Auth` )
            .replace( `     Next`, `  ❯  Next` )
        expect( question_of( claude, next_focused ) ).toMatchObject( { text: `Which features?`, multi: true } )

        const chat_focused = fixture( `claude/ask-user-question-preview-2.1.333.txt` )
            .replace( `❯ 1. Grid`, `  1. Grid` )
            .replace( `  Chat about this`, `❯ Chat about this` )
        expect( question_of( claude, chat_focused ) ).toMatchObject( { text: `Which layout?`, preview: true } )
    } )

    test( `false positives: Antigravity running turn over a prior markdown list is neither a question nor a dialog`, () => {
        const antigravity = get_agent( `antigravity` )
        const rule = `─`.repeat( 120 )
        const running = [
            `Biggest plan upgrades from the councils:`,
            ``,
            `• Zero DB migrations / zero Suite CRUD bloat`,
            `• Real loopholes closed`,
            ``,
            `Open Decisions Before Implementation`,
            ``,
            `  1. Suites in UI — Quick-pick chips vs second dropdown?`,
            `    • (Recommended) 1-click Suite chips above the benchmark grid.`,
            `    • Alternative: Two <select> dropdowns.`,
            `  2. Generalized if_supported thinking / stripping:`,
            `    • (Recommended) Allow thinking_mode: off | on.`,
            `  3. Execution scope:`,
            `    • (Recommended) Ship sequentially starting with Phase 1a.`,
            ``,
            `  Reply with your call on those (or "go ahead as recommended") to start implementation.`,
            ``,
            rule,
            `> go ahead as recommended`,
            rule,
            `o Thought for 10.3s (Target workspace identified...)`,
            `• Explored 4 files`,
            `◰ 0/9 steps · Reading file...`,
            `└ • Install deps and inspect style/test setup`,
            rule,
            `>`,
            rule,
            `esc to cancel                                                              auto · Gemini 4 Neon · high`,
        ].join( `\n` )

        expect( parse_question( running, antigravity ) ).toBeNull()
        expect( question_of( antigravity, running ) ).toBeNull()
        expect( shows_dialog( antigravity, running ) ).toBe( false )
        const readiness = assess_readiness( { agent: antigravity, screen: running, activity: `running` } )
        expect( readiness ).toEqual( { ready: false, blocked: null } )
        expect( interruptible( readiness ) ).toBe( true )
        expect( needs_of( { ...readiness, question: Boolean( question_of( antigravity, running ) ) } ) ).toBeNull()

        // A drafted composer with a numbered prompt above `esc to cancel` is not a dialog either
        const drafted = running.replace( `\n>\n`, `\n> 1. also check presets\n` )
        expect( question_of( antigravity, drafted ) ).toBeNull()
        expect( shows_dialog( antigravity, drafted ) ).toBe( false )
    } )

    test( `false positives: bare esc-to-cancel, cursor-less markdown lists, and stale transcript lists above a dialog footer`, () => {
        const antigravity = get_agent( `antigravity` )
        // Bare `esc to cancel` is a running/auto-continue status bar, not a choice dialog footer — in BOTH parse_question and shows_dialog
        const agy_running_bare = `Proceed?\n> 1. Yes\n  2. No\nesc to cancel   auto · Gemini 4 Neon · high`
        const claude_auto_continue = `Proceed?\n❯ 1. Yes\n  2. No\nContinuing automatically at 2:57pm · esc to cancel`
        expect( parse_question( agy_running_bare, antigravity ) ).toBeNull()
        expect( shows_dialog( antigravity, agy_running_bare ) ).toBe( false )
        expect( parse_question( claude_auto_continue, claude ) ).toBeNull()
        expect( shows_dialog( claude, claude_auto_continue ) ).toBe( false )

        // Standalone capitalized `Esc to cancel` (Claude generic dialog) still parses in both
        const claude_esc_only = `Do you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel`
        expect( parse_question( claude_esc_only, claude ) ).toMatchObject( { text: `Do you want to proceed?` } )
        expect( shows_dialog( claude, claude_esc_only ) ).toBe( true )

        // Claude 2.1.341 lowercases the footer into key hints (#39): still a dialog, and YOLO still answers it
        const claude_341 = ` Bash command\n\n   rm -r foo\n\n Do you want to proceed?\n ❯ 1. Yes\n   2. No\n\n tab to amend · ctrl+x r to report unwanted prompt · esc to cancel`
        expect( shows_dialog( claude, claude_341 ) ).toBe( true )
        expect( find_yolo_dialog( claude_341 ) ).toMatchObject( { question: `Do you want to proceed?`, answer: `Yes` } )
        expect( find_yolo_dialog( claude_auto_continue ) ).toBeNull()

        // Hints are a key-stroke grammar, not a list: 2.1.346's `ctrl+x ctrl+k twice to …` stalled a YOLO session
        // for an hour. A hint starts with a named or modified key; bare letters only continue a chord
        const twice = fixture( `claude/dangerous-rm-shell-c-twice-hint-2.1.346.txt` )
        expect( find_yolo_dialog( twice ) ).toMatchObject( { question: `Do you want to proceed?`, answer: `Yes` } )
        expect( question_of( claude, twice ) ).toMatchObject( { text: `Do you want to proceed?` } )
        expect( agent_activity( twice, `claude` ) ).toBe( `idle` )

        // A non-approving default: YOLO leaves it, readiness still holds queued text back (no yolo shortcut)
        const declined = twice.replace( ` ❯ 1. Yes\n   2. No`, `   1. Yes\n ❯ 2. No` )
        expect( find_yolo_dialog( declined ) ).toBeNull()
        expect( shows_dialog( claude, declined ) ).toBe( true )
        const unamended = declined.replace( `tab to amend · `, `` )
        expect( shows_dialog( claude, unamended ) ).toBe( true )
        expect( question_of( claude, unamended ) ).toMatchObject( { text: `Do you want to proceed?` } )

        const hints = [
            `ctrl+x ctrl+k twice to stop background agents`, `ctrl+x ctrl+k 3 times to stop`, `ctrl+x r to report unwanted prompt`,
            `shift+tab to cycle`, `tab/shift+tab to cycle`, `ctrl+shift+x to clear`, `ctrl++ to zoom`, `ctrl+f1 to help`, `↑/↓ to navigate`,
            `ctrl+/ to toggle`, `ctrl+x 1 to select`, `esc again to exit`,
            // A bare-character hint (real since 2.1.333) counts beside a strong one
            `↑/↓ to navigate · n to add notes`,
        ]
        for( const hint of hints ) expect( is_esc_footer( `${ hint } · esc to cancel` ) ).toBe( true )

        const prose = [
            `Usage limit reached · continuing automatically at 3pm`, `1 to 5 minutes remaining`, `A to Z`, `I to my surprise`,
            `end to end tests running`, `Return to dashboard`, `2 twice to continue`, `• to do`, `n to add notes`,
        ]
        for( const text of prose ) expect( is_esc_footer( `${ text } · esc to cancel` ) ).toBe( false )

        // A plain markdown numbered list without any selection cursor never parses outside OpenCode's panel
        expect( parse_question( `Open decisions:\n  1. Option A\n  2. Option B\nEnter to select · Esc to cancel`, `claude` ) ).toBeNull()
        expect( parse_question( `Open decisions:\n  1. Option A\n  2. Option B\nEnter to select · Esc to cancel`, `antigravity` ) ).toBeNull()

        // An earlier cursor-bearing list followed by dedented prose or a TUI divider rule + text cannot swallow the pane
        expect( parse_question( `Old?\n❯ 1. Yes\n  2. No\nUser replied already.\nEnter to select · Esc to cancel`, `claude` ) ).toBeNull()
        expect( parse_question( `Old?\n❯ 1. Yes\n  2. No\n${ `─`.repeat( 40 ) }\n    indented text after rule\nEnter to select · Esc to cancel`, `claude` ) ).toBeNull()

        // An ASCII `---` inside an option description does NOT count as a TUI divider rule
        const ascii_dashes = `Pick one?\n❯ 1. First\n     before\n     ---\n     after\n  2. Second\nEnter to select · Esc to cancel`
        expect( parse_question( ascii_dashes, `claude` ).options[ 0 ].description ).toContain( `after` )

        // A tall preview box sharing rows with `❯ Chat about this` still strips the box before AUX/indent checks
        const tall_preview = [
            `Which layout?`,
            `  1. Grid        ┌────────────┐`,
            `  2. List        │ preview    │`,
            `❯ Chat about this│ box line   │`,
            `                 └────────────┘`,
            `Enter to select · Esc to cancel`,
        ].join( `\n` )
        expect( parse_question( tall_preview, `claude` ) ).toMatchObject( { text: `Which layout?`, preview: true } )

        // A flush-left markdown list in the transcript no longer shadows a real indented dialog below it
        const shadowed = [
            `Steps we took:`,
            `1. Audited the parser`,
            `2. Added tests`,
            ``,
            `Deploy now?`,
            `❯ 1. Yes`,
            `  2. No`,
            `Enter to confirm · Esc to cancel`,
        ].join( `\n` )
        const parsed = parse_question( shadowed, `claude` )
        expect( parsed ).toMatchObject( { text: `Deploy now?` } )
        expect( labels( parsed ) ).toEqual( [ `Yes`, `No` ] )
    } )

    test( `composer_visible is bottom-anchored across all agents and never hides real dialogs`, () => {
        const antigravity = get_agent( `antigravity` )
        const rule = `─`.repeat( 80 )

        // Claude: empty, drafted, numbered draft, and multiline draft (>12 lines) all read as visible
        const claude_numbered = `${ rule }\n❯ 1. fix the parser\n${ rule }\n  ? for shortcuts`
        const claude_tall = [ rule, `❯ line 1`, ...Array.from( { length: 12 }, ( _, i ) => `  line ${ i + 2 }` ), rule, `  ? for shortcuts` ].join( `\n` )
        expect( claude.screen.composer_visible( claude_numbered ) ).toBe( true )
        expect( claude.screen.composer_visible( claude_tall ) ).toBe( true )
        expect( question_of( claude, claude_numbered ) ).toBeNull()
        expect( shows_dialog( claude, claude_numbered ) ).toBe( false )

        // Earlier framed Claude prompt above even a compact 3-line menu must NOT hide the live dialog
        const claude_stale_compact = `${ rule }\n❯ previous message\n${ rule }\n❯ 1. Yes\n  2. No\nEsc to cancel`
        expect( claude.screen.composer_visible( claude_stale_compact ) ).toBe( false )
        expect( question_of( claude, claude_stale_compact ) ).not.toBeNull()
        expect( shows_dialog( claude, claude_stale_compact ) ).toBe( true )

        const claude_stale_composer = `${ rule }\n❯ previous message\n${ rule }\n\nDo you want to proceed?\n❯ 1. Yes\n  2. No\nEnter to confirm · Esc to cancel`
        expect( claude.screen.composer_visible( claude_stale_composer ) ).toBe( false )
        expect( question_of( claude, claude_stale_composer ) ).toMatchObject( { text: `Do you want to proceed?` } )
        expect( shows_dialog( claude, claude_stale_composer ) ).toBe( true )

        // Claude Bash `╌` permission box containing a `❯` line must NOT read as a composer
        const claude_dashed_box = `Bash command\n${ `╌`.repeat( 40 ) }\n❯ echo hi\n${ `╌`.repeat( 40 ) }\nDo you want to proceed?\n❯ 1. Yes\n  2. No\nEsc to cancel · Tab to amend`
        expect( claude.screen.composer_visible( claude_dashed_box ) ).toBe( false )
        expect( question_of( claude, claude_dashed_box ) ).toMatchObject( { text: `Do you want to proceed?` } )

        // Antigravity: earlier user turn above a live dialog must NOT hide the dialog; tall draft stays visible
        const agy_stale_turn = `${ rule }\n> go ahead\n${ rule }\nDo you want to proceed?\n> 1. Yes\n  2. No\nEnter to confirm · Esc to cancel`
        expect( antigravity.screen.composer_visible( agy_stale_turn ) ).toBe( false )
        expect( question_of( antigravity, agy_stale_turn ) ).toMatchObject( { text: `Do you want to proceed?` } )
        const agy_tall = [ rule, `> 1. first line`, ...Array.from( { length: 12 }, ( _, i ) => `line ${ i + 2 }` ), rule, `esc to cancel   auto · Gemini 4 Neon · high` ].join( `\n` )
        expect( antigravity.screen.composer_visible( agy_tall ) ).toBe( true )

        // Codex: idle, drafted, numbered draft, and multiline drafts are composer_visible; dialogs are not
        for( const path of [ `codex/idle-placeholder-0.171.txt`, `codex/draft-0.171.txt`, `codex/draft-multiline-blank-first-0.171.txt`, `codex/draft-multiline-placeholder-first-0.171.txt`, `codex/welcome-settled-0.172.txt` ] ) {
            expect( codex.screen.composer_visible( fixture( path ) ) ).toBe( true )
        }
        expect( codex.screen.composer_visible( `› 1. Fix the parser\n\n  ? for shortcuts` ) ).toBe( true )

        // OpenCode: blank, placeholder, and multiline composers are visible; a quoted composer in scrollback above a real question panel never hides the panel
        for( const path of [ `opencode/ready.txt`, `opencode/ready-update-banner.txt`, `opencode/answered-sidebar-1.19.6.txt`, `opencode/composer-short-sidebar-1.19.6.txt` ] ) {
            expect( opencode.screen.composer_visible( viewed( opencode, path ) ) ).toBe( true )
        }
        const quoted_above_panel = `  ┃\n  ┃  Ask anything...\n  ┃\n  ┃  Build · GPT-5.6 Terra\n  ╹${ `▀`.repeat( 40 ) }\n\n${ viewed( opencode, `opencode/question-sidebar-1.19.6.txt` ) }`
        expect( opencode.screen.composer_visible( quoted_above_panel ) ).toBe( false )
        expect( question_of( opencode, quoted_above_panel ) ).toMatchObject( { text: `Which size?` } )
        expect( shows_dialog( opencode, quoted_above_panel ) ).toBe( true )

        // Every real dialog fixture across Claude, Codex and OpenCode: composer_visible is false and question_of succeeds
        const dialogs = [
            [ claude, `claude/ask-user-question-2.1.333.txt` ],
            [ claude, `claude/ask-user-question-multi-next-2.1.333.txt` ],
            [ claude, `claude/ask-user-question-preview-2.1.333.txt` ],
            [ claude, `claude/ask-user-question-review-2.1.333.txt` ],
            [ claude, `claude/dangerous-rm-glob-2.1.322.txt` ],
            [ claude, `claude/dangerous-rm-glob-edited-notice.txt` ],
            [ claude, `claude/exit-background-work-2.1.310.txt` ],
            [ claude, `claude/trust-dialog-numbered.txt` ],
            [ claude, `claude/usage-limit-opus-dialog.txt` ],
            [ codex, `codex/request-user-input-0.172.txt` ],
            [ codex, `codex/request-user-input-multi-0.172.txt` ],
            [ codex, `codex/trust-dialog-0.171.txt` ],
            [ opencode, `opencode/question-1.19.6.txt` ],
            [ opencode, `opencode/question-sidebar-1.19.6.txt` ],
            [ opencode, `opencode/question-confirm-sidebar-1.19.6.txt` ],
        ]
        for( const [ agent, path ] of dialogs ) {
            const screen = viewed( agent, path )
            expect( agent.screen.composer_visible( screen ) ).toBe( false )
            expect( question_of( agent, screen ) ).not.toBeNull()
            expect( shows_dialog( agent, screen ) ).toBe( true )
        }
    } )

} )

describe( `readiness`, () => {

    test( `a question is a dialog and the top Needs-you reason`, () => {
        const claude = get_agent( `claude` )
        expect( shows_dialog( claude, fixture( `claude/ask-user-question-2.1.333.txt` ) ) ).toBe( true )
        expect( needs_of( { ready: false, blocked: `dialog`, question: true, ask: true } ) ).toBe( `question` )
        expect( needs_of( { ready: false, blocked: `dialog` } ) ).toBeNull()
    } )

    test( `OpenCode question behind its sidebar blocks as a dialog, never interruptible`, () => {
        const opencode = get_agent( `opencode` )
        for( const path of [ `opencode/question-sidebar-1.19.6.txt`, `opencode/question-multi-sidebar-1.19.6.txt`, `opencode/question-confirm-sidebar-1.19.6.txt` ] ) {
            const screen = viewed( opencode, path )
            expect( shows_dialog( opencode, screen ) ).toBe( true )
            for( const activity of [ `idle`, `running` ] ) {
                const readiness = assess_readiness( { agent: opencode, screen, activity, idle_seconds: 30 } )
                expect( readiness ).toEqual( { ready: false, blocked: `dialog` } )
                expect( interruptible( readiness ) ).toBe( false )
            }
        }
        expect( shows_dialog( opencode, viewed( opencode, `opencode/answered-sidebar-1.19.6.txt` ) ) ).toBe( false )
    } )

    test( `activity reads OpenCode's footer through the sidebar cut`, () => {
        // The sidebar must not change what the footer scan sees
        expect( agent_activity( viewed( `opencode`, `opencode/question-sidebar-1.19.6.txt` ), `opencode` ) ).toBe( agent_activity( fixture( `opencode/question-narrow-1.19.6.txt` ), `opencode` ) )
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
        // Enter waits for the settle pause after the keys that moved focus
        expect( calls ).toEqual( [ [ `%1`, `Down`, `Down` ], [ `%1`, `Enter` ] ] )
    } )

} )
