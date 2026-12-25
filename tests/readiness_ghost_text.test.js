import { describe, expect, it } from 'bun:test'
import { assess_readiness } from '../src/threads/readiness.js'
import { get_agent } from '../src/agents/index.js'
import { without_ghost_text } from '../src/tmux/ghost_text.js'
import { strip_ansi } from '../src/babysit/matcher.js'

// Styled tail of a real Claude 2.1.333 pane (`capture-pane -e`) after a turn
const rule = `\x1b[38;5;244m${ `─`.repeat( 60 ) }`
const pane = composer => [
    `\x1b[38;5;246m● done\x1b[39m`,
    rule,
    `\x1b[39m❯ ${ composer }`,
    rule,
    `\x1b[39m  \x1b[35myolo·clone\x1b[38;5;246m \x1b[33m⎇ HEAD\x1b[39m`,
    `  \x1b[38;5;211m⏵⏵ bypass permissions on\x1b[38;5;246m (shift+tab to cycle)\x1b[39m`,
].join( `\n` )

const ready = screen => assess_readiness( { agent: get_agent( `claude` ), screen, activity: `idle` } )

describe( `readiness over Claude's suggested prompt`, () => {

    it( `is ready behind the dim suggestion Claude pre-fills after a turn`, () => {
        const styled = pane( `\x1b[2mcat hello.txt\x1b[0m` )
        // Plain text mistakes it for a draft: the queue would wait forever
        expect( ready( strip_ansi( styled ) ).ready ).toBe( false )
        expect( ready( without_ghost_text( styled ) ) ).toEqual( { ready: true, blocked: null } )
    } )

    it( `finds the suggestion above a long subagent list`, () => {
        const agents = [ `  ● main`, ...Array.from( { length: 9 }, ( _, i ) => `  ◯ general-purpose  Task ${ i }   2m 59s · ↓ 35.6k tokens` ) ].join( `\n` )
        const turn = { reports_turns: true, state: `closed` }
        const read = composer => assess_readiness( { agent: get_agent( `claude` ), screen: without_ghost_text( `${ pane( composer ) }\n${ agents }` ), activity: `waiting`, turn } )
        expect( read( `\x1b[2mcat hello.txt\x1b[0m` ).turn_over ).toBe( true )
        expect( read( `my own draft` ).turn_over ).toBe( false )
    } )

    it( `handles the › prompt newer Claude builds draw`, () => {
        const styled = pane( `\x1b[2mrun the tests\x1b[0m` ).replace( `❯`, `›` )
        expect( ready( without_ghost_text( styled ) ) ).toEqual( { ready: true, blocked: null } )
    } )

    it( `still refuses a person's real draft`, () => {
        expect( ready( without_ghost_text( pane( `my own draft` ) ) ) ).toEqual( { ready: false, blocked: `unknown` } )
    } )

    it( `keeps dim text beside a person's text: the whole thing is a draft`, () => {
        const styled = pane( `fix the \x1b[2m[Pasted text #1 +30 lines]\x1b[0m` )
        expect( without_ghost_text( styled ) ).toBe( strip_ansi( styled ) )
    } )

    it( `never strips inside a dialog's numbered options`, () => {
        const styled = [ `Do you want to proceed?`, `\x1b[39m❯ 1. Yes`, `  \x1b[2m2. No, exit\x1b[0m`, rule, `  \x1b[2mEsc to cancel\x1b[0m` ].join( `\n` )
        expect( without_ghost_text( styled ) ).toBe( strip_ansi( styled ) )
    } )

    it( `only strips the composer at the bottom of the pane`, () => {
        const transcript = Array.from( { length: 12 }, ( _, index ) => `output line ${ index }` )
        const styled = [ `\x1b[39m❯\u00a0\x1b[2mold echo\x1b[0m`, rule, ...transcript ].join( `\n` )
        expect( without_ghost_text( styled ) ).toBe( strip_ansi( styled ) )
    } )

} )
