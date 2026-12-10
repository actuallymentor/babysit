/**
 * Launch options shared by New thread and the restart sheet: one plain object,
 * the rules between its fields, and the host request it becomes.
 *
 *   { mode, yolo, clone, loop, docker, adb, ios, mac, windows,
 *     ignore_host_agents_md, host, ports, env_exclude, dns, account }
 *
 * `ports` / `env_exclude` / `dns` are null when unknown (a restart of a monitor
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
    loop: `Repeat on idle: LOOP.md or "Keep going"`,
    docker: `Host Docker socket: sibling containers`,
    devices: `Every device kind; tap a kind to narrow`,
    adb: `Android devices over network adb`,
    ios: `iOS 16 devices via WebDriverAgent`,
    mac: `Remote Macs added with babysit mac add`,
    windows: `Remote Windows PCs added with babysit windows add`,
    ignore_host_agents_md: `Leave out host instructions, skills and ~/.babysitrc; keep credentials`,
    host: `Experimental: run on the machine, no container (Claude, Codex)`,
}

// Host runtime: Linux, Claude and Codex only; no docker, devices or ports
export const HOST_AGENTS = [ `claude`, `codex` ]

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
    ignore_host_agents_md: false, host: false,
    ports: [], env_exclude: null, dns: DNS[ 0 ][ 0 ], account: null,
} )

/**
 * A running session's options, for the restart sheet.
 * @param {Object} session - Normalized session (`modifiers`, `launch`)
 * @returns {Object}
 */
export const options_of_session = session => {
    const has = modifier => session.modifiers.includes( modifier )
    const { launch } = session
    return {
        mode: has( `sandbox` ) ? `sandbox` : has( `mudbox` ) ? `mudbox` : `regular`,
        yolo: has( `yolo` ), clone: has( `clone` ), loop: has( `loop` ), docker: has( `docker` ),
        ...Object.fromEntries( KIND_KEYS.map( key => [ key, has( key ) ] ) ),
        ignore_host_agents_md: has( `ignore-host-agents-md` ), host: has( `host` ),
        ports: launch ? launch.ports.map( compact_port ) : null,
        env_exclude: launch ? launch.env_exclude : null,
        dns: launch ? launch.dns || DNS[ 0 ][ 0 ] : null,
        account: null,
    }
}

// ── Devices: one chip for all kinds, kind chips while it is not all ──

export const all_devices = options => KIND_KEYS.every( key => options[ key ] )
export const device_count = options => KIND_KEYS.filter( key => options[ key ] ).length

/** Devices chip: all on → all off; anything else → all on. */
export const toggle_devices = options => {
    const on = !all_devices( options )
    return { ...options, ...Object.fromEntries( KIND_KEYS.map( key => [ key, on ] ) ) }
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

/** Flip one group; keys outside every group (shell-only) stay as they were. */
export const toggle_group = ( group, env_exclude, groups ) => {
    const current = Array.isArray( env_exclude ) ? env_exclude : groups.filter( item => !item.default ).flatMap( item => item.keys )
    const on = group_on( group, env_exclude )
    return on ? [ ...new Set( [ ...current, ...group.keys ] ) ] : current.filter( key => !group.keys.includes( key ) )
}

// ── Rules, summary, request ─────────────────────────────────────────

/**
 * What can't be picked right now, and why.
 * @param {Object} options
 * @param {Object} context - `{ agent, restart }`
 * @returns {Object} key → reason
 */
export const disabled_reasons = ( options, { agent, restart = false } ) => {
    const reasons = {}
    if( restart ) Object.assign( reasons, { clone: `Fixed for this conversation`, host: `Fixed for this conversation` } )
    else if( options.mode !== `regular` ) reasons.clone = `Regular mode only`
    if( !restart && !HOST_AGENTS.includes( agent ) ) reasons.host = `Claude and Codex only`
    if( options.host ) {
        for( const key of [ `docker`, `devices`, ...KIND_KEYS, `ports` ] ) reasons[ key ] = `Not with Host runtime`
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
    ].filter( Boolean ).join( ` · ` )
}

/** Advanced, collapsed: only what differs from the defaults. */
export const advanced_summary = ( options, { account_label = null } = {} ) => [
    options.ignore_host_agents_md && `No host AGENTS.md`,
    options.host && `Host runtime`,
    options.ports?.length && !options.host && `ports ${ options.ports.join( `, ` ) }`,
    Array.isArray( options.env_exclude ) && options.env_exclude.length && `${ options.env_exclude.length } env excluded`,
    account_label,
    options.dns && options.dns !== DNS[ 0 ][ 0 ] && DNS.find( ( [ value ] ) => value === options.dns )?.[ 1 ],
].filter( Boolean ).join( ` · ` ) || `Account auto · default DNS`

/**
 * The host request fields. Every switch is explicit so the host never guesses;
 * unknowns (null) and host-runtime conflicts are left out.
 * @param {Object} options
 * @param {Object} [context] - `{ restart }`
 * @returns {Object}
 */
export const request_fields = ( options, { restart = false } = {} ) => {
    const host_runtime = options.host
    const fields = {
        mode: options.mode,
        yolo: options.yolo,
        loop: options.loop,
        docker: !host_runtime && options.docker,
        ...Object.fromEntries( KIND_KEYS.map( key => [ key, !host_runtime && options[ key ] ] ) ),
        ignore_host_agents_md: options.ignore_host_agents_md,
        ...options.ports && { ports: host_runtime ? [] : options.ports },
        ...Array.isArray( options.env_exclude ) && { env_exclude: options.env_exclude },
        ...options.dns && { dns: options.dns },
        ...options.account && { account: options.account },
    }
    // Clone and runtime are fixed on restart
    if( !restart ) Object.assign( fields, { clone: options.mode === `regular` && options.clone, host: host_runtime } )
    // A fresh launch's default DNS needs no key (older dispatchers refused it)
    if( !restart && fields.dns === DNS[ 0 ][ 0 ] ) delete fields.dns
    // Empty ports on a launch say nothing
    if( !restart && !fields.ports?.length ) delete fields.ports
    return fields
}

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
