import { describe, expect, it } from 'bun:test'

import { get_agent } from '../src/agents/index.js'
import { DEFAULT_EFFORTS, DEFAULT_MODELS } from '../web/src/modules/launch_options.js'

// The Fork sheet names each agent's default model and effort: keep it equal to what a launch uses
describe( `web launch defaults`, () => {

    it( `match the agents' own defaults`, () => {
        for( const [ agent, model ] of Object.entries( DEFAULT_MODELS ) ) expect( get_agent( agent ).defaults.model ).toBe( model )
        for( const [ agent, effort ] of Object.entries( DEFAULT_EFFORTS ) ) expect( get_agent( agent ).defaults.effort ).toBe( effort )
    } )

    it( `name no fixed model for agents that resolve their own`, () => {
        for( const agent of [ `antigravity`, `opencode` ] ) expect( typeof get_agent( agent ).defaults.model ).not.toBe( `string` )
    } )

} )
