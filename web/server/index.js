#!/usr/bin/env node

import { log } from 'mentie'
import { create_app } from './app.js'
import { announce_origin } from './bridge.js'
import { read_config } from './config.js'

const config = read_config()
const server = create_app( config )

// Tell the host where this app lives, so `babysit artifact` can print full links.
// Clear first (a hard-killed predecessor may have left one; a failed bind must
// not keep it), announce only once this app actually serves.
announce_origin( config.request_dir, null )

server.listen( config.port, `0.0.0.0`, () => {
    log.info( `Babysit Web listening on port ${ config.port }` )
    announce_origin( config.request_dir, config.public_origin?.origin )
} )

const shutdown = signal => {
    log.info( `${ signal } received; stopping Babysit Web` )
    // A stopped app should not keep handing agents links to its domain
    announce_origin( config.request_dir, null )
    server.close( error => {
        if( error ) log.error( `Failed to stop cleanly:`, error )
        process.exitCode = error ? 1 : 0
    } )
}

process.once( `SIGINT`, () => shutdown( `SIGINT` ) )
process.once( `SIGTERM`, () => shutdown( `SIGTERM` ) )
