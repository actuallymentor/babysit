import { describe, expect, it } from 'bun:test'

import { get_agent } from '../src/agents/index.js'
import { EFFORTS } from '../web/src/modules/launch_options.js'

// The host publishes each agent's defaults.effort for the pickers to name (`medium (default)`)
describe( `agent default efforts`, () => {

    it( `are levels the web offers, so the named segment exists`, () => {
        for( const [ agent, levels ] of Object.entries( EFFORTS ) ) {
            const { effort } = get_agent( agent ).defaults
            if( effort ) expect( levels ).toContain( effort )
        }
    } )

} )
