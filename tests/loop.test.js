import { describe, it, expect } from 'bun:test'
import { mkdtempSync, rmSync, writeFileSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

import { apply_loop, loop_queue_item } from '../src/modes/loop.js'

const make_rules = () => [ {
    on: { type: `idle` },
    do: `old action`,
    timeout_s: 30,
    run_on_start: true,
} ]

describe( `apply_loop`, () => {

    it( `keeps project LOOP.md available when host preferences are isolated`, () => {

        const workspace = mkdtempSync( join( tmpdir(), `babysit-loop-local-` ) )
        const local_loop = join( workspace, `LOOP.md` )
        writeFileSync( local_loop, `Project instructions` )

        try {
            const rules = make_rules()
            apply_loop( rules, workspace, { include_global_loop: false } )
            expect( rules[0].do ).toBe( local_loop )
            // The user's idle timeout and run_on_start survive the action override
            expect( rules[0].timeout_s ).toBe( 30 )
            expect( rules[0].run_on_start ).toBe( true )
        } finally {
            rmSync( workspace, { recursive: true, force: true } )
        }

    } )

    it( `uses the built-in fallback without reading host ~/.agents/LOOP.md`, () => {

        const workspace = mkdtempSync( join( tmpdir(), `babysit-loop-isolated-` ) )

        try {
            const rules = make_rules()
            apply_loop( rules, workspace, { include_global_loop: false } )
            expect( rules[0].do ).toEqual( { text: `Keep going` } )
        } finally {
            rmSync( workspace, { recursive: true, force: true } )
        }

    } )

    it( `keeps an explicit --config idle rule instead of LOOP.md`, () => {

        const workspace = mkdtempSync( join( tmpdir(), `babysit-loop-config-` ) )
        writeFileSync( join( workspace, `LOOP.md` ), `Project instructions` )

        try {
            const rules = make_rules()
            apply_loop( rules, workspace, { config_path: join( workspace, `errors.yaml` ) } )
            expect( rules[0].do ).toBe( `old action` )
        } finally {
            rmSync( workspace, { recursive: true, force: true } )
        }

    } )

    it( `no longer inserts an idle rule: the loop is a repeat queue item`, () => {

        const workspace = mkdtempSync( join( tmpdir(), `babysit-loop-config-empty-` ) )

        try {
            const rules = []
            apply_loop( rules, workspace, { include_global_loop: false, config_path: join( workspace, `errors.yaml` ) } )
            expect( rules ).toEqual( [] )
            expect( loop_queue_item( rules, workspace, { include_global_loop: false } ) ).toEqual( { text: `Keep going`, trigger: `repeat`, source: `loop` } )
            writeFileSync( join( workspace, `LOOP.md` ), `  Do the next thing\n` )
            expect( loop_queue_item( rules, workspace, { include_global_loop: false } ).text ).toBe( `Do the next thing` )
            // An explicit --config idle rule is the loop: nothing seeded
            expect( loop_queue_item( make_rules(), workspace, { config_path: join( workspace, `errors.yaml` ) } ) ).toBe( null )
        } finally {
            rmSync( workspace, { recursive: true, force: true } )
        }

    } )

} )
