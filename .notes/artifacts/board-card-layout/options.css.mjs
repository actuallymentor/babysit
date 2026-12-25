// Each option as CSS on top of the real board. Thread cards and group headers share one shape
const L = `[data-thread]:not([data-member]) > div:first-child > a > div`, G = `[data-group] > header > [data-title]`
const both = ( rest = `` ) => `${ L }${ rest }, ${ G }${ rest }`

// The repo as a small colored dot and plain muted text
const dot = `
${ both( ` [data-repo-pill]` ) } { background: none !important; color: var(--muted) !important; font-size: .75rem !important; font-weight: 500 !important; padding: 0 !important; margin: 0 !important; max-width: 100% !important; }
${ both( ` [data-repo-pill]::before` ) } { background: oklch(var(--dot) var(--hue)); border-radius: 9px; content: ''; display: inline-block; height: .4375rem; margin-right: .3125rem; vertical-align: .0625rem; width: .4375rem; }
:root { --dot: 62% .14; } @media (prefers-color-scheme: dark) { :root { --dot: 74% .13; } }`

// Title on top, repo and time always on a line of their own, starting where the title starts
const below = `
${ both() } { display: block !important; }
${ both( ` > strong` ) } { display: block !important; }
${ L } [data-meta] { flex-wrap: nowrap !important; justify-content: flex-start !important; }
${ L } [data-meta] > * { order: 2; } ${ L } [data-meta] > [data-repo-pill] { order: 0; flex-shrink: 1; min-width: 0; } ${ L } [data-meta] > time { order: 1; }
${ both( ` [data-repo-pill]` ) } { margin: 0 !important; max-width: 100% !important; }
@container thread-card (max-width: 20rem) { [data-thread] > div:has(> [data-snooze]) { padding-bottom: 0 !important; } [data-thread] > div:has(> [data-snooze]) [data-meta] { padding-right: 5.5rem; } }`

const middot = `${ L } time::before { content: '·'; margin-right: .375rem; }`

export const OPTIONS = {
    today: ``,
    quiet: below + dot + middot,
    pill: below + `${ both( ` [data-repo-pill]` ) } { margin-top: .125rem !important; }`,
    column: `
${ both() } { align-items: flex-start !important; flex-wrap: nowrap !important; }
${ both( ` > strong` ) } { flex: 1 1 auto !important; }
${ L } [data-meta] { flex: 0 0 auto !important; flex-wrap: nowrap !important; height: 1.3125rem; } ${ L } time { min-width: 1.625rem; text-align: right; }
${ both( ` [data-repo-pill]` ) } { background: none !important; flex: none; font-size: 0 !important; line-height: 0 !important; margin: 0 !important; padding: 0 !important; }
${ G } [data-repo-pill] { align-self: flex-start; margin-top: .40625rem !important; }
${ both( ` [data-repo-pill]::before` ) } { background: oklch(var(--dot) var(--hue)); border-radius: 9px; content: ''; display: block; height: .5rem; width: .5rem; }
:root { --dot: 62% .14; } @media (prefers-color-scheme: dark) { :root { --dot: 74% .13; } }`,
    bare: `${ L } [data-meta] > :is([data-repo-pill], time), ${ G } [data-repo-pill] { display: none !important; }`,
}
