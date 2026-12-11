#!/usr/bin/env node

import { log } from 'mentie'
import { create_app } from './app.js'
import { announce_origin } from './bridge.js'
import { read_config } from './config.js'

const config = read_config()
const server = create_app( config )

// Tell the host where this app lives, so `babysit artifact` can print full links
announce_origin( config.request_dir, config.public_origin?.origin )

server.listen( config.port, `0.0.0.0`, () => log.info( `Babysit Web listening on port ${ config.port }` ) )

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
