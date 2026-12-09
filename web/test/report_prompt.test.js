import assert from 'node:assert/strict'
import test from 'node:test'
import { DEFAULT_REPORT_PROMPT, MAX_REPORT_PROMPT_CHARACTERS, validate_prefs_patch } from '../server/protocol.js'
import * as client from '../src/modules/report_prompt.js'
import { normalize_prefs } from '../src/modules/data.js'

test( `client mirrors the protocol's report prompt default and cap`, () => {
    assert.equal( client.DEFAULT_REPORT_PROMPT, DEFAULT_REPORT_PROMPT )
    assert.equal( client.MAX_REPORT_PROMPT_CHARACTERS, MAX_REPORT_PROMPT_CHARACTERS )
} )

test( `report prompt: stored only when custom, null restores the default`, () => {
    assert.equal( client.stored_report_prompt( `  ` ), null )
    assert.equal( client.stored_report_prompt( `${ DEFAULT_REPORT_PROMPT }\n` ), null )
    assert.equal( client.stored_report_prompt( ` Be terse. ` ), `Be terse.` )
    assert.equal( client.effective_report_prompt( null ), DEFAULT_REPORT_PROMPT )
    assert.equal( client.effective_report_prompt( `Be terse.` ), `Be terse.` )

    assert.equal( normalize_prefs( null ).report_prompt, null )
    assert.equal( normalize_prefs( { report_prompt: ` ` } ).report_prompt, null )
    assert.equal( normalize_prefs( { report_prompt: `Be terse.` } ).report_prompt, `Be terse.` )
} )

test( `prefs patch: report_prompt is capped text or null`, () => {
    assert.doesNotThrow( () => validate_prefs_patch( { report_prompt: `Line one\nLine two\twith a tab` } ) )
    assert.doesNotThrow( () => validate_prefs_patch( { report_prompt: null } ) )
    assert.throws( () => validate_prefs_patch( { report_prompt: `x`.repeat( MAX_REPORT_PROMPT_CHARACTERS + 1 ) } ), /too long/ )
    assert.throws( () => validate_prefs_patch( { report_prompt: `` } ), /empty/ )
    assert.throws( () => validate_prefs_patch( { report_prompt: `bell\u0007` } ), /unsafe/ )
    assert.throws( () => validate_prefs_patch( { report_prompt: 42 } ) )
} )
