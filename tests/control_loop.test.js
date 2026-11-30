import { describe, expect, it } from 'bun:test'
import { mkdtempSync, rmSync } from 'fs'
import { join } from 'path'
import { tmpdir } from 'os'

import { create_loop_controller, set_repeat_item } from '../src/control/loop.js'
import { read_queue } from '../src/threads/queue.js'

describe( `babysit loop toggle`, () => {

    it( `adds and removes the repeat queue item across record and tmux label`, async () => {
        const session = { babysit_id: `b1`, tmux_session: `babysit_b1`, name: `feature`, pwd: `/w/app`, modifiers: [ `yolo`, `ignore-host-agents-md` ] }
        const updates = []
        const labels = []
        const repeats = []
        const controller = create_loop_controller( session, {
            thread_id: `t1`, workspace: `/nonexistent/app`,
            load_rules: () => [],
            update: ( id, changes ) => updates.push( changes.modifiers ),
            set_label: async ( name, label ) => labels.push( [ name, label ] ),
            set_repeat: ( thread_id, item ) => repeats.push( [ thread_id, item?.text ?? null ] ),
        } )

        expect( controller.enabled ).toBe( false )
        expect( await controller.toggle() ).toBe( `Looping is now enabled.` )
        expect( controller.enabled ).toBe( true )
        expect( repeats.at( -1 ) ).toEqual( [ `t1`, `Keep going` ] )
        expect( updates.at( -1 ) ).toEqual( [ `yolo`, `ignore-host-agents-md`, `loop` ] )
        expect( labels.at( -1 )[0] ).toBe( `babysit_b1` )

        expect( await controller.toggle() ).toBe( `Looping is now disabled.` )
        expect( repeats.at( -1 ) ).toEqual( [ `t1`, null ] )
        expect( updates.at( -1 ) ).toEqual( [ `yolo`, `ignore-host-agents-md` ] )
    } )

    it( `survives a tmux label failure`, async () => {
        const session = { babysit_id: `b1`, tmux_session: `gone`, modifiers: [] }
        const controller = create_loop_controller( session, {
            thread_id: `t1`, workspace: `/w`, load_rules: () => [], update: () => {},
            set_label: async () => {
                throw new Error( `no server` )
            },
            set_repeat: () => {},
        } )
        expect( await controller.toggle() ).toBe( `Looping is now enabled.` )
    } )

    it( `set_repeat_item keeps one repeat item, replacing its text`, () => {
        const root = mkdtempSync( join( tmpdir(), `babysit-loop-queue-` ) )
        try {
            set_repeat_item( `t1`, { text: `Keep going` }, { root } )
            set_repeat_item( `t1`, { text: `Again` }, { root } )
            expect( read_queue( `t1`, { root } ).items.map( item => [ item.trigger, item.text, item.source ] ) ).toEqual( [ [ `repeat`, `Again`, `loop` ] ] )
            set_repeat_item( `t1`, null, { root } )
            expect( read_queue( `t1`, { root } ).items ).toEqual( [] )
        } finally {
            rmSync( root, { recursive: true, force: true } )
        }
    } )

} )
