import styled from 'styled-components'
import { AGENT_NAMES } from '../../modules/format.js'

/** Per-agent accent, shared by monograms and thread headers. */
export const AGENT_ACCENTS = { claude: `#e07c5a`, codex: `#88a0d0`, opencode: `#8fbf7a` }

// Distinct letters: Claude and Codex would both be "C"
const LETTERS = { claude: `C`, codex: `X`, opencode: `O` }

const Circle = styled.span`
    align-items: center;
    border: 1.5px solid ${ ( { $accent } ) => $accent };
    border-radius: 999px;
    color: ${ ( { $accent } ) => $accent };
    display: inline-flex;
    flex-shrink: 0;
    font-family: 'Montserrat Variable', system-ui, sans-serif;
    font-size: 0.6875rem;
    font-weight: 600;
    height: 1.375rem;
    justify-content: center;
    letter-spacing: 0;
    width: 1.375rem;
`

/** Agent initial in its accent ring; the full name is the tooltip and accessible name. */
export function Monogram( { agent } ) {
    const name = AGENT_NAMES[ agent ] || agent
    return <Circle $accent={ AGENT_ACCENTS[ agent ] || `var(--muted)` } aria-label={ name } role="img" title={ name }>{ LETTERS[ agent ] || name.charAt( 0 ).toUpperCase() }</Circle>
}

const Letter = styled.abbr`
    color: ${ ( { $accent } ) => $accent };
    flex-shrink: 0;
    font-family: 'Montserrat Variable', system-ui, sans-serif;
    font-size: 0.6875rem;
    font-weight: 700;
    text-decoration: none;
`

/** Agent initial as plain accent-coloured text, for dense rows where a ring would compete with the status glyph. */
export function AgentLetter( { agent } ) {
    const name = AGENT_NAMES[ agent ] || agent
    return <Letter $accent={ AGENT_ACCENTS[ agent ] || `var(--muted)` } aria-label={ name } title={ name }>{ LETTERS[ agent ] || name.charAt( 0 ).toUpperCase() }</Letter>
}
