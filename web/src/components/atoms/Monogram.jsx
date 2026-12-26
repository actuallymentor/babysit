import styled from 'styled-components'
import { AGENT_NAMES } from '../../modules/format.js'

/** Per-agent accent (theme tokens), shared by logos, monograms and thread headers. */
export const AGENT_ACCENTS = { claude: `var(--agent-claude)`, codex: `var(--agent-codex)`, opencode: `var(--agent-opencode)`, antigravity: `var(--agent-antigravity)` }

// Distinct letters: Claude and Codex would both be "C"
const LETTERS = { claude: `C`, codex: `X`, opencode: `O`, antigravity: `A` }

const Circle = styled.span`
    align-items: center;
    border: 1.5px solid ${ ( { $accent } ) => $accent };
    border-radius: 999px;
    color: ${ ( { $accent } ) => $accent };
    display: inline-flex;
    flex-shrink: 0;
    font-family: 'Nunito Variable', system-ui, sans-serif;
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
