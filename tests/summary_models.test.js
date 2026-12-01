import { describe, expect, it } from 'bun:test'
import { CODEX_SUMMARY_MODEL, container_model, session_model, summary_settings } from '../src/threads/summary.js'

describe( `summary models: workhorses, not the smallest`, () => {

    it( `defaults Codex and OpenCode to Sol; the new key wins over the legacy one`, () => {
        expect( CODEX_SUMMARY_MODEL ).toBe( `gpt-6.2-sol` )
        expect( summary_settings( { read_global: () => ( {} ) } ).codex_summary_model ).toBe( `gpt-6.2-sol` )
        expect( summary_settings( { read_global: () => ( { web: { codex_small_model: `gpt-6-luna` } } ) } ).codex_summary_model ).toBe( `gpt-6-luna` )
        expect( summary_settings( { read_global: () => ( { web: { codex_small_model: `gpt-6-luna`, codex_summary_model: `gpt-6.2-astra` } } ) } ).codex_summary_model ).toBe( `gpt-6.2-astra` )
        expect( summary_settings( { read_global: () => ( { web: { codex_summary_model: `bad model; rm` } } ) } ).codex_summary_model ).toBe( `gpt-6.2-sol` )
    } )

    it( `asks Claude for Opus inside the container`, async () => {
        const calls = []
        const model = container_model( `c1`, `claude`, { run_command: async ( command, args ) => calls.push( args ) && `ok` } )
        await model( `summarize` )
        const argv = calls[ 0 ]
        expect( argv[ argv.indexOf( `--model` ) + 1 ] ).toBe( `opus` )
    } )

    it( `labels each session's model for reports, and has none without a way to answer`, async () => {
        const settings = { enabled: true, codex_summary_model: `gpt-6.2-sol` }
        const bodies = []
        const fetch_fn = async ( url, options ) => ( bodies.push( JSON.parse( options.body ) ), { ok: true, json: async () => ( { content: [ { type: `text`, text: `hi` } ] } ) } )
        const http = session_model( { agent: `claude`, claude_account: `work` }, { settings, accounts: () => [ { name: `work`, token: `t` } ], fetch_fn, max_tokens: 2_000 } )
        expect( http.model_name ).toBe( `Opus 5.5` )
        expect( await http( `p` ) ).toBe( `hi` )
        expect( bodies[ 0 ] ).toMatchObject( { model: `claude-opus-5-5`, max_tokens: 2_000 } )
        expect( session_model( { agent: `claude`, container_id: `c1` }, { settings, accounts: () => [] } ).model_name ).toBe( `Opus` )
        expect( session_model( { agent: `codex`, container_id: `c1` }, { settings, accounts: () => [] } ).model_name ).toBe( `gpt-6.2-sol` )
        // Host Codex: no container, no model, no report capability
        expect( session_model( { agent: `codex` }, { settings, accounts: () => [] } ) ).toBe( null )
    } )

} )
