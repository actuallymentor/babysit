import { useEffect, useState } from 'react'
import { css } from 'styled-components'
import { repo_hue } from '../../modules/repos.js'
import { use_store } from '../../modules/store.js'
import { select_model } from '../../modules/triage.js'

/**
 * One color per repository, wherever its threads show up: a colored left edge
 * and its name in that color. Board cards also take a light tint of it.
 *
 * `--hue` comes per repository, lightness and chroma from the theme (--repo-dot, --repo-ink, --repo-tint).
 * A var() line can't fall back on its own, so every rule sits in @supports: without it, edges are gray.
 */

/** The repository's hue, null without one. Re-renders only when that changes. */
export const use_repo_hue = repo => use_store( state => repo ? select_model( state ).hues.get( repo ) ?? repo_hue( repo ) : null )

/**
 * What a card or row carries to get its repository's edge, and to step back when another repository is pointed at.
 * @param {string} [repo] - Repo display name
 * @returns {Object} Props to spread; none without a repo
 */
export const use_repo_color = repo => {
    const hue = use_repo_hue( repo )
    return repo ? { 'data-repo-name': repo, style: { '--hue': hue } } : {}
}

/** Text in the repository's color. */
export const repo_ink = css`
    @supports (color: oklch(50% 0.1 200)) { color: oklch(var(--repo-ink) var(--hue)); }
`

/** How cards and rows step back and return. The wait keeps crossing the gap between two cards from flickering. */
export const FADE = `opacity 160ms ease 80ms`

const EDGE = css`
    --edge: var(--border);
    @supports (color: oklch(50% 0.1 200)) { --edge: oklch(var(--repo-dot) var(--hue)); }
    position: relative;
`

/** A board card's edge, 4px along its rounded side, and the tint over the whole card. */
export const repo_card = css`
    &[data-repo-name] {
        ${ EDGE }

        /* As large as the card, so the edge follows its corners without clipping what is inside */
        &::after {
            background: linear-gradient(90deg, var(--edge) 4px, transparent 4px);
            border-radius: inherit;
            content: '';
            inset: -1px;
            pointer-events: none;
            position: absolute;
            z-index: 1;
        }

        /* What is inside sees the tint as its surface: logo gaps and the ⋯ backdrop blend in */
        @supports (color: color-mix(in oklab, oklch(50% 0.1 200) 10%, white)) {
            --tinted: color-mix(in oklab, var(--edge) var(--repo-tint), var(--surface));
            background: var(--tinted);
            --tinted-hover: color-mix(in oklab, var(--edge) 8%, var(--tinted));
            > * { --hover: var(--tinted-hover); --surface: var(--tinted); }
        }
    }
`

/** A list row's edge. */
export const repo_row = css`
    &[data-repo-name] {
        ${ EDGE }

        &::after {
            background: var(--edge);
            border-radius: 2px;
            content: '';
            inset: 3px auto 3px 0;
            pointer-events: none;
            position: absolute;
            width: 3px;
            z-index: 1;
        }
    }
`

/**
 * Pointing at a card or row with a mouse: every other repository steps back, on the board and in the list.
 * One rule for the page, so nothing re-renders and new cards follow it too.
 */
export function RepoSpotlight() {

    const [ repo, set_repo ] = useState( null )

    useEffect( () => {
        const page = document.documentElement
        const point = event => set_repo( event.pointerType === `mouse` && event.target.closest?.( `[data-repo-name]` )?.dataset.repoName || null )
        const clear = () => set_repo( null )
        page.addEventListener( `pointerover`, point )
        page.addEventListener( `pointerleave`, clear )
        // A dragged card needs its target in plain sight
        page.addEventListener( `dragstart`, clear )
        return () => {
            page.removeEventListener( `pointerover`, point )
            page.removeEventListener( `pointerleave`, clear )
            page.removeEventListener( `dragstart`, clear )
        }
    }, [] )

    return repo && <style data-spotlight="">{ `[data-repo-name]:not([data-repo-name="${ CSS.escape( repo ) }"]) { opacity: 0.3; }` }</style>
}
