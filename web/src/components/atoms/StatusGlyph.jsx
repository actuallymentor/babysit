import { Activity, AlarmClockCheck, Archive, Rocket, CircleAlert, CircleCheck, CircleCheckBig, CircleDot, CircleHelp, Gauge, Hourglass, ListChecks, ListX, MessageCircleQuestion, Moon, Repeat, Snowflake } from 'lucide-react'
import styled, { css, keyframes } from 'styled-components'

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

    /* Inactive: an outline ring, no tint and no pulse, so the row reads as resting */
    ${ ( { $hollow } ) => $hollow && css`
        background: transparent;
        box-shadow: inset 0 0 0 1px var(--line);
        color: var(--muted);
        svg { animation: none; }
    ` }
`

/**
 * Thread state as a tinted round glyph; `labelled` adds the words beside it.
 * Without the label the words stay available to screen readers and as a tooltip.
 * @param {Object} props
 * @param {string} props.state - Key of GLYPHS
 * @param {boolean} [props.labelled] - Show the words
 * @param {boolean} [props.hollow] - Inactive thread: outline ring instead of the tint
 */
export function StatusGlyph( { state, labelled = false, hollow = false } ) {
    const { icon: Icon, label, color, text } = GLYPHS[ state ] || GLYPHS.unknown

    return <Glyph $color={ color } $hollow={ hollow } $labelled={ labelled } $pulse={ [ `running`, `starting` ].includes( state ) && !hollow } $text={ text } data-state={ state } title={ labelled ? undefined : label }>
        <Icon aria-hidden="true" strokeWidth={ 1.75 } />
        { labelled ? <span>{ label }</span> : <span className="visually-hidden">{ label }</span> }
    </Glyph>
}
