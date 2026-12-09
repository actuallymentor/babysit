import { describe, expect, it } from 'bun:test'

import { DEFAULT_DNS, dns_flags, normalise_dns, resolve_dns } from '../src/docker/dns.js'
import { parse_args } from '../src/cli/parse.js'
import { host_conflicts } from '../src/modes/host.js'
import { launch_argv } from '../src/web_host/op.js'
import { PROTOCOL, validate_host_request } from '../src/web_bridge/protocol.js'

describe( `container DNS presets`, () => {

    it( `defaults to Cloudflare's malware-blocking resolvers`, () => {
        expect( DEFAULT_DNS ).toBe( `cf-malware` )
        expect( dns_flags() ).toEqual( [ `--dns`, `1.1.1.2`, `--dns`, `1.0.0.2` ] )
    } )

    it( `maps every preset to docker flags; host adds none`, () => {
        expect( dns_flags( `cf-general` ) ).toEqual( [ `--dns`, `1.1.1.1`, `--dns`, `1.0.0.1` ] )
        expect( dns_flags( `google` ) ).toEqual( [ `--dns`, `8.8.8.8`, `--dns`, `8.8.4.4` ] )
        expect( dns_flags( `host` ) ).toEqual( [] )
    } )

    it( `validates typed presets`, () => {
        expect( normalise_dns( undefined ) ).toBe( false )
        expect( normalise_dns( ` Google ` ) ).toBe( `google` )
        expect( () => normalise_dns( `quad9` ) ).toThrow( /cf-malware, cf-general, host, google/ )
        expect( () => normalise_dns( [ `google`, `host` ] ) ).toThrow( /once/ )
        expect( parse_args( [ `claude`, `--dns`, `host` ] ).flags.dns ).toBe( `host` )
        expect( parse_args( [ `claude` ] ).flags.dns ).toBe( false )
    } )

    it( `resolves flag, then the stored or forked session, then the default`, () => {
        expect( resolve_dns( { dns: `google` }, { stored: { dns: `host` } } ) ).toBe( `google` )
        expect( resolve_dns( {}, { stored: { dns: `host` } } ) ).toBe( `host` )
        expect( resolve_dns( {}, { fork: { dns: `cf-general` } } ) ).toBe( `cf-general` )
        // Sessions from before DNS presets carry none
        expect( resolve_dns( {}, { stored: {} } ) ).toBe( `cf-malware` )
    } )

    it( `host sessions refuse an explicit --dns`, () => {
        expect( host_conflicts( { dns: `google` } ) ).toEqual( [ `--dns` ] )
        expect( host_conflicts( { dns: false } ) ).toEqual( [] )
    } )

    it( `web launches carry the preset to the CLI`, () => {
        expect( launch_argv( { agent: `claude`, dns: `google` } ) ).toContain( `--dns=google` )
        expect( launch_argv( { agent: `claude` } ).some( arg => arg.startsWith( `--dns` ) ) ).toBe( false )
        const launch = dns => ( { protocol: PROTOCOL, request_id: `3b241101-e2bb-4255-8caf-4136c566a962`, kind: `launch`, repo_key: `r`, agent: `claude`, dns } )
        expect( () => validate_host_request( launch( `google` ) ) ).not.toThrow()
        expect( () => validate_host_request( launch( `quad9` ) ) ).toThrow( /DNS/ )
    } )

} )
