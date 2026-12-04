import { describe, expect, test } from 'bun:test'
import { readFileSync } from 'node:fs'
import { terminal_control as live_terminal_control } from '../src/control/terminal.js'

// The doubles below redraw synchronously, so Claude's generous production
// picker waits (2s per step, 500ms per edge, 100ms capture poll) only cost
// wall time here. Steps stay far above the poll, so a missed redraw is tolerated.
const FAST_PICKER = { move_ms: 300, expand_ms: 300, edge_ms: 20, poll_ms: 2 }
const terminal_control = options => live_terminal_control( { timing: FAST_PICKER, ...options } )

const callbacks = ( first, transition ) => {
    let screen = first
    const sent = []
    return {
        capture: async () => screen,
        send_text: async text => {
            sent.push( [ `text`, text ] )
            screen = transition( screen, `text`, text )
        },
        send_keys: async ( ...keys ) => {
            sent.push( [ `keys`, ...keys ] )
            screen = transition( screen, `keys`, ...keys )
        },
        sent,
    }
}

const claude_ready = `Claude Code v2.1.278\n● high · /effort\n────\n❯\u00a0Try "fix typecheck errors"\n────\nmanual mode on`

// Claude Code 2.1.283's picker as captured live: a ten-row window with ↑/↓
// scroll hints that wraps at both ends, and an update-only final row.
const claude_catalog = [
    [ `Default (recommended) ✔`, `Opus 5.5 · Best for everyday, complex tasks` ], [ `Opus 5.5`, `For complex work and everyday tasks` ],
    [ `Fable 5.1`, `For your toughest challenges` ], [ `Haiku 4.5`, `Fastest for quick answers` ], [ `Sonnet 5`, `Efficient for routine tasks` ],
    [ `Opus 5`, `Best for everyday, complex tasks` ], [ `Fable 5`, `Most capable for your hardest and longest-running tasks` ],
    [ `Opus 4.8`, `Best for everyday, complex tasks` ], [ `Opus 4.7`, `Best for everyday, complex tasks` ], [ `Opus 4.6`, `Best for everyday, complex tasks` ],
    [ `Sonnet 4.6`, `Efficient for routine tasks` ], [ `Sonnet 5.5`, `Update Claude Code to use this model` ],
]
const claude_picker_screen = ( cursor, top ) => {
    const rows = claude_catalog.slice( top, top + 10 ).map( ( [ alias, note ], offset ) => {
        const index = top + offset
        const hint = index === cursor ? `❯` : offset === 0 && top > 0 ? `↑` : offset === 9 && index < claude_catalog.length - 1 ? `↓` : ` `
        return `   ${ hint } ${ `${ index + 1 }.`.padEnd( 3 ) } ${ alias.padEnd( 24 ) } ${ note }`
    } )
    const footer = cursor === claude_catalog.length - 1 ? `   Esc to cancel` : `   ◐ Medium effort (default) ←/→ to adjust\n   Enter to set as default · s to use this session only · Esc to cancel`
    return `${ claude_ready }\n   Select model\n   Switch between Claude models. Your pick becomes the default for new sessions.\n${ rows.join( `\n` ) }\n      … +2 models\n${ footer }`
}

// A stateful live-picker double: arrows wrap and scroll, `s` applies the row.
const claude_live = ( { busy = false } = {} ) => {
    let screen = claude_ready
    let cursor = 0
    let top = 0
    const sent = []
    const render = () => {
        screen = claude_picker_screen( cursor, top )
    }
    const move = delta => {
        cursor = ( cursor + delta + claude_catalog.length ) % claude_catalog.length
        top = Math.min( Math.max( top, cursor - 9 ), cursor )
        render()
    }
    return {
        sent,
        get screen() {
            return screen
        },
        capture: async () => screen,
        send_text: async text => {
            sent.push( [ `text`, text ] )
            // Slash autocomplete quotes a skill description before Enter lands.
            screen = `${ claude_ready }\n  /shapeshift   Select model and reasoning effort for planning (user)\n❯ /model`
            setTimeout( render, 30 )
        },
        send_keys: async key => {
            sent.push( [ `keys`, key ] )
            if( key === `Up` ) move( -1 )
            if( key === `Down` ) move( 1 )
            if( key === `Escape` ) screen = claude_ready
            if( key === `s` && cursor < claude_catalog.length - 1 ) {
                const alias = claude_catalog[ cursor ][ 0 ].replace( / ✔$/, `` )
                // Mid-turn Claude skips the transcript echo and shows a notice.
                screen = busy
                    ? `Working…\n${ ` `.repeat( 60 ) }Set model to ${ alias } for this session only\n────\n❯\n────`
                    : `${ claude_ready }\n❯ /model\n  ⎿  Set model to ${ alias } for this session only`
            }
        },
    }
}

// Claude Code 2.1.330's picker as captured live: five primary rows, then an
// un-numbered "▸ More models" expander hiding older models. A compact window
// shows "↑/↓ N more" lines; the cursor wraps and Enter toggles the expander.
const expander_primary = [ [ `Default (recommended)`, `Sonnet 5.5 · Efficient for routine tasks` ], [ `Opus 5.5`, `For complex work and everyday tasks` ],
    [ `Fable 5.2 ✔`, `For your toughest challenges` ], [ `Sonnet 5.5`, `Most efficient for simpler tasks` ], [ `Haiku 5.5`, `Fastest for quick answers` ] ]
const expander_hidden = [ [ `Fable 5.1`, `Most capable for your hardest and` ], [ `Haiku 4.5`, `Fastest for quick answers` ],
    [ `Sonnet 5`, `Efficient for routine tasks` ], [ `Opus 5`, `Best for everyday, complex tasks` ], [ `Opus 4.6`, `Best for everyday, complex tasks` ] ]

const claude_expander_live = ( { window = 4 } = {} ) => {
    let screen = claude_ready
    let expanded = false
    let cursor = 2
    let top = 0
    const sent = []
    const items = () => [ ...expander_primary.map( row => ( { row } ) ), { more: true }, ... expanded ? expander_hidden.map( row => ( { row } ) ) : []  ]
        .map( ( item, index, all ) => ( { ...item, number: item.more ? null : all.slice( 0, index + 1 ).filter( other => !other.more ).length } ) )
    const render = () => {
        const all = items()
        top = Math.min( Math.max( top, cursor - window + 1 ), cursor )
        const lines = all.slice( top, top + window ).map( ( item, offset ) => {
            const mark = top + offset === cursor ? `❯` : ` `
            if( item.more ) return `  ${ mark } ${ expanded ? `▾` : `▸` }   More models`
            return `  ${ mark } ${ `${ item.number }.`.padEnd( 3 ) } ${ item.row[ 0 ].padEnd( 22 ) } ${ item.row[ 1 ] }`
        } )
        if( top > 0 ) lines.unshift( `    ↑ ${ top } more` )
        if( top + window < all.length ) lines.push( `    ↓ ${ all.length - top - window } more` )
        const footer = all[ cursor ].more
            ? `  Enter to ${ expanded ? `collapse` : `expand` } · Esc to cancel`
            : `  ◐ Medium effort (default) ←/→ to adjust\n  s to use this session only · Enter to save · Esc to cancel`
        screen = `${ claude_ready }\n  Select model\n  Your pick is the default for new sessions. For other models, use --model.\n${ lines.join( `\n` ) }\n${ footer }`
    }
    return {
        sent,
        get screen() {
            return screen
        },
        capture: async () => screen,
        send_text: async text => {
            sent.push( [ `text`, text ] )
            render()
        },
        send_keys: async key => {
            sent.push( [ `keys`, key ] )
            const all = items()
            if( key === `Up` || key === `Down` ) {
                cursor = ( cursor + ( key === `Up` ? -1 : 1 ) + all.length ) % all.length
                render()
            }
            if( key === `Enter` && all[ cursor ].more ) {
                expanded = !expanded
                render()
            }
            if( key === `Escape` ) screen = claude_ready
            if( key === `s` && !all[ cursor ].more ) screen = `${ claude_ready }\n❯ /model\n  ⎿  Set model to ${ all[ cursor ].row[ 0 ].replace( / ✔$/, `` ) } for this session only`
        },
    }
}

describe( `native terminal controls`, () => {

    test( `leaves a Claude draft untouched`, async () => {
        const io = callbacks( claude_ready.replace( `Try "fix typecheck errors"`, `first line\nsecond line` ), () => `` )
        await expect( terminal_control( { agent: `claude`, operation: `effort`, value: `low`, ...io } ) ).rejects.toMatchObject( { code: `CONTROL_PENDING` } )
        expect( io.sent ).toEqual( [] )
    } )

    test( `lists Claude's current native model choices and closes its own picker`, async () => {
        const picker = `${ claude_ready }\nSelect model\n❯ 1. Sonnet  Sonnet 5\n  2. Opus (1M context)  Opus 5\n  3. Opus 5.5 (disabled)  Update required`
        const io = callbacks( claude_ready, ( _, action, key ) => action === `text` ? picker : key === `Escape` ? claude_ready : picker )
        const result = await terminal_control( { agent: `claude`, operation: `model`, ...io } )
        expect( result.models.map( model => model.id ) ).toEqual( [ `sonnet`, `opus[1m]`, null ] )
        expect( io.sent[ 0 ] ).toEqual( [ `text`, `/model` ] )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `Escape` ] )
    } )

    test( `treats Claude's dim suggested prompt as empty but a typed draft as a draft`, async () => {
        const suggestion = `${ claude_ready }\n❯\u00a0\x1b[2mRun it in the background instead\x1b[0m\n────`
        const io = claude_live()
        const result = await terminal_control( { agent: `claude`, operation: `model`, capture_styled: async () => suggestion, ...io } )
        expect( result.models ).toHaveLength( 12 )

        const typed = claude_live()
        const draft = async () => `${ claude_ready }\n❯\u00a0\x1b[39mRun it in the background instead\n────`
        await expect( terminal_control( { agent: `claude`, operation: `model`, capture_styled: draft, ...typed } ) ).rejects.toMatchObject( { code: `CONTROL_PENDING` } )
        expect( typed.sent ).toEqual( [] )
    } )

    test.each( [ `Try a suggested task`, `Try refactoring the\nauth module` ] )( `preserves dim borders around ghost text: %s`, async suggestion => {
        const styled = `Claude Code\n\x1b[2m────\x1b[0m\n❯ \x1b[2m${ suggestion }\n────\x1b[0m`
        const io = claude_live()
        const result = await terminal_control( { agent: `claude`, operation: `model`, capture_styled: async () => styled, ...io } )
        expect( result.models.length ).toBeGreaterThan( 0 )
    } )

    test.each( [
        `\x1b[2;37m`, `\x1b[2m\x1b[37m`, `\x1b[2m\x1b[38;2;22;0;2m`, `\x1b[2m\x1b[38:2::22:0:2m`,
    ] )( `recognizes dim suggestions across SGR changes: %s`, async style => {
        const io = claude_live()
        const styled = `Claude Code\n\x1b[2m────\x1b[m\n❯ ${ style }Suggested\nwrapped task\x1b[22m\n────`
        const result = await terminal_control( { agent: `claude`, operation: `model`, capture_styled: async () => styled, ...io } )
        expect( result.models ).toHaveLength( 12 )
    } )

    test.each( [ `\x1b[22m`, `\x1b[0m`, `\x1b[m` ] )( `keeps a real draft after dim reset %s`, async reset => {
        const io = claude_live()
        const styled = `Claude Code\n────\n❯ \x1b[2mSuggested${ reset }Actual draft\n────`
        await expect( terminal_control( { agent: `claude`, operation: `model`, capture_styled: async () => styled, ...io } ) ).rejects.toMatchObject( { code: `CONTROL_PENDING` } )
        expect( io.sent ).toEqual( [] )
    } )

    test.each( [ `38;2;0;2;22`, `48;5;2`, `58;2;2;0;22`, `38:2::0:2:22` ] )( `never treats extended colour %s as dim intensity`, async parameters => {
        const io = claude_live()
        const styled = `Claude Code\n────\n❯ \x1b[${ parameters }mActual draft\n────`
        await expect( terminal_control( { agent: `claude`, operation: `model`, capture_styled: async () => styled, ...io } ) ).rejects.toMatchObject( { code: `CONTROL_PENDING` } )
        expect( io.sent ).toEqual( [] )
    } )

    test.each( [ [ `model`, `toast` ], [ `model`, `transcript` ], [ `model`, `kept with changing footer` ], [ `effort`, `toast` ], [ `effort`, `transcript` ] ] )( `requires native readback when %s restores the same old %s`, async ( operation, source ) => {
        for( const apply of [ false, true ] ) {
            const value = operation === `model` ? `opus` : `low`
            const notice = source === `kept with changing footer` ? `Kept model as Opus\n  progress 0`
                : operation === `model` ? `Set model to Opus for this session only` : `Set effort level to low (this session only)`
            const stale = source !== `transcript`
                ? `Claude Code\n  ${ notice }\n────\n❯\n────`
                : `Claude Code\n❯ /${ operation }\n  ⎿ ${ notice }\n────\n❯\n────`
            let screen = stale
            let current = operation === `model` ? 0 : 2
            let cursor = current
            let opened = 0
            const render = () => {
                screen = operation === `model`
                    ? `Select model\nSwitch between Claude models.\n${ cursor === 0 ? `❯` : ` ` } 1. Sonnet\n${ cursor === 1 ? `❯` : ` ` } 2. Opus\nEnter to set as default · s to use this session only · Esc to cancel`
                    : `Effort\n${ ` `.repeat( cursor * 8 ) }▲\nlow     medium  high\n←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel`
            }
            const io = {
                capture: async () => screen,
                send_text: async () => {
                    opened++
                    cursor = current
                    render()
                },
                send_keys: async key => {
                    if( key === `s` ) {
                        if( apply ) current = cursor
                        screen = stale.replace( `progress 0`, `progress 1` )
                    } else if( key === `Escape` ) screen = stale
                    else {
                        if( key === `Up` || key === `Down` ) cursor = 1 - cursor
                        if( key === `Left` ) cursor = Math.max( 0, cursor - 1 )
                        if( key === `Right` ) cursor = Math.min( 2, cursor + 1 )
                        render()
                    }
                },
            }
            const action = terminal_control( { agent: `claude`, operation, value, timeout_ms: 300, ...io } )
            if( apply ) expect( ( await action ).applied ).toBe( operation === `model` ? `Opus` : `low` )
            else await expect( action ).rejects.toThrow( `did not confirm` )
            expect( opened ).toBe( 2 )
            expect( screen ).toBe( stale )
        }
    } )

    test.each( [ `draft`, `dialog` ] )( `leaves a new %s untouched before Claude readback`, async kind => {
        const stale = `Claude Code\n  Set effort level to low (this session only)\n────\n❯\n────`
        const picker = `Effort\n▲\nlow     medium     high\n←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel`
        const external = kind === `draft` ? `Claude Code\n────\n❯ \x1b[37mMy new draft\n────`
            : `Select model\nSwitch between Claude models.\n❯ 1. Opus\nEsc to cancel`
        const io = callbacks( stale, ( _, action, key ) => action === `text` ? picker : key === `s` ? stale : picker )
        let styled_captures = 0
        const capture_styled = async () => ++styled_captures === 1 ? stale : external
        await expect( terminal_control( { agent: `claude`, operation: `effort`, value: `low`, capture_styled, ...io } ) ).rejects.toMatchObject( { code: `CONTROL_PENDING` } )
        expect( io.sent.filter( ( [ action ] ) => action === `text` ) ).toEqual( [ [ `text`, `/effort` ] ] )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `s` ] )
    } )

    test.each( [ true, false ] )( `ignores transcript slider glyphs during effort readback (native cursor: %s)`, async visible => {
        const stale = `Claude Code\n  Set effort level to low (this session only)\n────\n❯\n────`
        const transcript = `▲ Next.js build\nlow     medium     high\n`
        const slider = visible ? `                ▲\n` : ``
        const picker = `${ transcript }Effort\n${ slider }low     medium  high\n←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel`
        const io = callbacks( stale, ( _, action, key ) => action === `text` ? picker : [ `s`, `Escape` ].includes( key ) ? stale : picker )
        await expect( terminal_control( { agent: `claude`, operation: `effort`, value: `low`, ...io } ) ).rejects.toThrow( `did not confirm` )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `Escape` ] )
    } )

    test( `does not guess effort readback when the slider cursor is missing`, async () => {
        const stale = `Claude Code\n  Set effort level to low (this session only)\n────\n❯\n────`
        const picker = `low     medium     high\nEffort\n←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel`
        const io = callbacks( stale, ( _, action, key ) => action === `text` ? picker : [ `s`, `Escape` ].includes( key ) ? stale : picker )
        await expect( terminal_control( { agent: `claude`, operation: `effort`, value: `low`, ...io } ) ).rejects.toThrow( `did not confirm` )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `Escape` ] )
    } )

    test( `waits past slash autocomplete and lists a wrapping Claude picker in one cycle`, async () => {
        const io = claude_live()
        const result = await terminal_control( { agent: `claude`, operation: `model`, ...io } )
        expect( result.models ).toHaveLength( 12 )
        expect( result.models.map( model => model.id ) ).toEqual( [ `default`, `opus-5.5`, `fable-5.1`, `haiku-4.5`, `sonnet-5`, `opus-5`, `fable-5`, `opus-4.8`, `opus-4.7`, `opus-4.6`, `sonnet-4.6`, null ] )
        expect( io.sent.filter( ( [ , key ] ) => key === `Up` || key === `Down` ) ).toHaveLength( 12 )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `Escape` ] )
        expect( io.screen ).toBe( claude_ready )
    } )

    test.each( [ 4, 12 ] )( `expands Claude 2.1.330's More models row to list the full catalog (window %i)`, async window => {
        const io = claude_expander_live( { window } )
        const result = await terminal_control( { agent: `claude`, operation: `model`, ...io } )
        expect( result.models.map( model => model.id ) ).toEqual( [ `default`, `opus-5.5`, `fable-5.2`, `sonnet-5.5`, `haiku-5.5`, `fable-5.1`, `haiku-4.5`, `sonnet-5`, `opus-5`, `opus-4.6` ] )
        expect( result.models.find( model => model.selected ).id ).toBe( `fable-5.2` )
        expect( io.sent.filter( ( [ , key ] ) => key === `Enter` ) ).toHaveLength( 1 )
        expect( io.screen ).toBe( claude_ready )
    } )

    test.each( [ [ `opus-4.6`, `Opus 4.6` ], [ `haiku-5.5`, `Haiku 5.5` ], [ `claude-opus-5-5`, `Opus 5.5` ] ] )( `selects %s across Claude's expander row`, async ( value, alias ) => {
        const io = claude_expander_live()
        const result = await terminal_control( { agent: `claude`, operation: `model`, value, ...io } )
        expect( result.applied ).toBe( alias )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `s` ] )
    } )

    test( `waits past a cursorless redraw while stepping to a Claude model`, async () => {
        const io = claude_expander_live()
        let blank = false
        const capture = async () => {
            if( !blank ) return io.capture()
            blank = false
            return io.screen.replace( `❯ `, `  ` )
        }
        const send_keys = async key => {
            await io.send_keys( key )
            blank = key === `Down`
        }
        const result = await terminal_control( { agent: `claude`, operation: `model`, value: `opus-4.6`, ...io, capture, send_keys } )
        expect( result.applied ).toBe( `Opus 4.6` )
    } )

    test( `switches Claude by API model ID mid-turn and reads its notice`, async () => {
        const io = claude_live( { busy: true } )
        const result = await terminal_control( { agent: `claude`, operation: `model`, value: `claude-fable-5-1`, busy: true, ...io } )
        expect( result.applied ).toBe( `Fable 5.1` )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `s` ] )
    } )

    test( `a lingering Opus 5.5 notice does not confirm Opus 5`, async () => {
        const io = claude_live( { busy: true } )
        const stale = `Working…\n${ ` `.repeat( 60 ) }Set model to Opus 5.5 for this session only\n────\n❯\n────`
        let pressed = false
        const capture = async () => pressed ? stale : io.capture()
        const send_keys = async key => {
            await io.send_keys( key )
            pressed ||= key === `s`
        }
        await expect( terminal_control( { agent: `claude`, operation: `model`, value: `opus-5`, busy: true, timeout_ms: 50, send_text: io.send_text, capture, send_keys } ) ).rejects.toThrow( `timed out` )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `s` ] )
    } )

    test( `rejects an update-only Claude model and closes the picker`, async () => {
        const io = claude_live()
        await expect( terminal_control( { agent: `claude`, operation: `model`, value: `sonnet-5.5`, ...io } ) ).rejects.toMatchObject( { code: `CONTROL_UNSUPPORTED` } )
        expect( io.sent.filter( ( [ , key ] ) => key === `Escape` ) ).toHaveLength( 1 )
        expect( io.screen ).toBe( claude_ready )
    } )

    test( `names ambiguous Claude family matches`, async () => {
        const io = claude_live()
        await expect( terminal_control( { agent: `claude`, operation: `model`, value: `fable`, ...io } ) ).rejects.toThrow( `Matches: Fable 5.1, Fable 5.` )
        expect( io.screen ).toBe( claude_ready )
    } )

    test( `selects Claude effort for this session and reads native confirmation`, async () => {
        const picker = `${ claude_ready }\nEffort\nlow     medium     high     xhigh      max`
        const confirmed = `${ claude_ready }\n❯ /effort\n  ⎿  Set effort level to low (this session only): Quick implementation`
        const io = callbacks( claude_ready, ( _, action, key ) => action === `text` ? picker : key === `s` ? confirmed : picker )
        const result = await terminal_control( { agent: `claude`, operation: `effort`, value: `low`, ...io } )
        expect( result.applied ).toBe( `low` )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `s` ] )
    } )

    test.each( [ `opus-5.5`, `claude-opus-5-5-20260101` ] )( `resolves %s from Claude's live family description`, async value => {
        const picker = `${ claude_ready }\nSelect model\n❯ 1. Opus  Opus 5.5 · Best for everyday tasks\n  2. Default (recommended)  Opus 5.5 · Best for everyday tasks\n  3. Opus (1M context)  Opus 5.5 · Long sessions`
        const confirmed = `${ claude_ready }\n❯ /model\n  ⎿  Set model to Opus 5.5 for this session only`
        const io = callbacks( claude_ready, ( _, action, key ) => action === `text` ? picker : key === `s` ? confirmed : picker )
        expect( ( await terminal_control( { agent: `claude`, operation: `model`, value, ...io } ) ).applied ).toBe( `Opus` )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `s` ] )
    } )

    test( `rejects an unadvertised Claude model version`, async () => {
        const value = `claude-opus-5-6-20260101`
        const picker = `${ claude_ready }\nSelect model\nSwitch between Claude models.\n❯ 1. Opus  Opus 5.5 · Best for everyday tasks`
        const io = callbacks( claude_ready, ( _, action, key ) => action === `text` ? picker : key === `Escape` ? claude_ready : picker )
        await expect( terminal_control( { agent: `claude`, operation: `model`, value, ...io } ) ).rejects.toMatchObject( { code: `CONTROL_UNSUPPORTED` } )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `Escape` ] )
        expect( io.sent ).not.toContainEqual( [ `keys`, `s` ] )
    } )

    test.each( [ true, false ] )( `dismisses clipped Claude model rows (initial cursor visible: %s)`, async initially_selected => {
        const picker = `Select model\nSwitch between Claude models. Your pick becomes the default for new sessions.\n❯ 1. Opus  Opus 5.5`
        const clipped = `Select model\nSwitch between Claude models. Your pick becomes the default for new sessions.\n↑ 1. Opus  Opus 5.5`
        const initial = initially_selected ? picker : clipped
        const io = callbacks( claude_ready, ( _, action, key ) => action === `text` ? initial : key === `Escape` ? claude_ready : clipped )
        await expect( terminal_control( { agent: `claude`, operation: `model`, value: `opus-5.5`, ...io } ) ).rejects.toThrow( `clipped` )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `Escape` ] )
    } )

    test.each( [ `model`, `effort` ] )( `reads multiline %s confirmations without borrowing unrelated lines`, async operation => {
        const value = operation === `model` ? `Opus 5.5` : `low`
        const notice = operation === `model`
            ? `Set model to\n     Opus 5.5 for this session\n     only`
            : `Set effort level to\n     low (this session\n     only): Quick implementation`
        const picker = operation === `model`
            ? `${ claude_ready }\nSelect model\n❯ 1. Opus 5.5  Best for complex work`
            : `${ claude_ready }\nEffort\nlow     medium     high`
        for( const confirmed of [
            `${ claude_ready }\n❯ /${ operation }\n  ⎿  ${ notice }\n\nUnrelated output`,
            `Working…\n  ${ notice }\n────\n❯\n────`,
        ] ) {
            const io = callbacks( claude_ready, ( _, action, key ) => action === `text` ? picker : key === `s` ? confirmed : picker )
            expect( ( await terminal_control( { agent: `claude`, operation, value, ...io } ) ).applied ).toBe( value )
        }
    } )

    test( `reads wrapped Claude model confirmation on a narrow terminal`, async () => {
        const picker = `${ claude_ready }\nSelect model\n❯ 1. Opus (1M context)  Opus 5.5`
        const confirmed = `${ claude_ready }\n❯ /model\n  ⎿  Set model to Opus (1M context) for this session\n     only`
        const io = callbacks( claude_ready, ( _, action, key ) => action === `text` ? picker : key === `s` ? confirmed : picker )
        const result = await terminal_control( { agent: `claude`, operation: `model`, value: `opus[1m]`, timeout_ms: 300, ...io } )
        expect( result.applied ).toBe( `Opus (1M context)` )
    } )

    test( `reads a wide mid-turn effort notice directly above the composer`, async () => {
        const picker = `${ claude_ready }\nEffort\nlow     medium     high     xhigh      max`
        const confirmed = `Working…\n  Set effort level to low (this session only): Quick, straightforward impleme…\n────\n❯\n────`
        const io = callbacks( claude_ready, ( _, action, key ) => action === `text` ? picker : key === `s` ? confirmed : picker )
        const result = await terminal_control( { agent: `claude`, operation: `effort`, value: `low`, busy: true, timeout_ms: 300, ...io } )
        expect( result.applied ).toBe( `low` )
    } )

    test( `accepts a model ID emitted by Claude's picker`, async () => {
        const picker = `${ claude_ready }\nSelect model\n❯ 1. Default (recommended)  Sonnet 5\n  2. Opus (1M context)  Opus 5`
        const confirmed = `${ claude_ready }\n❯ /model\n  ⎿  Kept model as Default (this session only)`
        const io = callbacks( claude_ready, ( _, action, key ) => action === `text` ? picker : key === `s` ? confirmed : picker )
        const result = await terminal_control( { agent: `claude`, operation: `model`, value: `default`, ...io } )
        expect( result.applied ).toBe( `Default (recommended)` )
        expect( io.sent.at( -1 ) ).toEqual( [ `keys`, `s` ] )
    } )

    test( `dismisses an owned Claude picker after guarded capture expires`, async () => {
        const picker = `${ claude_ready }\nSelect model\n❯ 1. Sonnet  Sonnet 5\nEnter to set as default · s to use this session only · Esc to cancel`
        let screen = claude_ready
        let expired = false
        const sent = []
        const capture = async () => {
            if( expired ) throw new Error( `deadline expired` )
            return screen
        }
        const send_text = async text => {
            sent.push( text )
            screen = picker
            expired = true
        }
        const send_keys = async key => {
            sent.push( key )
        }
        const dismiss = async predicate => {
            if( predicate( screen ) ) {
                sent.push( `unguarded Escape` )
                screen = claude_ready
            }
        }
        await expect( terminal_control( { agent: `claude`, operation: `model`, capture, send_text, send_keys, dismiss } ) ).rejects.toThrow( `deadline expired` )
        expect( sent ).toEqual( [ `/model`, `unguarded Escape` ] )
        expect( screen ).toBe( claude_ready )
    } )

    test( `reports the effort a Claude model switch moved, so the bridge records it`, async () => {
        const picker = `${ claude_ready }\nSelect model\n❯ 1. Sonnet  Sonnet 5\n  2. Opus  Opus 5\nEnter to set as default · s to use this session only · Esc to cancel`
        const moved = picker.replace( `❯ 1.`, `  1.` ).replace( `  2. Opus`, `❯ 2. Opus` )
        // Opus comes up on its own default effort: medium
        const confirmed = `${ claude_ready.replace( `high · /effort`, `medium · /effort` ) }\n❯ /model\n  ⎿  Set model to Opus 5 for this session only`
        const io = callbacks( claude_ready, ( screen, action, key ) => {
            if( action === `text` ) return picker
            if( key === `Down` ) return moved
            if( key === `s` ) return confirmed
            return screen
        } )
        const result = await terminal_control( { agent: `claude`, operation: `model`, value: `opus`, ...io } )
        expect( result ).toMatchObject( { applied: `Opus`, changed: { effort: `medium` } } )
        expect( result.message ).toContain( `Effort changed from high to medium` )
    } )

    test( `sends one Escape for an unsupported Claude model despite stale rendering`, async () => {
        const picker = `${ claude_ready }\nSelect model\n❯ 1. Sonnet  Sonnet 5\nEnter to set as default · s to use this session only · Esc to cancel`
        const io = callbacks( claude_ready, () => picker )
        await expect( terminal_control( { agent: `claude`, operation: `model`, value: `unavailable-model`, ...io } ) ).rejects.toMatchObject( { code: `CONTROL_UNSUPPORTED` } )
        expect( io.sent.filter( event => event[ 1 ] === `Escape` ) ).toEqual( [ [ `keys`, `Escape` ] ] )
    } )

    test( `dismisses nested Claude effort picker after model fallback expires`, async () => {
        const model_picker = `${ claude_ready }\nSelect model\n❯ 1. Haiku  Haiku 4.5\nEffort not supported for Haiku\nEnter to set as default · s to use this session only · Esc to cancel`
        const model_confirmed = `${ claude_ready }\n❯ /model\n  ⎿  Set model to Haiku 4.5 for this session only`
        const effort_picker = `${ model_confirmed }\nEffort\nlow     medium     high     xhigh      max\n←/→ to adjust · Enter to confirm · s for this session only · Esc to cancel`
        let screen = claude_ready
        let expired = false
        const sent = []
        const capture = async () => {
            if( expired ) throw new Error( `deadline expired` )
            return screen
        }
        const send_text = async text => {
            sent.push( text )
            if( text === `/model` ) screen = model_picker
            else {
                screen = effort_picker
                expired = true
            }
        }
        const send_keys = async key => {
            sent.push( key )
            if( key === `s` ) screen = model_confirmed
        }
        const dismiss = async predicate => {
            if( predicate( screen ) ) {
                sent.push( `unguarded Escape` )
                screen = claude_ready
            }
        }
        await expect( terminal_control( { agent: `claude`, operation: `model`, value: `haiku`, capture, send_text, send_keys, dismiss } ) ).rejects.toThrow( `deadline expired` )
        expect( sent.filter( event => event === `unguarded Escape` ) ).toEqual( [ `unguarded Escape` ] )
        expect( sent ).toContain( `/effort` )
        expect( screen ).toBe( claude_ready )
    } )

    test( `does not dismiss historical dialog text after a failed command`, async () => {
        let screen = claude_ready
        let expired = false
        let dismissed = false
        const capture = async () => {
            if( expired ) throw new Error( `deadline expired` )
            return screen
        }
        const send_text = async () => {
            screen = `${ claude_ready }\n❯ Earlier note: Select model is in the manual.`
            expired = true
        }
        const dismiss = async predicate => {
            dismissed = predicate( screen )
        }
        await expect( terminal_control( { agent: `claude`, operation: `model`, capture, send_text, send_keys: async () => {}, dismiss } ) ).rejects.toThrow( `deadline expired` )
        expect( dismissed ).toBe( false )
    } )

    test( `dismisses an OpenCode picker when its guarded cleanup also expires`, async () => {
        const ready = `┃\n┃  Ask anything… "Fix broken tests"\n┃\n┃  Build · GPT-6 Luna OpenRouter\n╹▀▀▀▀▀▀`
        let screen = `${ ready }\nSelect model  esc\nSearch\nRecent\nGPT-6 Luna  OpenRouter\nConnect provider ctrl+a`
        let calls = 0
        let dismissed = false
        const capture = async () => {
            if( ++calls > 2 ) throw new Error( `deadline expired` )
            return calls === 1 ? ready : screen
        }
        const send_text = async () => {}
        const dismiss = async predicate => {
            dismissed = predicate( screen )
            if( dismissed ) screen = ready
        }
        const target = { id: `openrouter/openai/gpt-5.6-luna`, provider_id: `openrouter`, name: `GPT-5.6 Luna`, effort: `default` }
        await expect( terminal_control( { agent: `opencode`, operation: `model`, value: target.id, target, capture, send_text, send_keys: async () => {}, dismiss } ) ).rejects.toThrow( `deadline expired` )
        expect( dismissed ).toBe( true )
        expect( screen ).toBe( ready )
    } )

    test( `reads a 220-column OpenCode pane through its sidebar cut before touching the composer`, async () => {
        // Real 1.19.6 sidebar rows (Context, LSP) share the composer rows of a short pane
        const wide = readFileSync( new URL( `./fixtures/opencode/composer-short-sidebar-1.19.6.txt`, import.meta.url ), `utf8` )
        for( const styled of [ false, true ] ) {
            const io = callbacks( wide, screen => screen )
            const capture_styled = styled ? async () => wide : undefined
            // Past ensure_safe: the controller itself refuses the unresolved target, nothing pending
            await expect( terminal_control( { agent: `opencode`, operation: `model`, value: `x/y`, target: {}, ...io, capture_styled } ) ).rejects.toThrow( `resolved catalog target` )
        }
        // A draft in the same wide composer is still a draft
        const draft = wide.replace( `Ask anything… "Fix a TODO in the codebase"`, `half-written instruction` )
        await expect( terminal_control( { agent: `opencode`, operation: `model`, value: `x/y`, target: {}, ...callbacks( draft, screen => screen ) } ) ).rejects.toMatchObject( { code: `CONTROL_PENDING` } )
    } )

    test( `rejects OpenCode when its composer contains a draft`, async () => {
        const screen = `┃\n┃  unfinished instruction\n┃\n┃  Build · GPT-6 Luna OpenRouter\n╹▀▀▀▀▀▀`
        const io = callbacks( screen, () => `` )
        await expect( terminal_control( { agent: `opencode`, operation: `model`, value: `openrouter/openai/gpt-6-luna`, ...io } ) ).rejects.toMatchObject( { code: `CONTROL_PENDING` } )
        expect( io.sent ).toEqual( [] )
    } )

    test( `switches OpenCode model and selects a compatible variant`, async () => {
        const ready = `┃\n┃  Ask anything… "Fix broken tests"\n┃\n┃  Build · GPT-6 Luna OpenRouter\n╹▀▀▀▀▀▀`
        const picker = `${ ready }\nSelect model  esc\nSearch\nRecent\nGPT-6 Luna  OpenRouter\nConnect provider ctrl+a`
        const filtered = `${ ready }\nSelect model  esc\nGPT-5.6 Luna\nGPT-5.6 Luna  OpenRouter\nGPT-5.6 Luna Pro  OpenRouter\nConnect provider ctrl+a`
        const variants = `${ ready }\nSelect variant  esc\nSearch\nDefault\nnone\nlow\nmedium\nhigh`
        const filtered_variant = `${ ready }\nSelect variant  esc\nhigh\nhigh`
        const changed = ready.replace( `GPT-6 Luna OpenRouter`, `GPT-5.6 Luna OpenRouter · high` )
        const io = callbacks( ready, ( screen, action, key, query ) => {
            if( action === `text` ) return picker
            if( key === `-l` && query === `GPT-5.6 Luna` ) return filtered
            if( key === `Enter` && screen === filtered ) return variants
            if( key === `-l` && query === `high` ) return filtered_variant
            if( key === `Enter` && screen === filtered_variant ) return changed
            return screen
        } )
        const target = { id: `openrouter/openai/gpt-5.6-luna`, provider_id: `openrouter`, name: `GPT-5.6 Luna`, efforts: [ `low`, `medium`, `high` ], effort: `high` }
        const result = await terminal_control( { agent: `opencode`, operation: `model`, value: target.id, target, ...io } )
        expect( result.applied ).toBe( target.id )
        // The variant it picked is the live effort now (the web header records it)
        expect( result.changed ).toEqual( { effort: `high` } )
        expect( io.sent ).toEqual( [ [ `text`, `/models` ], [ `keys`, `-l`, `GPT-5.6 Luna` ], [ `keys`, `Enter` ], [ `keys`, `-l`, `high` ], [ `keys`, `Enter` ] ] )
    } )

} )
