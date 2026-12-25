import { add_api_key, list_api_keys, remove_api_key } from '../web_bridge/api_keys.js'
import { initialize_web_bridge } from '../web_bridge/init.js'
import { install_dispatcher_service, remove_dispatcher_service } from '../web_host/service.js'
import { serve_dispatcher } from '../web_host/serve.js'
import { edit_roots, listed_roots } from '../web_host/roots_config.js'

/**
 * Manage read-only API keys for the web JSON API.
 * @param {Object} cmd - Parsed web key command
 * @param {Function} print - Output seam
 * @param {Object} keys - add/list/remove seams
 */
const cmd_web_key = ( { key_action, key_name }, print, keys ) => {

    if( key_action === `add` ) {
        const token = keys.add( key_name )
        print( `API key ${ key_name } (shown once, read-only): ${ token }` )
        print( `` )
        print( `curl -H "Authorization: Bearer ${ token }" https://YOUR_ORIGIN/api/status` )
        return
    }

    if( key_action === `remove` ) {
        keys.remove( key_name )
        return print( `Removed API key ${ key_name }.` )
    }

    const listed = keys.list()
    if( !listed.length ) return print( `No API keys. Add one with: babysit web key add NAME` )
    listed.forEach( ( { name, created_at } ) => print( `${ name }  ${ created_at }` ) )

}

/**
 * `babysit web roots [add|remove PATH…]`: list or edit the folders the web may
 * launch in. The dispatcher re-reads them on every request, so no restart.
 * @param {Object} cmd - Parsed command
 * @param {Function} print - Output
 * @param {Object} roots - list/edit seams
 */
const cmd_web_roots = ( cmd, print, roots ) => {

    if( cmd.roots_action ) {
        const { roots: now, changed } = roots.edit( cmd.roots_action, cmd.roots_folders )
        const verb = cmd.roots_action === `add` ? `Added` : `Removed`
        print( changed.length ? `${ verb }: ${ changed.join( `, ` ) }` : `Nothing changed` )
        print( now.length ? `Web roots: ${ now.join( `, ` ) }` : `No web roots: web launches are off` )
        return
    }

    const listed = roots.list()
    if( !listed.length ) return print( `No web roots: web launches are off. Allow one with: babysit web roots add ~/dev` )
    listed.forEach( root => print( root ) )

}

/**
 * Initialize or rotate the local filesystem bridge used by babysit-web.
 * @param {Object} cmd - Parsed web command
 * @param {Object} [options]
 * @param {Function} [options.initialize=initialize_web_bridge] - Initializer seam
 * @param {Function} [options.print=console.log] - Output seam
 * @param {Object} [options.keys] - API key seams (add, list, remove)
 * @param {Object} [options.dispatcher] - Dispatcher service seams (install, remove, serve)
 * @param {Object} [options.roots] - web.roots seams (list, edit)
 */
export const cmd_web = async ( cmd, {
    initialize = initialize_web_bridge,
    print = console.log,
    keys = { add: add_api_key, list: list_api_keys, remove: remove_api_key },
    dispatcher = { install: install_dispatcher_service, remove: remove_dispatcher_service, serve: serve_dispatcher },
    roots = { list: listed_roots, edit: edit_roots },
} = {} ) => {

    if( cmd.web_verb === `key` ) return cmd_web_key( cmd, print, keys )
    if( cmd.web_verb === `serve` ) return dispatcher.serve( { print } )
    if( cmd.web_verb === `roots` ) return cmd_web_roots( cmd, print, roots )
    // Returns its exit code (main.js applies it)
    if( cmd.web_verb === `user` ) return ( await import( './web_user.js' ) ).cmd_web_user( cmd )
    if( cmd.web_verb !== `init` ) throw new Error( `Unknown web command: ${ cmd.web_verb || `(missing)` }` )

    // Only the service goes: the token, the bridge and running sessions stay
    if( cmd.flags?.remove ) return ( await dispatcher.remove() ).forEach( line => print( line ) )

    const { token, paths } = initialize()
    const uid = typeof process.getuid === `function` ? process.getuid() : 1_000
    const gid = typeof process.getgid === `function` ? process.getgid() : 1_000
    const compose_path = path => JSON.stringify( path.replaceAll( `$`, () => `$$` ) )
    const compose_lines = [
        `services:`,
        `  babysit-web:`,
        `    image: actuallymentor/babysit-web:latest`,
        `    restart: unless-stopped`,
        `    init: true`,
        `    user: "${ uid }:${ gid }"`,
        `    environment:`,
        `      PORT: "3000"`,
        `      BABYSIT_WEB_TRUST_PROXY: "1"`,
        `      BABYSIT_WEB_PUBLIC_ORIGIN: "\${BABYSIT_WEB_PUBLIC_ORIGIN:?Set the public HTTPS origin}"`,
        `    expose:`,
        `      - "3000"`,
        `    volumes:`,
        `      - type: bind`,
        `        source: ${ compose_path( paths.access_dir ) }`,
        `        target: /bridge/access`,
        `        read_only: true`,
        `        bind:`,
        `          create_host_path: false`,
        `      - type: bind`,
        `        source: ${ compose_path( paths.state ) }`,
        `        target: /bridge/state`,
        `        read_only: true`,
        `        bind:`,
        `          create_host_path: false`,
        `      - type: bind`,
        `        source: ${ compose_path( paths.requests ) }`,
        `        target: /bridge/requests`,
        `        bind:`,
        `          create_host_path: false`,
        `    read_only: true`,
        `    tmpfs:`,
        `      - /tmp:rw,noexec,nosuid,nodev,size=16m`,
        `    cap_drop:`,
        `      - ALL`,
        `    security_opt:`,
        `      - no-new-privileges:true`,
        `    pids_limit: 100`,
        `    healthcheck:`,
        `      test: [ "CMD", "node", "-e", "fetch('http://127.0.0.1:3000/healthz').then(response => { if (!response.ok) process.exit(1) }).catch(() => process.exit(1))" ]`,
        `      interval: 30s`,
        `      timeout: 5s`,
        `      retries: 3`,
        `      start_period: 10s`,
        `    networks:`,
        `      - proxy`,
        ``,
        `networks:`,
        `  proxy:`,
        `    external: true`,
        `    name: "\${BABYSIT_WEB_PROXY_NETWORK:-proxy}"`,
    ]

    print( `Babysit web bridge initialized.` )
    print( `` )
    print( `Access token (shown once): ${ token }` )
    print( `` )
    print( `Add this service to your Docker Compose stack:` )
    compose_lines.forEach( line => print( line ) )
    print( `` )
    print( `Set BABYSIT_WEB_PUBLIC_ORIGIN and, if needed, BABYSIT_WEB_PROXY_NETWORK.` )
    print( `Start it with: docker compose up -d babysit-web` )
    print( `` )
    print( `Never mount ${ paths.inflight } into the web container.` )
    print( `` )

    // The host side of web lifecycle requests (launch, close, restart, …)
    try {
        ( await dispatcher.install() ).forEach( line => print( line ) )
    } catch ( error ) {
        print( `Web dispatcher: could not install the service (${ error.message.split( `\n` )[0] }); run babysit web serve yourself.` )
    }
    const listed = roots.list()
    print( listed.length
        ? `Web launches allowed under: ${ listed.join( `, ` ) } (babysit web roots add|remove PATH)`
        : `Web launches are off until you allow a folder: babysit web roots add ~/dev` )

}
