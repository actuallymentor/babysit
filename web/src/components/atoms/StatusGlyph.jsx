import { Activity, AlarmClockCheck, Archive, Rocket, CircleAlert, CircleCheck, CircleCheckBig, CircleDot, CircleHelp, Gauge, Hourglass, ListChecks, ListEnd, ListX, MessageCircleQuestion, Moon, Repeat, Snowflake } from 'lucide-react'
import styled, { css, keyframes } from 'styled-components'
import { AgentMark, has_logo } from './AgentMark.jsx'
import { AGENT_NAMES } from '../../modules/format.js'

// Icon + color + words: the icon carries meaning, color only reinforces it
export const GLYPHS = {
    // A snooze ran out: back on top of Needs you until opened
    woke: { icon: AlarmClockCheck, label: `Snooze ended`, color: `var(--accent)`, text: `var(--primary)` },
    question: { icon: ListChecks, label: `Waiting on your answer`, color: `var(--warning)`, text: `var(--warning-text)` },
    ask: { icon: MessageCircleQuestion, label: `Asks you`, color: `var(--warning)`, text: `var(--warning-text)` },
    stuck: { icon: CircleAlert, label: `Stuck`, color: `var(--danger)`, text: `var(--danger)` },
    auth: { icon: Gauge, label: `Logged out or limit hit`, color: `var(--critical)`, text: `var(--critical-text)` },
    done: { icon: CircleCheck, label: `Finished, unread`, color: `var(--success)`, text: `var(--success)` },
    turn: { icon: CircleCheckBig, label: `Turn ended, unread`, color: `var(--accent)`, text: `var(--primary)` },
    dry: { icon: ListX, label: `Queue ran dry`, color: `var(--warning)`, text: `var(--warning-text)` },
    // A web launch on its way: shown in place until its session goes live
    starting: { icon: Rocket, label: `Starting…`, color: `var(--accent)`, text: `var(--primary)` },
    // A launch in line behind something (launch queue), and one that could not start
    queued: { icon: ListEnd, label: `Queued`, color: `var(--muted)`, text: `var(--muted)` },
    queue_failed: { icon: CircleAlert, label: `Did not start`, color: `var(--danger)`, text: `var(--danger)` },
    running: { icon: Activity, label: `Running`, color: `var(--accent)`, text: `var(--primary)` },
    waiting: { icon: Hourglass, label: `Waiting on background work`, color: `var(--warning)`, text: `var(--warning-text)` },
    idle: { icon: Moon, label: `Idle`, color: `var(--muted)`, text: `var(--muted)` },
    frozen: { icon: Snowflake, label: `Frozen`, color: `var(--accent)`, text: `var(--muted)` },
    loop: { icon: Repeat, label: `Loop`, color: `var(--loop)`, text: `var(--loop)` },
    archived: { icon: Archive, label: `Archived`, color: `var(--cold)`, text: `var(--cold)` },
    closed: { icon: CircleDot, label: `Closed`, color: `var(--muted)`, text: `var(--muted)` },
    unknown: { icon: CircleHelp, label: `Activity unknown`, color: `var(--muted)`, text: `var(--muted)` },
}

const pulse = keyframes`
    50% { opacity: 0.45; }
`

const Glyph = styled.span`
    align-items: center;
    background: color-mix(in srgb, ${ ( { $color } ) => $color } 16%, transparent);
    border-radius: 999px;
    color: ${ ( { $text } ) => $text };
    display: inline-flex;
    flex-shrink: 0;
    font-size: 0.8125rem;
    font-weight: 600;
    gap: 0.3rem;
    justify-content: center;
    line-height: 1.3;
    white-space: nowrap;

    svg { flex-shrink: 0; height: 0.875rem; width: 0.875rem; }

    ${ ( { $labelled } ) => $labelled
        ? css`
            flex-shrink: 1;
            max-width: 100%;
            min-width: 0;
            padding: 0.15rem 0.55rem 0.15rem 0.45rem;
            span { overflow: hidden; text-overflow: ellipsis; }
        `
        : css`height: 1.5rem; width: 1.5rem;` }
    ${ ( { $pulse } ) => $pulse && css`svg { animation: ${ pulse } 2.4s ease-in-out infinite; }` }

    /* Loop countdown: a ring around the glyph drains as the next run nears */
    ${ ( { $ring } ) => $ring && css`
        position: relative;
        > svg:last-child { height: calc(100% + 6px); inset: -3px; position: absolute; transform: rotate(-90deg); width: calc(100% + 6px); }
    ` }

    /* Inactive: an outline ring, no tint and no pulse, so the row reads as resting */
    ${ ( { $hollow } ) => $hollow && css`
        background: transparent;
        box-shadow: inset 0 0 0 1px var(--line);
        color: var(--muted);
        svg { animation: none; }
    ` }

    /* On a logo's corner: filled with its color, a tint would get lost there */
    ${ ( { $solid, $hollow, $text } ) => $solid && css`
        background: ${ $hollow ? `var(--surface)` : $text };
        color: ${ $hollow ? `var(--muted)` : `var(--surface)` };
        height: 1rem;
        width: 1rem;
        svg { height: 0.6875rem; width: 0.6875rem; }
    ` }

    /* Quiet label (board cards): no pill, plain words; the icon alone carries the color.
       Hollow (snoozed) keeps it all muted, and needs no outline ring */
    ${ ( { $quiet, $hollow, $text } ) => $quiet && css`
        background: transparent;
        box-shadow: none;
        color: ${ $hollow ? `var(--muted)` : `var(--text)` };
        padding: 0;
        svg { color: ${ $hollow ? `var(--muted)` : $text }; height: 1rem; width: 1rem; }
    ` }
`

// Holds a glyph and the agent's logo on its corner
const Marked = styled.span`
    display: inline-flex;
    flex-shrink: 0;
    position: relative;
`

/**
 * Thread state as a tinted round glyph; `labelled` adds the words beside it, `quiet` drops their tint.
 * Without the label the words stay available to screen readers and as a tooltip.
 * @param {Object} props
 * @param {string} props.state - Key of GLYPHS
 * @param {boolean} [props.labelled] - Show the words
 * @param {boolean} [props.hollow] - Inactive thread: outline ring instead of the tint
 * @param {boolean} [props.quiet] - With `labelled`: plain words, colored icon, no pill
 * @param {boolean} [props.solid] - Small and filled, for the corner of a logo; the agent is only in the words
 * @param {number} [props.ring] - 0–1 of a countdown left, drawn as a ring (round glyph only)
 * @param {string} [props.agent] - Whose thread it is: its logo on the corner, its name in the words (round glyph only)
 */
export function StatusGlyph( { state, labelled = false, hollow = false, quiet = false, solid = false, ring, agent } ) {
    const { icon: Icon, label, color, text } = GLYPHS[ state ] || GLYPHS.unknown
    const ringed = Number.isFinite( ring ) && !labelled
    const known = has_logo( agent ) && !labelled
    const words = known ? `${ label } · ${ AGENT_NAMES[ agent ] }` : label

    const glyph = <Glyph $color={ color } $hollow={ hollow } $labelled={ labelled } $pulse={ [ `running`, `starting` ].includes( state ) && !hollow } $quiet={ quiet && labelled } $ring={ ringed } $solid={ solid } $text={ text } data-hollow={ hollow || undefined } data-state={ state } title={ labelled ? undefined : words }>
        <Icon aria-hidden="true" strokeWidth={ solid ? 2.5 : 1.75 } />
        { labelled ? <span>{ label }</span> : <span className="visually-hidden">{ words }</span> }
        { ringed && <Ring left={ ring } /> }
    </Glyph>

    return known && !solid ? <Marked>{ glyph }<AgentMark agent={ agent } /></Marked> : glyph
}

// r=13 in a 30 box: the glyph is 24, so the ring sits 3px outside it
const RING_LENGTH = 2 * Math.PI * 13

/** The countdown ring: a faint track, and the time left in the loop color. */
function Ring( { left } ) {
    const offset = RING_LENGTH * ( 1 - Math.min( 1, Math.max( 0, left ) ) )
    return <svg aria-hidden="true" data-ring viewBox="0 0 30 30">
        <circle cx="15" cy="15" fill="none" r="13" stroke="var(--loop)" strokeOpacity="0.2" strokeWidth="2" />
        <circle cx="15" cy="15" fill="none" r="13" stroke="var(--loop)" strokeDasharray={ RING_LENGTH } strokeDashoffset={ offset } strokeLinecap="round" strokeWidth="2" />
    </svg>
}
