import { describe, expect, it } from 'bun:test'

import { get_agent } from '../src/agents/index.js'
import { DEFAULT_EFFORTS, EFFORTS } from '../web/src/modules/launch_options.js'

// The web names each agent's default effort (`medium (default)`): keep it what a launch passes
describe( `web launch defaults`, () => {

    it( `match the agents' own default efforts`, () => {
        for( const agent of Object.keys( EFFORTS ) ) expect( DEFAULT_EFFORTS[ agent ] ).toBe( get_agent( agent ).defaults.effort )
    } )

} )
