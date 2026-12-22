import { closeSync, constants, existsSync, fstatSync, openSync, readdirSync, readSync, realpathSync } from 'fs'
import { homedir } from 'os'
import { basename, join } from 'path'
import { parse } from 'yaml'

import { is_under_roots } from './authorize.js'

/**
 * Which skills a thread's agent can run, for the web composer's `/` menu.
 *
 * Only names and one-line descriptions leave the host. Repos (and ~/.agents) are writable
 * from inside containers, so a SKILL.md is untrusted: regular files really named SKILL.md,
 * only the head is read, and a repo's skill must live inside that repo.
 */

const ALL = [ `claude`, `codex`, `opencode`, `antigravity` ]

// Folder in a repo → the agents that load it
const REPO_FOLDERS = [
    [ `.claude/skills`, [ `claude`, `opencode` ] ],
    [ `.agents/skills`, [ `codex`, `opencode`, `antigravity` ] ],
    [ `.opencode/skills`, [ `opencode` ] ],
]

// Claude and OpenCode always answer to the folder name, the others to the frontmatter `name`
const BY_FOLDER = [ `claude`, `opencode` ]

const SKILL_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,63}$/
const MAX_HEAD_BYTES = 16 * 1024
const MAX_SKILLS = 100
const MAX_DESCRIPTION = 160
const CACHE_MS = 30_000

/** First bytes of a regular file, or null. Never blocks on a FIFO. */
const read_head = path => {
    let fd = null
    try {
        fd = openSync( path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK )
        if( !fstatSync( fd ).isFile() ) return null
        const buffer = Buffer.alloc( MAX_HEAD_BYTES )
        return buffer.subarray( 0, readSync( fd, buffer, 0, buffer.length, 0 ) ).toString( `utf8` )
    } catch {
        return null
    } finally {
        if( fd !== null ) closeSync( fd )
    }
}

/** The frontmatter as an object, or null when there is none (or it is broken). */
const frontmatter = text => {
    const [ , yaml ] = text?.match( /^\uFEFF?---\r?\n([\s\S]*?)\r?\n---/ ) || []
    if( !yaml ) return null
    try {
        // maxAliasCount 0: no alias bombs from a repo. `error`: `silent` would swallow broken YAML
        const fields = parse( yaml, { maxAliasCount: 0, logLevel: `error` } )
        return fields && typeof fields === `object` ? fields : null
    } catch {
        // "description: Use when: …" is not YAML, yet agents accept it: read plain `key: value` lines
        const pairs = [ ...yaml.matchAll( /^([\w-]+):[ \t]*(.+)$/gm ) ].map( ( [ , key, value ] ) => [ key, { true: true, false: false }[ value.trim() ] ?? value.trim() ] )
        return pairs.length ? Object.fromEntries( pairs ) : null
    }
}

// One line of plain text: control and bidi characters out, whitespace collapsed
const one_line = value => {
    const text = typeof value === `string` ? value.replace( /[\p{Cc}\p{Cf}\s]+/gu, ` ` ).trim() : ``
    return text.length > MAX_DESCRIPTION ? `${ text.slice( 0, MAX_DESCRIPTION - 1 ).trimEnd() }…` : text
}

/**
 * Skills in one folder of skill folders.
 * @param {string} folder - e.g. ~/.agents/skills
 * @param {string[]} agents - Agents that load this folder
 * @param {string} [inside] - Realpath every SKILL.md must be under (repos)
 * @returns {Object[]} `{ name, description, agents }`; two rows when agents call it differently
 */
export const read_skills = ( folder, agents, inside = null ) => {

    let entries = []
    try {
        entries = readdirSync( folder ).filter( name => SKILL_NAME.test( name ) ).sort().slice( 0, MAX_SKILLS )
    } catch {
        return []
    }

    return entries.flatMap( directory => {

        // Skill folders are often symlinks: follow them, then judge where they lead
        let path
        try {
            path = realpathSync( join( folder, directory, `SKILL.md` ) )
        } catch {
            return []
        }
        if( basename( path ) !== `SKILL.md` ) return []
        if( inside && !is_under_roots( path, [ inside ] ) ) return []

        const fields = frontmatter( read_head( path ) )
        if( !fields ) return []

        // Skills their author keeps out of the typed menu
        const callers = agents.filter( agent => {
            if( agent === `claude` ) return fields[ `user-invocable` ] !== false
            if( agent === `antigravity` ) return fields[ `disable-slash-command` ] !== true
            return true
        } )

        const own_name = typeof fields.name === `string` && SKILL_NAME.test( fields.name ) ? fields.name : directory
        const description = one_line( fields.description )
        const row = ( name, who ) => who.length ? [ { name, description, agents: who } ] : []

        if( own_name === directory ) return row( directory, callers )
        return [
            ...row( directory, callers.filter( agent => BY_FOLDER.includes( agent ) ) ),
            ...row( own_name, callers.filter( agent => !BY_FOLDER.includes( agent ) ) ),
        ]

    } )

}

/**
 * Skills from the user's home, as sessions mount them: ~/.agents/skills reaches every
 * agent; without it, ~/.claude/skills reaches Claude (src/agents/setup.js).
 * @param {string} [home]
 * @returns {Object[]}
 */
export const user_skills = ( home = homedir() ) => {
    const shared = join( home, `.agents`, `skills` )
    return existsSync( shared ) ? read_skills( shared, ALL ) : read_skills( join( home, `.claude`, `skills` ), [ `claude` ] )
}

/**
 * A cached reader for the publisher: `{ user: [...], repos: { [repo_key]: [...] } }`.
 * Repos without skills are left out.
 * @param {Object} [options]
 * @param {string} [options.home]
 * @param {Function} [options.now]
 * @returns {(repos: Object[]) => Object}
 */
export const create_skill_reader = ( { home = homedir(), now = Date.now } = {} ) => {

    let cached = null

    return repos => {

        const keys = repos.map( repo => repo.key ).join()
        if( cached?.keys === keys && now() - cached.at < CACHE_MS ) return cached.value

        const found = repos.map( repo => [
            repo.key,
            REPO_FOLDERS.flatMap( ( [ folder, agents ] ) => read_skills( join( repo.path, folder ), agents, repo.real ) ),
        ] )
        const value = { user: user_skills( home ), repos: Object.fromEntries( found.filter( ( [ , skills ] ) => skills.length ) ) }

        cached = { keys, at: now(), value }
        return value

    }

}
