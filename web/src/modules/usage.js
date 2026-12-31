import { disk_size } from './format.js'

const MIB = 1024 ** 2
const GIB = 1024 ** 3
const MINUTE = 60_000
const HOUR = 60 * MINUTE
const DAY = 24 * HOUR

/** Whole MiB, or GiB with one decimal from 1 GiB up. */
export const format_memory = bytes => bytes >= GIB
    ? `${ ( bytes / GIB ).toFixed( 1 ) } GiB`
    : `${ Math.round( bytes / MIB ) } MiB`

/** One decimal under 10%, whole numbers above. */
export const format_percent = percent => `${ percent < 10 ? percent.toFixed( 1 ) : Math.round( percent ) }%`

/** Calm below half, warning below 70%, critical above; mirrors `babysit list`. */
export const load_level = ratio => ratio < 0.5 ? `calm` : ratio < 0.7 ? `warning` : `critical`

/** Compact CPU · MEM line for one container sample. */
export const container_label = container => container
    ? [ container.cpu_percent !== null && `${ format_percent( container.cpu_percent ) } CPU`, format_memory( container.memory_bytes ) ].filter( Boolean ).join( ` · ` )
    : `Container usage pending`

/** Top 3 live threads with container stats, heaviest memory/CPU first. */
export const heaviest_threads = rows => rows
    .filter( row => row.session?.container )
    .sort( ( first, second ) =>
        ( second.session.container.memory_bytes || 0 ) - ( first.session.container.memory_bytes || 0 )
        || ( second.session.container.cpu_percent || 0 ) - ( first.session.container.cpu_percent || 0 ) )
    .slice( 0, 3 )

/** Time until a reset as the two largest units: `2d 4h`, `3h 12m`, `45m`. */
export const reset_label = ( resets_at, now=Date.now() ) => {
    const ms = Date.parse( resets_at ) - now
    if( !Number.isFinite( ms ) ) return null
    if( ms < MINUTE ) return `Resets now`

    const days = Math.floor( ms / DAY )
    const hours = Math.floor( ms % DAY / HOUR )
    const minutes = Math.floor( ms % HOUR / MINUTE )
    const parts = days ? [ `${ days }d`, hours && `${ hours }h` ] : hours ? [ `${ hours }h`, minutes && `${ minutes }m` ] : [ `${ minutes }m` ]
    return `Resets in ${ parts.filter( Boolean ).join( ` ` ) }`
}

/** Time until a reset in few characters: `3d 2h`, `9h`, `45m`; null once it passed. */
export const time_left = ( resets_at, now=Date.now() ) => {
    const ms = Date.parse( resets_at ) - now
    if( !( ms >= MINUTE ) ) return null
    if( ms < HOUR ) return `${ Math.floor( ms / MINUTE ) }m`
    if( ms < DAY ) return `${ Math.floor( ms / HOUR ) }h`
    const hours = Math.floor( ms % DAY / HOUR )
    return [ `${ Math.floor( ms / DAY ) }d`, hours && `${ hours }h` ].filter( Boolean ).join( ` ` )
}

/** Percent used, derived from remaining or numeric amounts (OpenRouter budgets) when not reported. */
export const used_percent = limit => {
    if( limit.used_percent !== null ) return limit.used_percent
    if( limit.remaining_percent !== null ) return 100 - limit.remaining_percent
    const used = Number( limit.used )
    const cap = Number( limit.limit )
    return limit.used !== null && limit.limit !== null && Number.isFinite( used ) && cap > 0 ? used / cap * 100 : null
}

/** Secondary amount text such as `12 / 50 credits`. */
export const amount_label = limit => {
    const unit = limit.unit ? ` ${ limit.unit }` : ``
    if( limit.unlimited ) return `No ${ limit.unit === `USD` ? `spending cap` : `limit` }`
    if( limit.used !== null ) return `${ limit.used }${ limit.limit !== null ? ` / ${ limit.limit }` : `` }${ unit }`
    if( limit.remaining !== null ) return `${ limit.remaining }${ unit } left`
    return null
}

/**
 * Humane limit names: `five_hour` → `5-hour`, `codex / 10080 min` → `7-day`.
 * The agent prefix is dropped since the group already names it.
 * @param {string} name - Provider limit name
 * @param {string} agent - Agent the limit belongs to
 * @returns {string}
 */
export const limit_name = ( name, agent ) => {

    const text = String( name )
        .replace( new RegExp( `^${ agent } / ` ), `` )
        .replace( /^API key \/ /, `` )
        .replace( /(\d+) min\b/, ( _, minutes ) => {
            const hours = minutes / 60
            return hours >= 24 && hours % 24 === 0 ? `${ hours / 24 }-day` : hours >= 1 ? `${ hours }-hour` : `${ minutes }-minute`
        } )
        .replace( /^five_hour|^session$/, `5-hour` )
        .replace( /^seven_day_?|^weekly_all$|^weekly_scoped(?: \/ )?/, `7-day ` )
        .replace( /_/g, ` ` )
        .trim()

    return text.charAt( 0 ).toUpperCase() + text.slice( 1 )

}

const STATUS_TEXT = {
    error: `Could not read limits`,
    unavailable: `Limits not exposed`,
}

export const AGENT_NAMES = { claude: `Claude`, codex: `Codex`, opencode: `OpenCode`, antigravity: `Antigravity` }

/**
 * The limit with the least headroom across signed-in agents, for the
 * sidebar's one-line meter.
 * @param {Object} usage - Snapshot usage (`{ agents: [{ agent, account, status, limits }] }`)
 * @returns {{ name: string, percent: number }|null} Agent (· account) and percent used, or null
 */
export const tightest_limit = usage => ( usage?.agents || [] )
    .filter( agent => agent.status !== `unauthenticated` )
    .flatMap( agent => ( agent.limits || [] ).map( limit => ( {
        name: [ AGENT_NAMES[ agent.agent ] || agent.agent, agent.account ].filter( Boolean ).join( ` · ` ),
        percent: used_percent( limit ),
    } ) ) )
    .filter( entry => Number.isFinite( entry.percent ) )
    .sort( ( first, second ) => second.percent - first.percent )[ 0 ] || null

// Which of the two rings a limit is: every provider has its own word for the same window
const RING_WINDOWS = [
    [ `inner`, /\bfive[ _]hour\b|^session\b|\b5h\b|\b300 min\b/i ],
    [ `outer`, /\bseven[ _]day|\bweekly|\b7d\b|\b10080 min\b/i ],
]

// What is left of a limit's name without its window: `weekly_scoped / Fable` → `Fable`
const ring_scope = ( name, agent ) => String( name ).split( ` / ` )
    .map( part => part.replace( /\b(five[ _]hour|seven[ _]day|weekly|session)(_all|_scoped)?/gi, `` ).replace( /\blimit( remaining)?\b|\b(5h|7d|300 min|10080 min)\b/gi, `` ).replace( /_/g, ` ` ).trim() )
    .filter( part => part && ![ agent, `codex` ].includes( part.toLowerCase() ) )
    .map( part => part.charAt( 0 ).toUpperCase() + part.slice( 1 ) )
    .join( `, ` )

const limits_of = agent => ( agent.limits || [] ).map( limit => ( { ...limit, percent: used_percent( limit ) } ) )

// One login behind two agents gives the same answer twice: every number and reset time, to the second
const login_key = agent => {
    const limits = agent.limits || []
    if( !agent.provider || !limits.some( limit => limit.resets_at ) ) return null
    return JSON.stringify( [ agent.provider, limits.map( limit => [ limit.name, limit.resets_at, limit.remaining, limit.used, used_percent( limit ) ] ) ] )
}

/**
 * Account usage as rings: one per account, one more per model with its own limit.
 * @param {Object|null} usage - Snapshot usage
 * @returns {{ rings: Object[], notes: string[] }} Rings `{ id, name, sub, outer, inner, percent, resets_at, general, logins, facts }`: `outer` and `inner`
 *   are percentages or null, `percent` the fuller one, `resets_at` when the outer one resets, `general` whether it is
 *   the account's week for all models, `logins` whose it is (`agent:account`), `facts` everything in words. Notes: accounts without a number
 */
export const usage_rings = usage => {

    const signed_in = ( usage?.agents || [] ).filter( agent => agent.status !== `unauthenticated` )
    const logins = signed_in.reduce( ( found, agent ) => {
        const key = login_key( agent )
        const same = key && found.find( login => login.key === key && !login.agents.some( other => other.agent === agent.agent ) )
        if( same ) same.agents.push( agent )
        else found.push( { key, agents: [ agent ] } )
        return found
    }, [] )

    const notes = []
    const rings = logins.flatMap( ( { agents } ) => {

        const [ agent ] = agents
        const name = [ ...new Set( agents.map( entry => AGENT_NAMES[ entry.agent ] || entry.agent ) ) ].join( `, ` )
        const account = agents.find( entry => entry.account )?.account || ``
        const found = []

        for( const limit of limits_of( agent ).filter( entry => Number.isFinite( entry.percent ) ) ) {
            const ring = RING_WINDOWS.find( ( [ , pattern ] ) => pattern.test( limit.name ) )?.[ 0 ]
            const scope = ring ? ring_scope( limit.name, agent.agent ) : limit_name( limit.name, agent.agent )
            // Two limits with one name (Antigravity's) are two pools: the second starts a ring of its own
            let entry = found.find( other => other.scope === scope && !other[ ring || `outer` ] )
            if( !entry ) found.push( entry = { scope } )
            entry[ ring || `outer` ] = { ...limit, label: ring === `inner` ? `5 hours` : ring ? `Week` : scope }
        }

        // Credits and spending have no share to draw: they are words on the account's first ring
        const amounts = limits_of( agent ).filter( entry => !Number.isFinite( entry.percent ) ).map( limit => limit.name === `credit balance` && limit.remaining !== null
            ? `${ Math.floor( Number( limit.remaining ) ).toLocaleString( `en` ) } ${ limit.unit || `` } left`.replace( /  +/, ` ` )
            : [ limit_name( limit.name, agent.agent ), amount_label( limit ) ].filter( Boolean ).join( `: ` ) )
        if( !found.length ) {
            const reason = amounts.join( ` · ` ) || [ STATUS_TEXT[ agent.status ] || `No limits reported`, agent.message ].filter( Boolean ).join( `: ` )
            notes.push( `${ [ name, account ].filter( Boolean ).join( ` ` ) }: ${ reason }` )
        }

        return found.map( ( { scope, outer, inner }, index ) => {
            const pools = found.filter( other => other.scope === scope )
            const sub = [ account, scope, pools.length > 1 && `pool ${ pools.findIndex( other => other.outer === outer && other.inner === inner ) + 1 }` ].filter( Boolean ).join( `, ` )
            const limits = [ inner, outer ].filter( Boolean )
            return {
                id: `${ agent.agent }-${ agent.provider }-${ agent.account }-${ index }`,
                name, sub,
                outer: outer?.percent ?? null,
                inner: inner?.percent ?? null,
                percent: Math.max( ...limits.map( limit => limit.percent ) ),
                resets_at: outer?.resets_at || null,
                general: !scope && Boolean( outer ),
                logins: agents.map( entry => `${ entry.agent }:${ entry.account || `default` }` ),
                facts: [
                    ...limits.map( limit => [ `${ limit.label } ${ format_percent( limit.percent ) }`, limit.resets_at && reset_label( limit.resets_at )?.replace( /^R/, `r` ) ].filter( Boolean ).join( `, ` ) ),
                    ...index === 0 ? amounts : [],
                ].join( ` · ` ),
            }
        } )

    } )

    return { rings, notes }

}

/** Meter color: brand, amber above 80%, red at the limit. */
export const usage_tone = percent => percent >= 100 ? `var(--critical)` : percent > 80 ? `var(--warning)` : `var(--primary)`

// Whole-host thresholds: swap pressures earlier than CPU/RAM/disk because swapping stalls sessions
const SYSTEM_THRESHOLDS = {
    cpu: { warning: 60, critical: 80 },
    memory: { warning: 60, critical: 80 },
    disk: { warning: 60, critical: 80 },
    swap: { warning: 25, critical: 50 },
}

const LEVEL_RANK = { calm: 0, warning: 1, critical: 2 }

/** Age past which whole-host metrics stop raising warm/hot alerts. */
export const SYSTEM_STALE_MS = 5 * 60_000

/**
 * Whether a `/api/system` snapshot is stale relative to `now`.
 * @param {Object|null} system - Normalized `/api/system` document
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {boolean}
 */
export const is_system_stale = ( system, now = Date.now() ) => {
    const parsed = system?.sampled_at ? Date.parse( system.sampled_at ) : NaN
    return Number.isFinite( parsed ) && now - parsed > SYSTEM_STALE_MS
}

/**
 * Load severity (`calm` | `warning` | `critical`) for one whole-host metric.
 * @param {'cpu'|'memory'|'disk'|'swap'} key - Metric kind
 * @param {number|null} percent - Percent used, 0–100
 * @returns {'calm'|'warning'|'critical'}
 */
export const system_metric_level = ( key, percent ) => {
    if( !Number.isFinite( percent ) ) return `calm`
    const { warning, critical } = SYSTEM_THRESHOLDS[ key ] || SYSTEM_THRESHOLDS.cpu
    return percent >= critical ? `critical` : percent >= warning ? `warning` : `calm`
}

/**
 * Summarize whole-host load for the sidebar's single-line auto-hide pill:
 * calm while every metric sits below its warning threshold (`loaded: false`),
 * otherwise reports the most urgent metric by severity then percentage.
 * Stale snapshots (> 5 min old) suppress `loaded` so a stopped dispatcher
 * never leaves a critical alert lit indefinitely.
 * @param {Object|null} system - Normalized `/api/system` document
 * @param {number} [now=Date.now()] - Epoch ms
 * @returns {{ level: 'calm'|'warning'|'critical', loaded: boolean, stale: boolean, tightest: { key: string, label: string, percent: number, level: string } }|null}
 */
export const server_load_summary = ( system, now = Date.now() ) => {
    if( !system ) return null

    const entries = [
        { key: `cpu`, label: `CPU`, percent: system.cpu?.percent },
        { key: `memory`, label: `RAM`, percent: system.memory?.percent },
        { key: `disk`, label: `Disk`, percent: system.disk?.percent },
        // Swap only competes for the pill once it actually warms up (idle 0% stays out)
        ...system.swap && Number.isFinite( system.swap.percent ) && system.swap.percent >= SYSTEM_THRESHOLDS.swap.warning
            ? [ { key: `swap`, label: `Swp`, percent: system.swap.percent } ]
            : [],
    ]
        .filter( entry => Number.isFinite( entry.percent ) )
        .map( entry => ( { ...entry, level: system_metric_level( entry.key, entry.percent ) } ) )

    if( !entries.length ) return null

    const [ tightest ] = [ ...entries ].sort( ( first, second ) =>
        LEVEL_RANK[ second.level ] - LEVEL_RANK[ first.level ] || second.percent - first.percent )

    const stale = is_system_stale( system, now )
    return {
        level: stale ? `calm` : tightest.level,
        loaded: !stale && tightest.level !== `calm`,
        stale,
        tightest,
    }
}

const cores_label = cores => cores ? `${ cores } ${ cores === 1 ? `core` : `cores` }` : null

/**
 * The server as rings: CPU, memory, swap and disk, or what its containers use when
 * the host does not measure itself (older hosts).
 * @param {Object} status - `{ system, containers, rows }`
 * @returns {Object[]} `{ key, name, percent, level, size, facts }`: `percent` null when unknown, `size` the
 *   one amount under the ring, `facts` the rest in words
 */
export const host_rings = ( { system, containers, rows = [] } ) => {

    const heaviest = heaviest_threads( rows ).map( row => `${ row.title || row.name } (${ container_label( row.session.container ) })` ).join( `, ` )
    const shared = [
        containers && `${ containers.sessions } ${ containers.sessions === 1 ? `container` : `containers` }${ containers.sampled < containers.sessions ? `, ${ containers.sampled } measured` : `` }`,
        heaviest && `Heaviest threads: ${ heaviest }`,
    ]
    const ring = ( key, name, percent, size, facts ) => ( {
        key, name, size,
        percent: Number.isFinite( percent ) ? percent : null,
        level: system_metric_level( key, percent ),
        facts: facts.filter( Boolean ).join( ` · ` ),
    } )

    if( !system ) {
        if( !containers ) return []
        const { cpu_percent, host_cpus, host_memory_bytes, memory_bytes } = containers
        const share = memory_bytes !== null && host_memory_bytes ? memory_bytes / host_memory_bytes * 100 : null
        return [
            ring( `cpu`, `CPU`, cpu_percent, cores_label( host_cpus ), shared ),
            ring( `memory`, `Memory`, share, memory_bytes === null ? null : format_memory( memory_bytes ), [ host_memory_bytes && `of ${ format_memory( host_memory_bytes ) }`, ...shared ] ),
        ]
    }

    const { cpu, memory, swap, disk } = system
    const measured = part => part && Number.isFinite( part.percent )
    return [
        cpu && ring( `cpu`, `CPU`, cpu.percent, cores_label( cpu.cores ), [
            cpu.load_avg && `Load ${ cpu.load_avg.map( value => value.toFixed( 1 ) ).join( `, ` ) }`,
            Number.isFinite( containers?.cpu_percent ) && `containers ${ format_percent( containers.cpu_percent ) }`,
            ...shared,
        ] ),
        measured( memory ) && ring( `memory`, `Memory`, memory.percent, format_memory( memory.used_bytes ), [
            `${ format_memory( memory.used_bytes ) } of ${ format_memory( memory.total_bytes ) }`,
            Number.isFinite( containers?.memory_bytes ) && `containers ${ format_memory( containers.memory_bytes ) }`,
            ...shared,
        ] ),
        measured( swap ) && ring( `swap`, `Swap`, swap.percent, `of ${ format_memory( swap.total_bytes ) }`, [ `${ format_memory( swap.used_bytes ) } of ${ format_memory( swap.total_bytes ) }` ] ),
        measured( disk ) && ring( `disk`, `Disk`, disk.percent, `${ disk_size( disk.free_bytes ) } free`, [
            `${ disk_size( disk.free_bytes ) } free of ${ disk_size( disk.total_bytes ) }`,
            Number.isFinite( disk.clones_bytes ) && `clones ${ disk_size( disk.clones_bytes ) }`,
            Number.isFinite( disk.build_cache_bytes ) && `cache ${ disk_size( disk.build_cache_bytes ) }`,
        ] ),
    ].filter( Boolean )

}
