/**
 * Approval-bypass detection for the raw passthrough a user gave the agent
 * (`babysit start -- --dangerously-skip-permissions`). Each agent definition
 * owns its alias list as `approval_bypass_flags`; Babysit's own flags (yolo,
 * the Docker Codex `--sandbox danger-full-access`) never pass through here.
 *
 *   [ flag ]          the flag alone bypasses
 *   [ flag, value ]   `flag value` or `flag=value`; quotes and spaces in the
 *                     value are ignored (`-c approval_policy="never"`)
 */

// `approval_policy = "never"` and approval_policy=never compare equal
const normalize = value => String( value ).replace( /["'\s]/g, `` )

/**
 * Whether one alias appears in the args.
 * @param {string[]} args - Raw passthrough
 * @param {string[]} alias - [ flag ] or [ flag, value ]
 * @returns {boolean}
 */
const has_alias = ( args, [ flag, value ] ) => args.some( ( argument, index ) => {

    if( typeof argument !== `string` ) return false

    // A bare switch: exact match only
    if( value === undefined ) return argument === flag

    // `flag value` or `flag=value`
    if( argument === flag ) return typeof args[ index + 1 ] === `string` && normalize( args[ index + 1 ] ) === normalize( value )
    return argument.startsWith( `${ flag }=` ) && normalize( argument.slice( flag.length + 1 ) ) === normalize( value )

} )

/**
 * Whether the raw passthrough turns off the agent's approvals.
 * @param {Object} agent - Agent definition (`approval_bypass_flags`)
 * @param {string[]} [args] - Raw passthrough args, before Babysit adds its own
 * @returns {boolean}
 */
export const passthrough_bypasses_approvals = ( agent, args = [] ) => {

    const aliases = agent?.approval_bypass_flags || []
    return Array.isArray( args ) && aliases.some( alias => has_alias( args, alias ) )

}
