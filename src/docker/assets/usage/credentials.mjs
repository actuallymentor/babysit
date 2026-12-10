import { readFile } from 'node:fs/promises'
import { execFile } from 'node:child_process'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { promisify } from 'node:util'

const execute = promisify( execFile )
const parse = value => {
    try {
        return JSON.parse( value )
    } catch {
        return null
    }
}

/** agy nests its OAuth fields: { token: { access_token, refresh_token }, auth_method }; older files were flat */
export const agy_oauth = parsed => parsed?.token && typeof parsed.token === `object` ? parsed.token : parsed

/** Read only native credential stores; never refresh or rewrite OAuth tokens. */
export const discover_credentials = async ( {
    env = process.env,
    home = homedir(),
    platform = process.platform,
    read_file = path => readFile( path, `utf8` ),
    run = execute,
} = {} ) => {

    const read = async path => {
        try {
            return parse( await read_file( path ) )
        } catch {
            return null
        }
    }
    const secret = async ( command, args ) => {
        try {
            const { stdout } = await run( command, args, { timeout: 5000, maxBuffer: 1024 * 1024 } )
            return parse( stdout.trim() )
        } catch {
            return null
        }
    }
    const expand = path => path.replace( /^~(?=\/|$)/, home )
    const claude_home = expand( env.CLAUDE_CONFIG_DIR || join( home, `.claude` ) )
    const codex_home = expand( env.CODEX_HOME || join( home, `.codex` ) )
    const data_home = expand( env.XDG_DATA_HOME || join( home, `.local`, `share` ) )
    const [ claude_file, codex, opencode, antigravity_file ] = await Promise.all( [
        read( join( claude_home, `.credentials.json` ) ),
        read( join( codex_home, `auth.json` ) ),
        read( join( data_home, `opencode`, `auth.json` ) ),
        read( join( home, `.gemini`, `antigravity-cli`, `antigravity-oauth-token` ) ),
    ] )
    const claude_keychain = platform === `darwin`
        ? await secret( `security`, [ `find-generic-password`, `-s`, `Claude Code-credentials`, `-w` ] )
        : null

    // Antigravity's go-keyring item (service gemini, account antigravity), else its file
    const keyring = await ( platform === `darwin`
        ? run( `security`, [ `find-generic-password`, `-s`, `gemini`, `-a`, `antigravity`, `-w` ], { timeout: 5000 } )
        : run( `secret-tool`, [ `lookup`, `service`, `gemini`, `username`, `antigravity` ], { timeout: 5000 } )
    ).then( ( { stdout } ) => stdout.trim(), () => `` )
    // go-keyring envelopes; Buffer.from is lenient, so only a round-trip counts as decoded
    const envelope = [ [ `go-keyring-base64:`, `base64` ], [ `go-keyring-encoded:`, `hex` ] ].find( ( [ prefix ] ) => keyring.startsWith( prefix ) )
    const decode = ( [ prefix, encoding ] ) => {
        const payload = keyring.slice( prefix.length )
        const bytes = Buffer.from( payload, encoding )
        const canonical = text => encoding === `hex` ? text.toLowerCase() : text.replace( /=+$/, `` )
        return canonical( bytes.toString( encoding ) ) === canonical( payload ) ? bytes.toString( `utf8` ) : null
    }
    const keyring_text = envelope ? decode( envelope ) : keyring
    const antigravity_keyring = keyring_text && parse( keyring_text )

    return {
        claude: claude_keychain || claude_file,
        codex,
        opencode,
        antigravity: agy_oauth( antigravity_keyring || antigravity_file ),
        env,
    }

}
