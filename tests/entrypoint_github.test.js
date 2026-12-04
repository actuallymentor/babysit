import { describe, expect, it } from 'bun:test'
import { spawnSync } from 'node:child_process'
import { mkdtempSync, readFileSync, writeFileSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { join } from 'node:path'

// Run only the GitHub-over-HTTPS section of the real entrypoint, with git's
// system and global config redirected into a temp dir (no root, no Docker)
const source = readFileSync( new URL( `../src/docker/assets/entrypoint.sh`, import.meta.url ), `utf8` )
const start = source.indexOf( `# GitHub over HTTPS.` )
const end = source.indexOf( `\n`, source.indexOf( `!gh auth git-credential`, start ) )
const section = source.slice( start, end )

const sandbox = () => {

    const directory = mkdtempSync( join( tmpdir(), `babysit-github-` ) )
    const env = {
        ...process.env,
        HOME: directory,
        GIT_CONFIG_SYSTEM: join( directory, `system` ),
        GIT_CONFIG_GLOBAL: join( directory, `global` ),
    }
    const git = ( ...args ) => spawnSync( `git`, args, { env, encoding: `utf8` } ).stdout.trim().split( `\n` ).filter( Boolean )
    const boot = () => spawnSync( `bash`, [ `-c`, section ], { env } ).status

    return { env, git, boot }

}

describe( `entrypoint GitHub transport`, () => {

    it( `routes both SSH forms over HTTPS with gh answering credentials`, () => {
        const { git, boot } = sandbox()
        expect( boot() ).toBe( 0 )
        expect( git( `config`, `--system`, `--get-all`, `url.https://github.com/.insteadOf` ) ).toEqual( [ `git@github.com:`, `ssh://git@github.com/` ] )
        expect( git( `config`, `--system`, `--get-all`, `credential.https://github.com.helper` ) ).toEqual( [ `!gh auth git-credential` ] )
        expect( git( `ls-remote`, `--get-url`, `git@github.com:a/b.git` ) ).toEqual( [ `https://github.com/a/b.git` ] )
        expect( git( `ls-remote`, `--get-url`, `ssh://git@github.com:22/a/b.git` ) ).toEqual( [ `ssh://git@github.com:22/a/b.git` ] )
    } )

    it( `never stacks entries across restarts`, () => {
        const { git, boot } = sandbox()
        for( let restart = 0; restart < 3; restart++ ) expect( boot() ).toBe( 0 )
        expect( git( `config`, `--system`, `--get-all`, `url.https://github.com/.insteadOf` ) ).toHaveLength( 2 )
        expect( git( `config`, `--system`, `--get-all`, `credential.https://github.com.helper` ) ).toHaveLength( 1 )
    } )

    it( `leaves the user's own global config alone`, () => {
        const { env, git, boot } = sandbox()
        writeFileSync( env.GIT_CONFIG_GLOBAL, `[url "https://github.com/"]\n\tinsteadOf = gh:\n[credential "https://github.com"]\n\thelper = store\n` )
        boot()
        boot()
        expect( git( `config`, `--global`, `--get-all`, `url.https://github.com/.insteadOf` ) ).toEqual( [ `gh:` ] )
        expect( git( `config`, `--global`, `--get-all`, `credential.https://github.com.helper` ) ).toEqual( [ `store` ] )
    } )

} )
