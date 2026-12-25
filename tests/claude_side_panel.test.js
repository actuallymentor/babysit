import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { claude, find_yolo_dialog } from '../src/agents/claude.js'
import { observe_pane, screen_view } from '../src/agents/screen_view.js'
import { shows_composer, shows_dialog } from '../src/threads/readiness.js'
import { without_ghost_text } from '../src/tmux/ghost_text.js'

// Claude Code 2.1.353, diff panel open at 220x50: layout of a live capture, text invented
const panel = readFileSync( new URL( `./fixtures/claude/dangerous-rm-side-panel-2.1.353.txt`, import.meta.url ), `utf8` )
const width = 130
const beside = ( rows, text = `  101 +- some changed line` ) => rows.map( row => `${ row }${ ` `.repeat( Math.max( 0, width - Bun.stringWidth( row ) ) ) }${ text }` ).join( `\n` )
const rule = `─`.repeat( width )

describe( `Claude beside a side panel`, () => {

    test( `YOLO answers the dialog the panel used to hide`, () => {
        expect( find_yolo_dialog( panel ) ).toBeNull()
        expect( find_yolo_dialog( screen_view( claude, panel ) ) ).toMatchObject( { question: `Do you want to proceed?`, answer: `Yes` } )
        expect( shows_dialog( claude, screen_view( claude, panel ) ) ).toBe( true )
    } )

    test( `whatever the panel says, it neither vetoes nor supplies a dialog`, () => {
        const billing = panel.replaceAll( /\+- .*/g, `+- upgrade billing to opus?` )
        expect( find_yolo_dialog( screen_view( claude, billing ) ) ).not.toBeNull()

        const quoted = [ rule, `❯ `, rule, `  ⏵⏵ bypass permissions on (shift+tab to cycle)` ]
        const dialog = [ `  Do you want to proceed?`, `  ❯ 1. Yes`, `    2. No`, `  Esc to cancel · Tab to amend` ]
        const pane = quoted.map( ( row, index ) => beside( [ row ], dialog[ index ] ) ).join( `\n` )
        expect( find_yolo_dialog( screen_view( claude, pane ) ) ).toBeNull()
        expect( shows_dialog( claude, screen_view( claude, pane ) ) ).toBe( false )
    } )

    test( `an empty composer stays ready, dim suggestion included; a draft stays a draft`, () => {
        const composer = input => beside( [ `● Done.`, rule, input, rule, `  ⏵⏵ bypass permissions on (shift+tab to cycle)` ] )
        const ready = pane => shows_composer( claude, screen_view( claude, without_ghost_text( pane ) ) )
        expect( ready( composer( `❯ ` ) ) ).toBe( true )
        expect( ready( composer( `❯ fix the tests` ) ) ).toBe( false )

        const suggestion = composer( `❯ run the tests` ).replace( `run the tests`, `\x1b[2mrun the tests\x1b[0m` )
        expect( ready( suggestion ) ).toBe( true )
        expect( shows_composer( claude, observe_pane( claude, suggestion ) ) ).toBe( false )
    } )

    test( `emoji in the conversation do not hide the panel`, () => {
        const rows = panel.split( `\n` )
        const status = beside( [ ` ✅ build  ❌ test`, ` 🚀 deploy 🟢 ok`, ` ✅ lint ✅ types` ] )
        expect( find_yolo_dialog( screen_view( claude, [ status, ...rows ].join( `\n` ) ) ) ).not.toBeNull()
    } )

    test( `a rule inside the text of a wide pane is not a panel edge`, () => {
        const table = [ `─`.repeat( 60 ), ...Array( 6 ).fill( `${ `a`.repeat( 58 ) }    ${ `b`.repeat( 100 ) }` ) ].join( `\n` )
        expect( screen_view( claude, table ) ).toBe( table )
    } )

    test( `panes without a panel pass through untouched`, () => {
        const full = `● Done.\n${ rule }\n❯ hello\n${ rule }\n  ⏵⏵ bypass permissions on`
        expect( screen_view( claude, full ) ).toBe( full )

        // A footer longer than a short border is not a panel either
        const short = `${ `─`.repeat( 40 ) }\n❯ \n${ `─`.repeat( 40 ) }\n  ⏵⏵ bypass permissions on (shift+tab to cycle)`
        expect( screen_view( claude, short ) ).toBe( short )

        // Text running across a short transcript rule is one column, not two
        const prose = `${ `─`.repeat( 60 ) }\n${ Array( 9 ).fill( `word `.repeat( 30 ) ).join( `\n` ) }`
        expect( screen_view( claude, prose ) ).toBe( prose )
    } )

} )
