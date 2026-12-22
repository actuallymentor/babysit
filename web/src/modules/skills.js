/**
 * Skills in the composer's / menu. The host publishes them (fleet `skills`):
 * the user's own plus each repo's, every row saying which agents can run it.
 */

// How each agent is told to run a skill (checked live on all four, 2026-12-22)
const PREFIX = { claude: `/`, antigravity: `/`, codex: `$`, opencode: `@` }

const NONE = []

/**
 * What a thread's agent can run, by name; the user's own win over a repo's.
 * @param {Object} fleet - Published fleet
 * @param {Object} thread
 * @param {string} thread.agent
 * @param {string} [thread.repo_key]
 * @param {boolean} [thread.isolated] - Runs without host files: no user skills
 * @param {boolean} [thread.sandbox] - Mounts no repo: no repo skills
 * @returns {{ name: string, description: string, call: string }[]}
 */
export const skills_for = ( fleet, { agent, repo_key, isolated = false, sandbox = false } ) => {

    const prefix = PREFIX[ agent ]
    if( !prefix || !fleet?.skills ) return NONE

    const own = isolated ? NONE : fleet.skills.user || NONE
    const repo = !sandbox && Object.hasOwn( fleet.skills.repos || {}, repo_key ) ? fleet.skills.repos[ repo_key ] : NONE

    const by_name = new Map()
    for( const { name, description, agents } of [ ...own, ...repo ] ) {
        if( agents.includes( agent ) && !by_name.has( name ) ) by_name.set( name, { name, description, call: `${ prefix }${ name }` } )
    }
    return [ ...by_name.values() ].sort( ( a, b ) => a.name.localeCompare( b.name ) )

}

/**
 * The menu's rows for what is typed so far: only while the message is one `/word`.
 * Names that start with it come first, then names that contain it.
 * @param {Object[]} skills - From skills_for
 * @param {string} text - The whole message
 * @returns {Object[]}
 */
export const match_skills = ( skills, text ) => {
    const [ , typed ] = text.match( /^\/(\S*)$/ ) || []
    if( typed === undefined ) return NONE
    const needle = typed.toLowerCase()
    const at = skill => skill.name.toLowerCase().indexOf( needle )
    return [ ...skills.filter( skill => at( skill ) === 0 ), ...skills.filter( skill => at( skill ) > 0 ) ]
}
