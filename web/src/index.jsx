import { StrictMode } from 'react'
import { createRoot } from 'react-dom/client'
import { createGlobalStyle } from 'styled-components'
import { App } from './App.jsx'
import { load_part } from './later.jsx'
import { first_data } from './modules/store.js'

// Solarized-style deep blue; the brand accent doubles as primary on dark
const dark_colors = `
    color-scheme: dark;
    --background: #002b36;
    --surface: #073642;
    --sidebar: #01313d;
    --text: #e6ecf0;
    --muted: #aab6c1;
    --line: #134b58;
    --border: #5b8591;
    --hover: #0b3f4c;
    --accent: #7ec0d0;
    --primary: #7ec0d0;
    --on-primary: #002b36;
    --soft: #0e4553;
    --halo: rgb(126 192 208 / 25%);
    --danger: #ffb8ac;
    --danger-bg: #3d2a2c;
    --warning: #f0c040;
    --warning-text: #f0c040;
    --note: #4d4320;
    --note-text: #f3e6b0;
    --critical: #e07c5a;
    --critical-text: #f2a487;
    --code-bg: #00212a;
    --code-text: #e6ecf0;
    --success: #8fcf9f;
    --loop: #c3aef0;
    --cold: #8ec2ef;
    --agent-claude: #f08a55; --agent-codex: #6ba4ff; --agent-antigravity: #c792f5; --agent-opencode: #f4f7f9;
    --repo-fill: 38% 0.09;
    --repo-ink: 90% 0.09;
    --repo-dot: 74% 0.13;
    --repo-tint: 11%;
    --usage-1: #338ced; --usage-2: #e76624; --usage-3: #00a888; --usage-4: #d28e05; --usage-5: #e24d8b;
    --usage-other: #9fb0ba; --usage-unlinked: #4f7480;
    --heat-0: #0b3f4c; --heat-1: #0e4a80; --heat-2: #1b64be; --heat-3: #338ced; --heat-4: #84b9f3; --heat-5: #cce3fd;
`

const GlobalStyle = createGlobalStyle`
    *, *::before, *::after { box-sizing: border-box; }

    /* Thread search: every match in the card it landed on */
    ::highlight(thread-search) { background-color: var(--note); color: var(--note-text); }

    html {
        color-scheme: light;
        --background: #fafbfc;
        --surface: #ffffff;
        --sidebar: #f3f5f7;
        --text: #1a1a2e;
        --muted: #5f6672;
        --line: #e6e9ed;
        --border: #8a949e;
        --hover: #f2f7f9;
        --accent: #7ec0d0;
        --primary: #376675;
        --on-primary: #ffffff;
        --soft: #eaf4f7;
        --halo: rgb(126 192 208 / 27%);
        --danger: #922e24;
        --danger-bg: #fcebe7;
        --warning: #c7951a;
        --warning-text: #7a5600;
        --note: #fbf0c4;
        --note-text: #5a4a0c;
        --critical: #d0603c;
        --critical-text: #a4431f;
        --code-bg: #0b2530;
        --code-text: #e6ecf0;
        --success: #2f7a55;
        --loop: #7a5fb8;
        --cold: #3f7fb8;
        /* Whose thread it is. OpenCode is black, so near-white on dark */
        --agent-claude: #d9692f; --agent-codex: #2f73e0; --agent-antigravity: #9a4fd6; --agent-opencode: #16161d;
        /* Repo pills, names (ink) and edges (dot): oklch lightness + chroma, the hue comes per repo (lightness in %: iOS 16.0–16.1 refuse a bare number) */
        --repo-fill: 91% 0.07;
        --repo-ink: 40% 0.13;
        --repo-dot: 62% 0.14;
        /* How much of that color a board card takes on */
        --repo-tint: 11%;
        /* Usage charts: five series in this order (checked for color blindness side by side), Other, Unlinked, then heat 0–5 */
        --usage-1: #257de0; --usage-2: #f47230; --usage-3: #00b894; --usage-4: #f2a600; --usage-5: #ee7fac;
        --usage-other: #7d8894; --usage-unlinked: #c5ccd3;
        --heat-0: #eef1f4; --heat-1: #cce3fd; --heat-2: #84b9f3; --heat-3: #338ced; --heat-4: #1b64be; --heat-5: #0e3d7e;
        background: var(--background);
        color: var(--text);
        font-size: 100%;
        scroll-padding-top: 6rem;
    }

    html[data-theme='dark'] { ${ dark_colors } }
    @media (prefers-color-scheme: dark) {
        html:not([data-theme='light']) { ${ dark_colors } }
    }

    body {
        background: var(--background);
        font-family: 'Nunito Variable', system-ui, -apple-system, 'Segoe UI', sans-serif;
        font-size: clamp(1rem, 0.94rem + 0.3vw, 1.0625rem);
        line-height: 1.5;
        margin: 0;
        overflow-wrap: anywhere;
    }

    button, input, textarea, select { font: inherit; }
    input, textarea, select { background: var(--surface); color: var(--text); }
    h1, h2, h3 { font-family: 'Montserrat', system-ui, -apple-system, 'Segoe UI', sans-serif; font-weight: 400; }
    a { color: var(--primary); }

    /* Soft halo instead of a hard rim; the transparent outline survives forced colors */
    :focus-visible { box-shadow: 0 0 0 5px var(--halo); outline: 2px solid transparent; }
    button, a, summary, select { -webkit-tap-highlight-color: transparent; }

    .visually-hidden {
        clip-path: inset(50%);
        height: 1px;
        overflow: hidden;
        position: absolute;
        white-space: nowrap;
        width: 1px;
    }

    /* Closing or archiving, until the host has done it */
    [data-leaving] { opacity: 0.45; transition: opacity 160ms ease; }

    @media (prefers-reduced-motion: reduce) {
        *, *::before, *::after { animation-duration: 0.01ms !important; scroll-behavior: auto !important; transition: none !important; }
    }
`

// What this address needs, before anything else asks for the line
const part = { t: `thread`, artifact: `artifacts` }[ window.location.pathname.split( `/` )[ 1 ] ]
if( part ) load_part( part ).catch( () => {} )
// Fonts are as big as the first screen's data: that goes first
first_data().then( () => import( './fonts.js' ) ).catch( () => {} )

createRoot( document.getElementById( `root` ) ).render(
    <StrictMode>
        <GlobalStyle />
        <App />
    </StrictMode>,
)
