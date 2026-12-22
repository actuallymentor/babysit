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

/**
 * Whether Babysit answers the prompts that still stop a YOLO session.
 * One rule for both routes: Claude's PermissionRequest hook and the pane monitor.
 * @param {boolean} yolo - The session runs with --yolo
 * @param {Object} [config] - Session config (`yolo_approve_dangerous_commands`)
 * @returns {boolean}
 */
export const approves_prompts = ( yolo, config = {} ) => Boolean( yolo ) && config?.yolo_approve_dangerous_commands !== false

// `approval_policy = "never"` and approval_policy=never compare equal
const normalize = value => String( value ).replace( /["'\s]/g, `` )

/**
 * Whether one alias appears in the args.
 * @param {string[]} args - Raw passthrough
 * @param {string[]} alias - [ flag ] or [ flag, value ]
 * @returns {boolean}
 */
const has_alias = ( args, [ flag, value ] ) => {

    // Options end at `--`: what follows is positional (a prompt), never a flag
    const end = args.indexOf( `--` )
    const options = end >= 0 ? args.slice( 0, end ) : args
    const short = /^-[^-]$/.test( flag )

    return options.some( ( argument, index ) => {

        if( typeof argument !== `string` ) return false

        // A bare switch: exact match only
        if( value === undefined ) return argument === flag

        // `flag value`, `flag=value`, and for short flags the attached `-anever`
        if( argument === flag ) return typeof options[ index + 1 ] === `string` && normalize( options[ index + 1 ] ) === normalize( value )
        if( argument.startsWith( `${ flag }=` ) ) return normalize( argument.slice( flag.length + 1 ) ) === normalize( value )
        return short && argument.startsWith( flag ) && normalize( argument.slice( flag.length ) ) === normalize( value )

    } )

}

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
