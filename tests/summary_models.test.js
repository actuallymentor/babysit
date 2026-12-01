import { describe, expect, it } from 'bun:test'
import { CODEX_SUMMARY_MODEL, container_model, summary_settings } from '../src/threads/summary.js'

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

} )
