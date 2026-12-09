import { spawnSync } from 'child_process'

const KEYCHAIN_TIMEOUT_MS = 10_000

// errSecItemNotFound: the only `security` exit that says "no such login".
// A locked keychain or a denied prompt fails differently and proves nothing.
const KEYCHAIN_ITEM_NOT_FOUND = 44

// `secret-tool lookup` exits 1 with empty output for "no such item"; a
// locked or absent Secret Service also exits non-zero, so 1 alone is not proof
const SECRET_TOOL_NO_MATCH = 1

/**
 * Decode go-keyring's storage envelope (Antigravity), keeping plain secrets.
 * Buffer decoding is permissive: a malformed envelope yields null rather
 * than a truncated credential.
 * @param {string} value - Raw secret
 * @returns {string|null} Native secret text
 */
export const decode_go_keyring = value => {

    for( const [ prefix, encoding ] of [ [ `go-keyring-base64:`, `base64` ], [ `go-keyring-encoded:`, `hex` ] ] ) {
        if( !value.startsWith( prefix ) ) continue
        const encoded = value.slice( prefix.length )
        const decoded = Buffer.from( encoded, encoding )
        const roundtrip = decoded.toString( encoding )
        if( roundtrip !== ( encoding === `hex` ? encoded.toLowerCase() : encoded ) ) return null
        return decoded.toString( `utf8` )
    }
    return value

}

/**
 * The one OS keyring reader: macOS Keychain (`{ keychain, account? }`) or the
 * Linux Secret Service (`{ secret_service: { service, account } }`). No
 * shell, and "no item" kept apart from "could not ask" (locked keyring,
 * denied access, timeout, missing secret-tool).
 * @param {Object} source - Adapter keyring source; `encoding: 'go-keyring'` unwraps the envelope
 * @param {Object} [options] - Process seam
 * @param {Function} [options.spawn_sync=spawnSync] - Synchronous spawn
 * @returns {{ state: 'present'|'missing'|'unknown', text?: string }} Keyring state
 */
export const read_keychain_item = ( source, { spawn_sync = spawnSync } = {} ) => {

    const linux = Boolean( source.secret_service )
    const [ command, args ] = linux
        ? [ `secret-tool`, [ `lookup`, `service`, source.secret_service.service, `username`, source.secret_service.account ] ]
        : [ `security`, [
            `find-generic-password`,
            `-s`, source.keychain,
            ...source.account ? [ `-a`, source.account ] : [],
            `-w`,
        ] ]

    const { status, stdout, error } = spawn_sync( command, args, {
        encoding: `utf-8`,
        stdio: [ `ignore`, `pipe`, `ignore` ],
        timeout: KEYCHAIN_TIMEOUT_MS,
    } ) || {}

    const raw = status === 0 ? String( stdout || `` ).trim() : ``

    // macOS answers "no item" with its own code; secret-tool only with an
    // empty exit 1 from a binary that actually ran
    if( !linux && status === KEYCHAIN_ITEM_NOT_FOUND ) return { state: `missing` }
    if( linux && !error && status === SECRET_TOOL_NO_MATCH && !String( stdout || `` ).trim() ) return { state: `missing` }

    const text = raw && source.encoding === `go-keyring` ? decode_go_keyring( raw ) : raw
    return text ? { state: `present`, text } : { state: `unknown` }

}
