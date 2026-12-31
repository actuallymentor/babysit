/**
 * Launch options shared by New thread and the restart sheet: one plain object,
 * the rules between its fields, and the host request it becomes.
 *
 *   { mode, yolo, clone, loop, docker, adb, ios, mac, windows,
 *     ignore_host_agents_md, read_transcripts, host, ports, env_exclude, mounts, dns, account }
 *
 * `mounts` holds named host mount names (babysit mounts, defined on the host only).
 * `ports` / `env_exclude` / `mounts` / `dns` are null when unknown (a restart of a monitor
 * before 2.38.0): the request then leaves them out and the host keeps its own.
 */

export const DEVICE_KINDS = [ [ `adb`, `Android` ], [ `ios`, `iOS` ], [ `mac`, `Mac` ], [ `windows`, `Windows` ] ]
export const KIND_KEYS = DEVICE_KINDS.map( ( [ key ] ) => key )

export const MODES = [ [ `regular`, `Regular` ], [ `sandbox`, `Sandbox` ], [ `mudbox`, `Mudbox` ] ]

// Container resolvers (src/docker/dns.js); the first is the default
export const DNS = [
    [ `cf-malware`, `CF Malware Blocked`, `1.1.1.2, 1.0.0.2` ],
    [ `cf-general`, `CF General`, `1.1.1.1, 1.0.0.1` ],
    [ `host`, `Host default`, `Host network's DNS` ],
    [ `google`, `Google DNS`, `8.8.8.8, 8.8.4.4` ],
]

// One line per chip, shown under the row for the chip last touched
export const HINTS = {
    yolo: `Skip permission prompts`,
    clone: `Work in a fresh durable copy; the original is read-only`,
    loop: `Repeat on idle: LOOP.md or the loop prompt`,
    docker: `Host Docker socket: sibling containers`,
    devices: `Pick device kinds: Android, iOS, Mac, Windows`,
    adb: `Android devices over network adb`,
    ios: `iOS 16 devices via WebDriverAgent`,
    mac: `Remote Macs added with babysit mac add`,
    windows: `Remote Windows PCs added with babysit windows add`,
    ignore_host_agents_md: `Leave out host instructions, skills and ~/.babysitrc; keep credentials`,
    read_transcripts: `Past threads, local and archive, read-only`,
    host: `Experimental: run on the machine, no container (Claude, Codex)`,
}

// Host runtime: Linux, Claude and Codex only; no docker, devices or ports
export const HOST_AGENTS = [ `claude`, `codex` ]

// Launch & fork: reasoning levels each agent's own flag takes (OpenCode has none),
// suggested model ids (any valid CLI id can still be typed), and the model id check.
// Same as protocol EFFORTS / LAUNCH_SETTING (launch_options.test.js)
export const EFFORTS = {
    claude: [ `low`, `medium`, `high`, `xhigh`, `max` ],
    codex: [ `minimal`, `low`, `medium`, `high`, `xhigh` ],
    antigravity: [ `low`, `medium`, `high`, `xhigh`, `max` ],
}
export const MODELS = {
    claude: [ `opus`, `sonnet`, `haiku`, `fable`, `opus[1m]`, `sonnet[1m]` ],
    // Fallback only: hosts publish Codex's own catalog (fleet.models.codex)
    codex: [ `gpt-6.3-astra`, `gpt-6.2-sol`, `gpt-6.2-astra`, `gpt-6.1-terra` ],
    antigravity: [ `gemini-4-neon`, `gemini-4-carbon`, `gemini-4-hydrogen`, `claude-opus-5-5`, `claude-sonnet-5-5` ],
    opencode: [ `openai/gpt-5.6-sol`, `openrouter/openai/gpt-5.6-sol`, `opencode/glm-5.3-flash-free` ],
}

/**
 * What "default" runs for one agent, as the host publishes it (fleet.defaults).
 * @param {Object} fleet - Normalized fleet
 * @param {string} agent - Agent key
 * @param {boolean} [isolated] - The launch ignores host preferences (its own default model)
 * @returns {{ model: string|null, effort: string|null }}
 */
export const default_of = ( fleet, agent, isolated = false ) => {
    const entry = fleet?.defaults?.[ agent ] || {}
    return { model: ( isolated ? entry.isolated_model : entry.model ) || null, effort: entry.effort || null }
}

/**
 * Effort segments that name the default: its level reads `medium (default)` and stands
 * for "no pick" (``), never a bare "Default" beside a second `medium`.
 * @param {string} agent - Agent key
 * @param {string} effort - Current pick (`` = default)
 * @param {Object} [options]
 * @param {string} [options.fallback] - The level "default" runs (fleet.defaults); unknown → a bare Default
 * @param {string} [options.inherit] - Label for `` when it means something else (a fork's "Parent's launch")
 * @returns {{ options: Array[], value: string }} Segmented options and the checked value
 */
export const effort_segments = ( agent, effort, { fallback = null, inherit = null } = {} ) => {
    const levels = EFFORTS[ agent ] || []
    if( inherit || !levels.includes( fallback ) ) return { options: [ [ ``, inherit || `Default` ], ...levels.map( level => [ level, level ] ) ], value: effort }
    return {
        options: levels.map( level => level === fallback ? [ ``, `${ level } (default)` ] : [ level, level ] ),
        value: effort === fallback ? `` : effort,
    }
}

export const MODEL_ID = /^[A-Za-z0-9][\w./:@[\]-]{0,63}$/

// ── Ports ───────────────────────────────────────────────────────────

const PORT = /^(\d{1,5})(?::(\d{1,5}))?$/

/** `3000:3000` reads as `3000`. */
export const compact_port = port => {
    const [ host, container ] = port.split( `:` )
    return host === container ? host : port
}

/** Fresh New thread defaults. */
export const launch_defaults = () => ( {
    mode: `regular`, yolo: true, clone: true, loop: false, docker: false,
    adb: false, ios: false, mac: false, windows: false,
    ignore_host_agents_md: false, read_transcripts: false, host: false,
    ports: [], env_exclude: null, mounts: [], dns: DNS[ 0 ][ 0 ], account: null,
} )

/**
 * A running session's options, for the restart sheet. A default-off env group
 * added since launch counts as off, as the host would resolve it.
 * @param {Object} session - Normalized session (`modifiers`, `launch`)
 * @param {Object[]} [groups] - ~/.babysitrc groups from the fleet
 * @returns {Object}
 */
export const options_of_session = ( session, groups = [] ) => {
    const has = modifier => session.modifiers.includes( modifier )
    const { launch } = session
    const known = launch?.env_known
    // Per key, as resolve_env_exclude does: a key new to a default-off group stays out
    const added_off = Array.isArray( known ) ? groups.filter( group => !group.default ).flatMap( group => group.keys ).filter( key => !known.includes( key ) ) : []
    return {
        mode: has( `sandbox` ) ? `sandbox` : has( `mudbox` ) ? `mudbox` : `regular`,
        yolo: has( `yolo` ), clone: has( `clone` ) || Boolean( launch?.clone ), loop: has( `loop` ), docker: has( `docker` ),
        ...Object.fromEntries( KIND_KEYS.map( key => [ key, has( key ) ] ) ),
        ignore_host_agents_md: has( `ignore-host-agents-md` ), read_transcripts: has( `read-transcripts` ), host: has( `host` ),
        // What it launched with: turning transcripts off must say so, but older hosts refuse the key
        launched: { read_transcripts: has( `read-transcripts` ) },
        ports: launch?.ports?.map( compact_port ) ?? null,
        // Without the launch's known keys, a new default-off key can't be told apart: unknown, locked
        env_exclude: launch?.env_exclude && Array.isArray( known ) ? [ ...new Set( [ ...launch.env_exclude, ...added_off ] ) ] : null,
        // Only a touched env chip sends a list; untouched, the host resolves its own
        env_dirty: false,
        // Same for mounts: untouched, the host keeps what the session binds
        mounts: launch?.mounts ?? null,
        mounts_dirty: false,
        dns: launch ? launch.dns || DNS[ 0 ][ 0 ] : null,
        account: null,
    }
}

// ── Devices: one chip for all kinds, kind chips while it is not all ──

// `kinds`: the kinds on offer (a colleague's granted ones; everyone else all four)
export const all_devices = ( options, kinds = KIND_KEYS ) => kinds.every( key => options[ key ] )
export const device_count = ( options, kinds = KIND_KEYS ) => kinds.filter( key => options[ key ] ).length

/** Devices chip: all on → all off; anything else → all on. */
export const toggle_devices = ( options, kinds = KIND_KEYS ) => {
    const on = !all_devices( options, kinds )
    return { ...options, ...Object.fromEntries( kinds.map( key => [ key, on ] ) ) }
}

/**
 * Validate one typed port: `3000` or `8080:80`, each 1–65535.
 * @returns {string|null} Error message, or null when fine
 */
export const port_error = value => {
    const match = value.trim().match( PORT )
    if( !match ) return `Use 3000 or 8080:80`
    const out_of_range = [ match[ 1 ], match[ 2 ] ].filter( Boolean ).some( part => +part < 1 || +part > 65_535 )
    return out_of_range ? `Ports run 1–65535` : null
}

// ── Env groups ──────────────────────────────────────────────────────

/**
 * Is a ~/.babysitrc group passed into the session? With no explicit list,
 * the group's own default (a restart then keeps the host's).
 */
export const group_on = ( group, env_exclude ) => Array.isArray( env_exclude )
    ? !group.keys.some( key => env_exclude.includes( key ) )
    : group.default

/**
 * Flip one group. The list is rebuilt from every group's chip state, so a
 * group shown off stays excluded whole; keys outside every group (shell-only) stay.
 */
export const toggle_group = ( group, env_exclude, groups ) => {
    const current = Array.isArray( env_exclude ) ? env_exclude : groups.filter( item => !item.default ).flatMap( item => item.keys )
    const grouped = groups.flatMap( item => item.keys )
    const off = groups.filter( item => item === group ? group_on( item, env_exclude ) : !group_on( item, env_exclude ) )
    return [ ...new Set( [ ...current.filter( key => !grouped.includes( key ) ), ...off.flatMap( item => item.keys ) ] ) ]
}

// ── Named host mounts ───────────────────────────────────────────────

/** Mounts on offer: only from a dispatcher that takes the `mounts` key (older ones refuse it). */
export const mounts_of = fleet => fleet?.host_features?.includes( `mounts` ) ? fleet.mounts || [] : []

/** Flip one mount by name; unknown (null) starts from none. */
export const toggle_mount = ( name, mounts ) => {
    const current = Array.isArray( mounts ) ? mounts : []
    return current.includes( name ) ? current.filter( item => item !== name ) : [ ...current, name ]
}

/** One line for a mount chip's hint. */
export const mount_hint = mount => `${ mount.target || `/mnt/${ mount.name }` }${ mount.readonly ? ` · read-only` : `` } · host folder from babysit mounts`

// ── Rules, summary, request ─────────────────────────────────────────

/**
 * What can't be picked right now, and why.
 * @param {Object} options
 * @param {Object} context - `{ agent, restart }`
 * @returns {Object} key → reason
 */
export const disabled_reasons = ( options, { agent, restart = false } ) => {
    const reasons = {}
    // Looping follows the thread queue's repeat item, not the launch switch
    if( restart ) Object.assign( reasons, { clone: `Fixed for this conversation`, host: `Fixed for this conversation`, loop: `Change looping from the thread's queue` } )
    else if( options.mode !== `regular` ) reasons.clone = `Regular mode only`
    // An older monitor published no ports: adding one would replace ones nobody can see
    if( restart && options.ports === null ) reasons.ports = `Unknown for this session (older Babysit): kept as launched`
    // Same for env: a rebuilt list would drop exclusions nobody can see
    if( restart && !Array.isArray( options.env_exclude ) ) reasons.env = `Unknown for this session (older Babysit): kept as launched`
    if( restart && !Array.isArray( options.mounts ) ) reasons.mounts = `Unknown for this session (older Babysit): kept as launched`
    if( !restart && !HOST_AGENTS.includes( agent ) ) reasons.host = `Claude and Codex only`
    if( options.host ) {
        for( const key of [ `docker`, `devices`, ...KIND_KEYS, `read_transcripts`, `ports`, `dns`, `mounts` ] ) reasons[ key ] = `Not with Host runtime`
        reasons.ignore_host_agents_md = `Host runtime runs in your real home`
    }
    return reasons
}

/**
 * One line naming what will launch; the label for each switch on.
 * @param {Object} options
 * @param {Object} [context] - `{ restart }`
 */
export const summary_of = ( options, { restart = false } = {} ) => {
    const count = device_count( options )
    return [
        MODES.find( ( [ value ] ) => value === options.mode )?.[ 1 ],
        options.yolo && `YOLO`,
        !restart && options.mode === `regular` && options.clone && `Clone`,
        options.loop && `Loop`,
        options.docker && !options.host && `Docker`,
        count && !options.host && ( count === 4 ? `Devices` : `Devices ${ count }/4` ),
        ...!options.host && Array.isArray( options.mounts ) ? options.mounts : [],
    ].filter( Boolean ).join( ` · ` )
}

/** Advanced, collapsed: only what differs from the defaults. */
export const advanced_summary = ( options ) => [
    options.ignore_host_agents_md && `No host AGENTS.md`,
    options.read_transcripts && !options.host && `Read transcripts`,
    options.host && `Host runtime`,
    options.ports?.length && !options.host && `ports ${ options.ports.join( `, ` ) }`,
    options.env_dirty && Array.isArray( options.env_exclude ) && `${ options.env_exclude.length } env excluded`,
    options.account,
    options.dns && options.dns !== DNS[ 0 ][ 0 ] && DNS.find( ( [ value ] ) => value === options.dns )?.[ 1 ],
].filter( Boolean ).join( ` · ` ) || `Account auto · default DNS`

/**
 * The host request fields. Every switch is explicit so the host never guesses;
 * unknowns (null) and host-runtime conflicts are left out.
 * @param {Object} options
 * @param {Object} [context] - `{ restart, offered }` (offered: mount names the host offers now)
 * @returns {Object}
 */
export const request_fields = ( options, { restart = false, offered = null } = {} ) => {
    const host_runtime = options.host
    // A mount removed on the host while the sheet was open has no chip left to unpick
    const mounts = Array.isArray( options.mounts ) && Array.isArray( offered ) ? options.mounts.filter( name => offered.includes( name ) ) : options.mounts
    const fields = {
        mode: options.mode,
        yolo: options.yolo,
        docker: !host_runtime && options.docker,
        ...Object.fromEntries( KIND_KEYS.map( key => [ key, !host_runtime && options[ key ] ] ) ),
        ignore_host_agents_md: !host_runtime && options.ignore_host_agents_md,
        // Only when on or turned off: older dispatchers refuse the key
        ...!host_runtime && ( options.read_transcripts || options.launched?.read_transcripts ) && { read_transcripts: Boolean( options.read_transcripts ) },
        ...options.ports && !host_runtime && { ports: options.ports },
        ...Array.isArray( options.env_exclude ) && ( !restart || options.env_dirty ) && { env_exclude: options.env_exclude },
        // A launch sends picks only; a restart only a touched list (empty = turn all off)
        ...!host_runtime && Array.isArray( mounts ) && ( restart ? options.mounts_dirty : mounts.length > 0 ) && { mounts },
        ...options.dns && !host_runtime && { dns: options.dns },
        ...options.account && { account: options.account },
    }
    // Clone and runtime are fixed on restart
    if( !restart ) Object.assign( fields, { clone: options.mode === `regular` && options.clone, loop: options.loop, host: host_runtime } )
    // A fresh launch's default DNS needs no key (older dispatchers refused it)
    if( !restart && fields.dns === DNS[ 0 ][ 0 ] ) delete fields.dns
    // Empty ports on a launch say nothing
    if( !restart && !fields.ports?.length ) delete fields.ports
    return fields
}

/**
 * The options behind a launch request (request_fields backwards), to edit a queued one.
 * What a request leaves out is the default it stood for.
 * @param {Object} fields - Launch fields
 * @returns {Object}
 */
export const options_of_fields = fields => ( {
    ...launch_defaults(), clone: false,
    ...Object.fromEntries( Object.keys( launch_defaults() ).filter( key => fields[ key ] !== undefined ).map( key => [ key, fields[ key ] ] ) ),
    env_dirty: Array.isArray( fields.env_exclude ),
} )

/** Only the four switches dispatchers before 2.38.0 accept. */
export const legacy_fields = options => ( {
    mode: options.mode,
    yolo: options.yolo,
    clone: options.mode === `regular` && options.clone,
    loop: options.loop,
    docker: options.docker,
    ...options.dns && options.dns !== DNS[ 0 ][ 0 ] && { dns: options.dns },
    ...options.account && { account: options.account },
} )
