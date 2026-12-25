import { execFile } from 'child_process'
import { promisify } from 'util'

const run = promisify( execFile )

/**
 * A repo's open pull requests, read with the host's own GitHub login
 * (GH_TOKEN, GITHUB_TOKEN or `gh auth token`; public repos work without one).
 * Any doubt is an error: a launch waiting for "no open pull requests" must
 * never start because an answer was partial.
 */

const COMMAND_TIMEOUT_MS = 5_000
const FETCH_TIMEOUT_MS = 10_000
const PER_PAGE = 100
const MAX_PAGES = 10
const MAX_TITLE = 120
const CHECKS_AT_ONCE = 5

// git@github.com:o/r.git, ssh://git@github.com/o/r, https://user@github.com/o/r, and `github.com-work` ssh aliases
const GITHUB_REMOTE = /^(?:https?:\/\/(?:[^@/]+@)?github\.com(?::\d+)?\/|(?:(?:ssh|git):\/\/)?(?:[^@/]+@)?github\.com(?:-[\w-]+)?(?::\d+\/|[:/]))([\w.-]+)\/([\w.-]+?)(?:\.git)?\/?$/i

/**
 * @param {string} url - Git remote url
 * @returns {string|null} `owner/repo` on github.com
 */
export const slug_of_remote = url => {
    const [ , owner, repo ] = String( url || `` ).trim().match( GITHUB_REMOTE ) || []
    // `.` and `..` would walk out of GitHub's repo path
    return owner && ![ owner, repo ].some( part => /^\.+$/.test( part ) ) ? `${ owner }/${ repo }` : null
}

/**
 * The GitHub repo behind a folder's `origin`.
 * @param {string} path - Repo folder
 * @returns {Promise<string>} `owner/repo`
 */
export const github_slug = async path => {
    const { stdout } = await run( `git`, [ `-C`, path, `remote`, `get-url`, `origin` ], { timeout: COMMAND_TIMEOUT_MS } ).catch( () => ( { stdout: `` } ) )
    const slug = slug_of_remote( stdout )
    if( !slug ) throw new Error( `This repo has no GitHub remote` )
    return slug
}

/** The host's GitHub token, or null. */
export const github_token = async ( env = process.env ) => {
    if( env.GH_TOKEN || env.GITHUB_TOKEN ) return env.GH_TOKEN || env.GITHUB_TOKEN
    const { stdout } = await run( `gh`, [ `auth`, `token` ], { timeout: COMMAND_TIMEOUT_MS } ).catch( () => ( { stdout: `` } ) )
    return stdout.trim() || null
}

const explain = ( status, slug, token ) => {
    if( status === 401 ) return `GitHub refused the host's login`
    if( status === 403 || status === 429 ) return `GitHub refused for now (rate limit or missing access)`
    if( status === 404 ) return token ? `The host's GitHub login cannot see ${ slug }` : `${ slug } needs a GitHub login on the host (gh auth login)`
    return `GitHub answered ${ status }`
}

const ask = async ( path, slug, { fetch, secret } ) => {
    const response = await fetch( `https://api.github.com/repos/${ slug }/${ path }`, {
        headers: { Accept: `application/vnd.github+json`, 'User-Agent': `babysit`, ...secret && { Authorization: `Bearer ${ secret }` } },
        signal: AbortSignal.timeout( FETCH_TIMEOUT_MS ),
    } ).catch( () => {
        throw new Error( `GitHub is unreachable` )
    } )
    if( !response.ok ) throw Object.assign( new Error( explain( response.status, slug, secret ) ), { status: response.status } )
    return response.json().catch( () => null )
}

/**
 * Which of these pull requests GitHub says are closed (or merged). The list of
 * open ones cannot tell: one can slip between two pages, or never have existed.
 * @param {string} slug - `owner/repo`
 * @param {number[]} numbers - Pull requests
 * @param {Object} [seams] - `{ fetch, token }`
 * @returns {Promise<{ closed: Set<number>, doubts: Map<number, string> }>} `doubts`: why one could not be told
 */
export const closed_pulls = async ( slug, numbers, { fetch = globalThis.fetch, token = github_token } = {} ) => {
    const closed = new Set()
    const doubts = new Map()
    const secret = numbers.length ? await token() : null
    const check = number => ask( `pulls/${ number }`, slug, { fetch, secret } ).then(
        pull => pull?.state === `closed` && closed.add( number ),
        error => doubts.set( number, error.status === 404 ? `#${ number } is not a pull request the host can see` : error.message )
    )
    // A few at a time: GitHub limits bursts
    for( let start = 0; start < numbers.length; start += CHECKS_AT_ONCE ) await Promise.all( numbers.slice( start, start + CHECKS_AT_ONCE ).map( check ) )
    return { closed, doubts }
}

/**
 * Every open pull request, newest first. All pages or an error.
 * @param {string} slug - `owner/repo`
 * @param {Object} [seams] - `{ fetch, token }`
 * @returns {Promise<Object[]>} `{ number, title, author, draft }`
 */
export const open_pulls = async ( slug, { fetch = globalThis.fetch, token = github_token } = {} ) => {

    const secret = await token()
    const pulls = []

    for( let page = 1; page <= MAX_PAGES; page++ ) {
        const rows = await ask( `pulls?state=open&per_page=${ PER_PAGE }&page=${ page }`, slug, { fetch, secret } )
        if( !Array.isArray( rows ) ) throw new Error( `GitHub gave no pull request list` )
        pulls.push( ...rows.map( ( { number, title, user, draft } ) => ( { number, title: String( title || `` ).slice( 0, MAX_TITLE ), author: user?.login || null, draft: draft === true } ) ) )
        if( rows.length < PER_PAGE ) return pulls
    }

    throw new Error( `${ slug } has more than ${ MAX_PAGES * PER_PAGE } open pull requests` )

}
