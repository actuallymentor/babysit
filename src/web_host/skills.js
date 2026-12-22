import { closeSync, constants, existsSync, fstatSync, lstatSync, openSync, readdirSync, readSync, realpathSync } from 'fs'
import { homedir } from 'os'
import { basename, join } from 'path'
import { parse } from 'yaml'

import { is_under_roots } from './authorize.js'

/**
 * Which skills a thread's agent can run, for the web composer's `/` menu.
 *
 * Only names and one-line descriptions leave the host. Repos (and ~/.agents) are writable
 * from inside containers, so a SKILL.md is untrusted: regular files really named SKILL.md,
 * only the head is read, and it must live inside its repo (or ~/.agents): a link out of
 * there is dead inside a container anyway.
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
// The web ignores a fleet.json over 2 MiB: no repo may crowd out the thread list
const MAX_REPO_BYTES = 256 * 1024

/** First bytes of a regular file at a resolved path, or null. Never blocks on a FIFO. */
const read_head = path => {
    let fd = null
    try {
        fd = openSync( path, constants.O_RDONLY | constants.O_NOFOLLOW | constants.O_NONBLOCK )
        const opened = fstatSync( fd )
        if( !opened.isFile() ) return null

        // A folder swapped for a link since the path was resolved: what we opened is elsewhere
        const there = lstatSync( path )
        if( realpathSync( path ) !== path || there.ino !== opened.ino || there.dev !== opened.dev ) return null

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
        const pairs = [ ...yaml.matchAll( /^([\w-]+):[ \t]*(.+)$/gm ) ].map( ( [ , key, value ] ) => [ key, [ `true`, `false` ].includes( value.trim() ) ? value.trim() === `true` : value.trim() ] )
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
 * @param {string} inside - Folder every SKILL.md must really be in
 * @returns {Object[]} `{ name, description, agents }`; two rows when agents call it differently
 */
export const read_skills = ( folder, agents, inside ) => {

    let entries = []
    let root
    try {
        root = realpathSync( inside )
        if( !is_under_roots( realpathSync( folder ), [ root ] ) ) return []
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
        if( !is_under_roots( path, [ root ] ) ) return []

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
 * @returns {{ user: Object[], shared: boolean }} `shared`: colleagues' sessions get them too
 */
export const user_skills = ( home = homedir() ) => {
    const agents = join( home, `.agents` )
    if( existsSync( join( agents, `skills` ) ) ) return { user: read_skills( join( agents, `skills` ), ALL, agents ), shared: true }
    const own = join( home, `.claude`, `skills` )
    return { user: read_skills( own, [ `claude` ], own ), shared: false }
}

/**
 * A cached reader for the publisher: `{ user: [...], shared, repos: { [repo_key]: [...] } }`.
 * Repos without skills are left out, and so is what no longer fits the size budget.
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

        const value = { ...user_skills( home ), repos: {} }
        let room = MAX_REPO_BYTES
        for( const repo of repos ) {
            const skills = REPO_FOLDERS.flatMap( ( [ folder, agents ] ) => read_skills( join( repo.path, folder ), agents, repo.real ) )
            const size = Buffer.byteLength( JSON.stringify( skills ) )
            if( !skills.length || size > room ) continue
            value.repos[ repo.key ] = skills
            room -= size
        }

        cached = { keys, at: now(), value }
        return value

    }

}
