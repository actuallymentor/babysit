import { describe, expect, it } from 'bun:test'

import { get_agent } from '../src/agents/index.js'
import { passthrough_bypasses_approvals } from '../src/agents/approval_bypass.js'
import { launch_approval_bypass } from '../src/cli/start.js'

/**
 * Approval-bypass flags in the raw passthrough: each agent owns its alias
 * list; the launch stores the answer as `approval_bypass`.
 */

const bypasses = ( name, args ) => passthrough_bypasses_approvals( get_agent( name ), args )

describe( `passthrough_bypasses_approvals`, () => {

    it( `Claude: skip-permissions and bypassPermissions mode, both spellings`, () => {
        expect( bypasses( `claude`, [ `--dangerously-skip-permissions` ] ) ).toBe( true )
        expect( bypasses( `claude`, [ `--model`, `opus`, `--permission-mode`, `bypassPermissions` ] ) ).toBe( true )
        expect( bypasses( `claude`, [ `--permission-mode=bypassPermissions` ] ) ).toBe( true )
        expect( bypasses( `claude`, [ `--permission-mode`, `plan` ] ) ).toBe( false )
        expect( bypasses( `claude`, [ `--model`, `opus` ] ) ).toBe( false )
        expect( bypasses( `claude`, [] ) ).toBe( false )
    } )

    it( `Codex: every alias, with = and quoted config forms`, () => {
        for( const args of [
            [ `--dangerously-bypass-approvals-and-sandbox` ],
            [ `--yolo` ],
            [ `--full-auto` ],
            [ `-a`, `never` ],
            [ `-a=never` ],
            [ `--ask-for-approval`, `never` ],
            [ `--ask-for-approval=never` ],
            [ `-c`, `approval_policy=never` ],
            [ `-c`, `approval_policy="never"` ],
            [ `-c`, `approval_policy = 'never'` ],
            [ `-c=approval_policy=never` ],
            [ `--config`, `approval_policy="never"` ],
        ] ) expect( [ args, bypasses( `codex`, args ) ] ).toEqual( [ args, true ] )

        for( const args of [
            [ `-a`, `on-request` ],
            [ `--ask-for-approval`, `untrusted` ],
            [ `-c`, `approval_policy=on-request` ],
            [ `-c`, `model_reasoning_effort=high` ],
            // Babysit's own Docker flag is never in the passthrough, and is no bypass
            [ `--sandbox`, `danger-full-access` ],
            [ `never` ],
        ] ) expect( [ args, bypasses( `codex`, args ) ] ).toEqual( [ args, false ] )
    } )

    it( `OpenCode and antigravity: their skip-permissions flag`, () => {
        expect( bypasses( `opencode`, [ `--dangerously-skip-permissions` ] ) ).toBe( true )
        expect( bypasses( `antigravity`, [ `--dangerously-skip-permissions` ] ) ).toBe( true )
        expect( bypasses( `opencode`, [ `--model`, `x` ] ) ).toBe( false )
    } )

    it( `an agent without a list never bypasses`, () => {
        expect( passthrough_bypasses_approvals( {}, [ `--yolo` ] ) ).toBe( false )
        expect( passthrough_bypasses_approvals( null, [ `--yolo` ] ) ).toBe( false )
    } )

} )

describe( `launch_approval_bypass`, () => {

    const claude = get_agent( `claude` )

    it( `a new launch reads the raw passthrough`, () => {
        expect( launch_approval_bypass( claude, [ `--dangerously-skip-permissions` ] ) ).toBe( true )
        expect( launch_approval_bypass( claude, [] ) ).toBe( false )
    } )

    it( `resume keeps the stored value; a legacy unreplayable record stays fail-closed`, () => {
        expect( launch_approval_bypass( claude, [], { approval_bypass: true } ) ).toBe( true )
        expect( launch_approval_bypass( claude, [], { approval_bypass: false } ) ).toBe( false )
        expect( launch_approval_bypass( claude, [ `--dangerously-skip-permissions` ], { approval_bypass: false } ) ).toBe( true )
        expect( launch_approval_bypass( claude, [], { launch_spec: { args: [], unsupported: true } } ) ).toBe( true )
        expect( launch_approval_bypass( claude, [], { launch_spec: { args: [], unsupported: false } } ) ).toBe( false )
    } )

} )
