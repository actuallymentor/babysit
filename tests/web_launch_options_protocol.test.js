import { describe, expect, it } from 'bun:test'
import { PROTOCOL, validate_host_request } from '../src/web_bridge/protocol.js'

const request = ( kind, fields ) => ( { protocol: PROTOCOL, request_id: `11111111-1111-4111-8111-111111111111`, kind, ...fields } )
const launch = fields => request( `launch`, { repo_key: `repo1`, agent: `claude`, ...fields } )
const restart = fields => request( `restart`, { babysit_id: `b1`, epoch: `e1`, ...fields } )

describe( `launch options in host requests`, () => {

    it( `accepts devices, host context, ports and env exclusions on a launch`, () => {
        expect( () => validate_host_request( launch( { adb: true, ignore_host_agents_md: true, host: false, ports: [ `3000`, `8080:80` ], env_exclude: [ `GH_TOKEN` ] } ) ) ).not.toThrow()
        expect( () => validate_host_request( launch( { env_exclude: [] } ) ) ).not.toThrow()
    } )

    it( `refuses malformed ports, env names and non-boolean switches`, () => {
        expect( () => validate_host_request( launch( { ports: [ `3000;rm` ] } ) ) ).toThrow( /ports/ )
        expect( () => validate_host_request( launch( { ports: `3000` } ) ) ).toThrow( /ports/ )
        expect( () => validate_host_request( launch( { ports: [ `0` ] } ) ) ).toThrow( /ports/ )
        expect( () => validate_host_request( launch( { ports: [ `8080:80`, `08080:81` ] } ) ) ).toThrow( /Duplicate/ )
        expect( () => validate_host_request( launch( { ports: [ `8080:99999` ] } ) ) ).toThrow( /ports/ )
        // Devices go as kinds; the all-kinds key is not part of the protocol
        expect( () => validate_host_request( launch( { devices: true } ) ) ).toThrow()
        expect( () => validate_host_request( launch( { env_exclude: [ `A=B` ] } ) ) ).toThrow( /env/ )
        expect( () => validate_host_request( launch( { mac: `yes` } ) ) ).toThrow( /mac/ )
    } )

    it( `takes switches, continue and account on a restart, but never clone, host or sandbox`, () => {
        expect( () => validate_host_request( restart( { mode: `mudbox`, yolo: true, docker: false, windows: true, ports: [], dns: `google`, env_exclude: [ `A` ], account: `work`, continue: true } ) ) ).not.toThrow()
        expect( () => validate_host_request( restart( { mode: `sandbox` } ) ) ).toThrow( /Sandbox/ )
        expect( () => validate_host_request( restart( { clone: true } ) ) ).toThrow()
        expect( () => validate_host_request( restart( { host: true } ) ) ).toThrow()
    } )

} )
