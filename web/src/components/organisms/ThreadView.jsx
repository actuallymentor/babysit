import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { Link, useNavigate } from 'react-router-dom'
import { AppWindow, ArrowRight, BellOff, Bot, BotMessageSquare, Check, ChevronDown, ChevronLeft, Clock, Files, Folder, Gauge, GitMerge, Hash, ListChecks, MailOpen, MessageCircleQuestion, Pencil, Power, RotateCcw, Search, Settings, SquareTerminal, StickyNote, Tags, TriangleAlert, UserRound, X } from 'lucide-react'
import styled from 'styled-components'
import { Badge } from '../atoms/Badge.jsx'
import { ClosingBadge, OwnerPill, ReadyBadge } from '../atoms/OwnerPill.jsx'
import { Button } from '../atoms/Button.jsx'
import { edge_to_edge } from '../atoms/Layout.jsx'
import { AGENT_ACCENTS } from '../atoms/Monogram.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { StatusGlyph } from '../atoms/StatusGlyph.jsx'
import { Skeleton } from './ThreadWaiting.jsx'
import { ArchivedBanner } from './ArchivedBanner.jsx'
import { Composer } from '../molecules/Composer.jsx'
import { NoteSticky } from '../molecules/NoteSticky.jsx'
import { ReadingResize } from '../molecules/ReadingResize.jsx'
import { Popover } from '../molecules/Popover.jsx'
import { QueueChip, QueuePanel, waiting_items } from '../molecules/QueuePanel.jsx'
import { OutdatedPill, StatusReport, use_report } from '../molecules/StatusReport.jsx'
import { ReportPrompt } from '../molecules/ReportPrompt.jsx'
import { effective_report_prompt } from '../../modules/report_prompt.js'
import { Timeline, sending } from '../molecules/Timeline.jsx'
import { turn_start } from '../../modules/cards.js'
import { WhereSteps } from '../molecules/WhereSteps.jsx'
import { RefreshButton, UpdatedAt, use_where_refresh } from '../molecules/WhereRefresh.jsx'
import { thread_menu } from '../molecules/thread_menu.js'
import { effective_muted } from '../../modules/muted.js'
import { artifacts_on } from '../../modules/artifacts.js'
import { display_name, glyph_state, use_model } from '../../modules/triage.js'
import { remember_scroll, take_resume_scroll } from '../../modules/resume.js'
import { drop_send, forget_send, get_state, host, load_older, recent_sends, refresh_detail, remember_send, sent_send, set_ui, submit, unheard_sends, use_store, watch_session, watch_thread, toast } from '../../modules/store.js'
import { snooze_state } from '../../modules/snooze.js'
import { close_look, close_title } from '../../modules/close_check.js'
import { answer_question, clear_woke, close, mark_read, merge_branch, rename, resume, set_ready, unsnooze } from '../../modules/actions.js'
import { skills_for } from '../../modules/skills.js'
import { merge_powers } from '../../modules/users.js'
import { note_of } from '../../modules/notes.js'
import { can, message_op, new_request_id } from '../../modules/data.js'
import { needs_facts, needs_verdict } from '../../modules/diagnose.js'
import { key_label, next_keys, next_label, option_hint } from '../../modules/question.js'
import { is_working } from '../../modules/pictures.js'
import { RepoPicture, use_picture } from '../atoms/RepoPicture.jsx'
import { read_images } from '../../modules/images.js'
import { spoken_words } from '../../modules/voice.js'
import { ago, AGENT_NAMES, duration, compact_number, model_label } from '../../modules/format.js'
import { kept, use_draft } from '../../hooks/use_draft.js'
import { use_leave_closed } from '../../hooks/use_leave_closed.js'
import { use_desktop } from '../../hooks/use_media.js'
import { READING_WIDTH, use_reading_width } from '../../hooks/use_reading_width.js'

// oklch at the picture's hue (--hue): strong enough to read as a color, never as a warning
const TINT = {
    light: `--accent: oklch(72% 0.1 var(--hue)); --primary: oklch(43% 0.1 var(--hue)); --halo: oklch(72% 0.1 var(--hue) / 30%); --soft: oklch(94% 0.024 var(--hue)); --head: oklch(95.5% 0.024 var(--hue));`,
    dark: `--accent: oklch(78% 0.1 var(--hue)); --primary: oklch(82% 0.1 var(--hue)); --halo: oklch(78% 0.1 var(--hue) / 30%); --soft: oklch(38% 0.06 var(--hue)); --head: oklch(31% 0.065 var(--hue));`,
}

// The conversation column; where we're at (⋯ menu) and the side chat (header icon) open as modals
const Page = styled.div`
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    height: 100%;
    min-height: 0;

    /* A repo with a picture gives its thread the picture's color: header, buttons, links, running marks.
       Warnings, errors and Finished keep theirs */
    @supports (color: oklch(50% 0.1 200)) {
        &[data-tinted] { ${ TINT.light } }
        html[data-theme='dark'] &[data-tinted] { ${ TINT.dark } }
        @media (prefers-color-scheme: dark) { html:not([data-theme='light']) &[data-tinted] { ${ TINT.dark } } }
    }
`

// A phone header's first line: with its borders (4px) a whole touch target
const LINE = `2.5625rem`

// The conversation keeps a few lines; where header and composer leave less
// (small window, enlarged text) the column itself scrolls, so Send stays reachable
const Column = styled.div`
    display: grid;
    grid-template-columns: minmax(0, 1fr);
    grid-template-rows: auto minmax(min(6rem, 25dvh), 1fr) auto;
    min-height: 0;
    min-width: 0;
    overflow: hidden auto;
    /* Phones lay the header over the stream, which starts below its one line (--header) */
    --header: calc(${ LINE } + 4px + env(safe-area-inset-top, 0px));
    /* Phones: the message box may take all but the small header (Dock): no reserved lines there, or they push Send under the keyboard */
    @media (max-width: 47.99rem) { grid-template-rows: auto minmax(0, 1fr) auto; }
    position: relative;
`

const Header = styled.header`
    background: color-mix(in srgb, var(--background) 92%, transparent);
    backdrop-filter: blur(8px);
    border-bottom: 1px solid var(--line);
    border-top: 3px solid ${ ( { $accent } ) => $accent };
    container: thread-header / inline-size;
    display: grid;
    gap: 0.25rem;
    grid-template-columns: minmax(0, 1fr);
    padding: max(0.5rem, env(safe-area-inset-top)) 1rem 0.625rem;
    z-index: 2;

    /* Its picture runs into it from the left */
    &[data-pictured] { background: var(--head, var(--background)); position: relative; }
    @media (min-width: 48rem) {
        &[data-pictured] { padding-left: 10rem; }
        > [data-picture] { background: none; border-radius: 0; inset: 0 auto 0 0; mask-image: linear-gradient(90deg, #000 45%, transparent); position: absolute; width: 10rem; }
        /* A drawing keeps its key part here, so a wide strip still shows it */
        > [data-picture] img { object-position: 50% 42%; }
    }
    /* Beside a tablet's sidebar the title needs the room */
    @media (min-width: 48rem) and (max-width: 64rem) {
        &[data-pictured] { padding-left: 6.5rem; }
        > [data-picture] { width: 6.5rem; }
    }
    /* Phones: a small square after the back arrow, in the line that is always there */
    @media (max-width: 47.99rem) { [data-picture] { border-radius: 0.4375rem; height: 1.75rem; margin-right: 0.25rem; width: 1.75rem; } }

    /* Focused by code only, as a place to go on from */
    &:focus { box-shadow: none; outline: none; }

    /* Phones: it covers the stream instead of pushing it, so closing it never
       moves the words being read. Away, it is out of reach for taps and Tab too */
    @media (max-width: 47.99rem) {
        /* Solid: older iOS draws no blur, and the stream runs right under it */
        background: var(--background);
        inset: 0 0 auto;
        padding: env(safe-area-inset-top) 1rem 0.625rem;
        &, &[data-pictured] { position: absolute; }

        &[data-away] { display: none; }
    }
`

// The phone header until its name is tapped: back, name, state, ⋯
const SlimHeader = styled( Header )`
    align-items: center;
    display: flex;
    gap: 0.25rem;
    @media (max-width: 47.99rem) { padding: env(safe-area-inset-top) 0.5rem 0; }

    h1 { flex: 1; font-size: 1rem; margin: 0; min-width: 0; }
    h1 button { font: 600 0.9375rem 'Nunito Variable', system-ui, sans-serif; height: ${ LINE }; width: 100%; }
    h1 span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > a { height: ${ LINE }; margin: 0; width: 2.25rem; }
`

// A phone header's name opens and closes the rest; the chevron says so
const Toggle = styled.button`
    align-items: center;
    background: none;
    border: 0;
    color: var(--text);
    cursor: pointer;
    display: flex;
    font: inherit;
    gap: 0.25rem;
    max-width: 100%;
    padding: 0;
    text-align: left;

    > span { min-width: 0; }
    > svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    &[aria-expanded='true'] > svg { transform: rotate(180deg); }
`

// No room for the word Outdated: a dot, the button's name says it
const OUTDATED_DOT = `[data-outdated] { background: var(--warning); font-size: 0; height: 0.5rem; min-width: 0; padding: 0; width: 0.5rem; }`

const TitleRow = styled.div`
    align-items: center;
    display: flex;
    gap: 0.5rem;
    min-width: 0;

    h1 { font-size: 1.375rem; line-height: 1.25; margin: 0; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    form { display: flex; flex: 1; gap: 0.5rem; min-width: 0; }
    form input { border: 1px solid var(--accent); border-radius: 0.5rem; flex: 1; font-family: 'Montserrat', system-ui, sans-serif; font-size: 1.25rem; min-width: 0; padding: 0.125rem 0.5rem; }
    > svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }

    /* Phones: Back and every action on the first line, the title below at full width */
    @media (max-width: 47.99rem) {
        flex-wrap: wrap;
        gap: 0.125rem 0.25rem;

        h1, form { flex: 1 0 100%; order: 1; }
        h1 { overflow: visible; white-space: normal; }
        /* A taller target than its one line, without taking the room */
        h1 button { margin: -0.375rem 0; padding: 0.375rem 0; }
        h1 span { -webkit-box-orient: vertical; -webkit-line-clamp: 2; display: -webkit-box; overflow: hidden; overflow-wrap: anywhere; }
        /* Back left, every icon in one group on the right, wrapping inside it with large text.
           Back and ⋯ sit exactly where the small header has them */
        > a:first-child { align-self: flex-start; height: ${ LINE }; }
        > a:first-child + [data-picture] { align-self: flex-start; margin: calc((${ LINE } - 1.75rem) / 2) 0.25rem 0 -0.25rem; }
        > div:last-child { flex: 1; flex-wrap: wrap; gap: 0.25rem 0.5rem; justify-content: flex-end; margin: 0 -0.5rem 0 0; min-height: ${ LINE }; min-width: 0; }
        /* The muted mark takes an icon's place in it */
        > div:last-child > svg { color: var(--muted); height: 1rem; margin: 0 0.5rem; width: 1rem; }
        ${ OUTDATED_DOT }
    }

    /* Beside a tablet's sidebar: the dot here too; with enlarged text the actions take their own row */
    @container thread-header (max-width: 34rem) { ${ OUTDATED_DOT } }
    @media (min-width: 48rem) {
        @container thread-header (max-width: 26rem) {
            flex-wrap: wrap;
            h1 { flex: 1 1 0; }
            > div:last-child { flex-basis: 100%; flex-wrap: wrap; justify-content: flex-end; }
        }
    }
`

// Terminal, Side chat, Mark read, Archive, Close and ⋯ at the row's end
const Actions = styled.div`
    align-items: center;
    display: flex;
    flex-shrink: 0;
    gap: 0.5rem;
    margin-left: auto;

    /* Beside a tablet's sidebar the title needs the room: these live in ⋯ too */
    @container thread-header (max-width: 40rem) { > [data-roomy] { display: none; } }
`

// Fixed-size icon pill: the name lives in aria-label, the hint in a native title
// tooltip (the browser's hover delay keeps it out of the way of regulars).
// Not $icon: the report pill grows to fit its "Outdated" badge.
const Pill = styled( Button )`
    ${ ( { $danger } ) => $danger && `color: var(--danger); svg { color: var(--danger); }` }
    ${ ( { $tone } ) => $tone && `color: ${ $tone }; svg { color: ${ $tone }; }` }
    gap: 0;
    min-width: 2rem;
    padding: 0 calc(0.5rem - 1px);
`

// The note icon turns post-it yellow once the thread has a note
const NotePill = styled( Pill )`
    ${ ( { $lit } ) => $lit && `
        background: var(--note);
        color: var(--note-text);
        svg { color: var(--note-text); }
        &:hover:not(:disabled) { background: color-mix(in srgb, var(--note-text) 12%, var(--note)); }
    ` }
`

/**
 * Header shortcut to the note to self: opens the editor (new or existing).
 * @param {Object} props
 * @param {boolean} props.has_note - The thread has a note (icon lit)
 * @param {Function} props.open - Opens the editor
 */
function NoteButton( { has_note, open } ) {
    const label = has_note ? `Edit note (n)` : `Add note (n)`
    return <NotePill $bare $lit={ has_note } aria-label={ label } onClick={ open } title={ label } type="button"><StickyNote aria-hidden="true" strokeWidth={ 1.5 } /></NotePill>
}

const Back = styled( Link )`
    align-items: center;
    border-radius: 999px;
    color: var(--primary);
    display: inline-flex;
    flex-shrink: 0;
    height: 2.75rem;
    justify-content: center;
    margin-left: -0.75rem;
    width: 2.75rem;

    svg { height: 1.5rem; width: 1.5rem; }
`

// Slim header line: agent · model, repo, state
const Meta = styled.div`
    align-items: center;
    color: var(--muted);
    display: flex;
    flex-wrap: wrap;
    font-size: 0.8125rem;
    gap: 0.25rem 0.5rem;

    > span { align-items: center; display: inline-flex; gap: 0.3rem; min-width: 0; }
    > span + span::before { background: var(--border); border-radius: 999px; content: ''; height: 0.1875rem; margin-right: 0.2rem; opacity: 0.6; width: 0.1875rem; }
    /* Phones wrap this line: a dot would start the next one */
    @media (max-width: 47.99rem) { gap: 0.25rem 0.75rem; > span + span::before { content: none; } }
    svg { flex-shrink: 0; height: 0.875rem; width: 0.875rem; }
`

// Reasoning effort beside the model: a quiet mono chip, e.g. `xhigh`
const Effort = styled.code`
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: 0.25rem;
    color: var(--muted);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.6875rem;
    line-height: 1.4;
    padding: 0 0.3125rem;
`

// Info popover: the facts the slim header leaves out
const Facts = styled.dl`
    display: grid;
    font-size: 0.8125rem;
    gap: 0.375rem 0.625rem;
    grid-template-columns: auto minmax(0, 1fr);
    margin: 0;

    dt { align-items: center; color: var(--muted); display: inline-flex; gap: 0.375rem; }
    dt svg { height: 0.875rem; width: 0.875rem; }
    dd { margin: 0; min-width: 0; overflow-wrap: anywhere; }
    dd:has(> span) { display: flex; flex-wrap: wrap; gap: 0.25rem; }
`

// Thread info's diagnostics: why it sits where it does, recent tool calls
const Diagnose = styled.div`
    border-top: 1px solid var(--line);
    display: grid;
    gap: 0.5rem;
    padding-top: 0.75rem;

    h3 { color: var(--muted); font-family: 'Nunito Variable', system-ui, sans-serif; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.04em; margin: 0; text-transform: uppercase; }
    ol { display: grid; font-size: 0.8125rem; gap: 0.375rem; list-style: none; margin: 0; padding: 0; }
    code { background: var(--soft); border-radius: 0.25rem; padding: 0 0.25rem; }
    li span { color: var(--muted); }
`

// The bottom fades out under the composer, so cut-off content reads as scrollable
const FADE = `1.5rem`
const Scroll = styled.div`
    grid-area: 2 / 1;
    mask-image: linear-gradient(to bottom, black calc(100% - ${ FADE }), transparent);
    min-height: 0;
    overflow-y: auto;
    position: relative;

    /* Phones: landing on something puts it below the header, not under it */
    @media (max-width: 47.99rem) { scroll-padding-top: var(--header); }

    /* Pinned to the bottom, the last card (the live one's working line, its halo) ends clear of the fade */
    > div { padding-bottom: calc(${ FADE } + 1.25rem); }
    @media (max-width: 47.99rem) { > div { padding-bottom: calc(${ FADE } + 0.5rem); } }
`

// The where-we're-at modal's footer: when it was rebuilt, Refresh, and the way to the report
const WhereFoot = styled.footer`
    align-items: center;
    border-top: 1px solid var(--line);
    color: var(--muted);
    display: flex;
    font-size: 0.75rem;
    gap: 0.5rem;
    margin: 0 -1.25rem -1.25rem;
    padding: 0.5rem 0.75rem 0.5rem 1.25rem;

    > p { flex: 1; margin: 0; }
`

// The report's pill rides on its header icon, so "Outdated" shows without opening it
// Artifacts pill: icon + how many this thread published
const Counted = styled.span`
    align-items: center;
    display: inline-flex;
    gap: 0.25rem;

    > b { font-size: 0.8125rem; font-variant-numeric: tabular-nums; font-weight: 600; }
`

const ReportIcon = styled.span`
    display: inline-flex;
    position: relative;
    > span { margin-left: 0.375rem; }
`

const Body = styled.div`
    display: grid;
    gap: 1rem;
    grid-template-columns: minmax(0, 1fr);
    margin: 0 auto;
    max-width: min(var(--reading-width, 54rem), 100% - var(--reading-gutter, 0rem));
    padding: 1rem 1rem 2rem;
    @media (max-width: 47.99rem) { padding-top: calc(var(--header) + 1rem); }
`

const Card = styled.section`
    background: var(--surface);
    border: 1px solid var(--line);
    border-radius: 0.75rem;
    display: grid;
    gap: 0.75rem;
    grid-template-columns: minmax(0, 1fr);
    padding: 0.875rem 1rem 1rem;

    > h2 { color: var(--muted); font-family: 'Nunito Variable', system-ui, sans-serif; font-size: 0.75rem; font-weight: 700; letter-spacing: 0.04em; margin: 0; text-transform: uppercase; }
    > p { margin: 0; max-width: 65ch; }
    ${ edge_to_edge }
`

const Ask = styled( Card )`
    background: color-mix(in srgb, var(--accent) 10%, var(--surface));
    border-color: color-mix(in srgb, var(--accent) 45%, var(--line));

    > div:first-child { align-items: flex-start; display: flex; gap: 0.5rem; }
    > div:first-child svg { color: var(--primary); flex-shrink: 0; height: 1.25rem; margin-top: 0.125rem; width: 1.25rem; }
    > div:first-child p { margin: 0; white-space: pre-wrap; }
    > div:first-child small { color: var(--muted); display: block; font-size: 0.75rem; }
    > div:last-child { display: flex; flex-wrap: wrap; gap: 0.5rem; }
`

const QuestionCard = styled( Card )`
    background: color-mix(in srgb, var(--warning) 8%, var(--surface));
    border-color: color-mix(in srgb, var(--warning) 45%, var(--line));
    gap: 0.75rem;

    > header { align-items: flex-start; display: flex; gap: 0.5rem; }
    > header svg { color: var(--warning-text); flex-shrink: 0; height: 1.25rem; margin-top: 0.125rem; width: 1.25rem; }
    > header small { color: var(--muted); display: block; font-size: 0.75rem; }
    > header p { font-weight: 600; margin: 0; white-space: pre-wrap; }
    > footer { display: flex; flex-wrap: wrap; gap: 0.5rem; }
`

const Tabs = styled.ol`
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    list-style: none;
    margin: 0;
    padding: 0;

    li { border: 1px solid var(--line); border-radius: 999px; color: var(--muted); font-size: 0.75rem; padding: 0.05rem 0.5rem; }
    li[data-done='true'] { color: var(--text); }
`

const Choices = styled.div`
    display: grid;
    gap: 0.375rem;

    button {
        align-items: flex-start;
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        color: var(--text);
        cursor: pointer;
        display: grid;
        font: inherit;
        gap: 0 0.625rem;
        grid-template-columns: 1.5rem minmax(0, 1fr);
        padding: 0.5rem 0.75rem;
        text-align: left;
        transition: background 160ms ease, border-color 160ms ease;
    }
    button:hover:not(:disabled) { background: var(--hover); border-color: var(--accent); }
    button:disabled { cursor: progress; opacity: 0.6; }
    button[aria-pressed='true'], button[data-sent='true'] { border-color: var(--accent); }
    button[data-sent='true'] { background: color-mix(in srgb, var(--accent) 10%, var(--surface)); opacity: 1; }
    kbd { align-items: center; background: var(--soft); border-radius: 0.25rem; display: inline-flex; font-family: ui-monospace, monospace; font-size: 0.75rem; height: 1.5rem; justify-content: center; width: 1.5rem; }
    button[aria-pressed='true'] kbd { background: var(--primary); color: var(--on-primary); }
    span { display: grid; }
    small { color: var(--muted); font-size: 0.8125rem; }
`

const Context = styled.pre`
    background: var(--code-bg);
    border-radius: 0.5rem;
    color: var(--code-text);
    font-family: ui-monospace, SFMono-Regular, Menlo, monospace;
    font-size: 0.75rem;
    line-height: 1.45;
    margin: 0;
    overflow-x: auto;
    padding: 0.5rem 0.75rem;
    white-space: pre;
`

const Status = styled.span`
    align-self: center;
    color: ${ ( { $warn } ) => $warn ? `var(--warning-text)` : `var(--muted)` };
    font-size: 0.8125rem;
`

const Dock = styled.div`
    background: linear-gradient(transparent, var(--background) 0.75rem);
    /* Over the header: the / menu reaches up to it on a small screen */
    position: relative;
    z-index: 3;
    grid-row: 3;
    margin: 0 auto;
    max-width: min(var(--reading-width, 54rem), 100% - var(--reading-gutter, 0rem));
    padding: 0.5rem 1rem max(0.75rem, env(safe-area-inset-bottom));
    width: 100%;
    @media (max-width: 47.99rem) { padding: 0.375rem 0.5rem max(0.5rem, var(--below, env(safe-area-inset-bottom))); }

    /* Phones: with the keyboard up an open queue gives way first, then the box's own files and text: Send stays in view */
    @media (max-width: 47.99rem) {
        display: flex;
        flex-direction: column;
        max-height: calc(var(--screen, 100dvh) - 2.75rem);

        > form { min-height: 0; }
        > [data-queue]:not([hidden]) { display: flex; flex-direction: column; flex-shrink: 1000; min-height: 0; }
        > [data-queue] > * { min-height: 0; }
    }
`


const BLOCKED = {
    auth: `Logged out on the host. Re-login there (babysit auth), then restart.`,
    limit: `Usage limit hit. Move it to another account from the ⋯ menu, or wait for the reset.`,
    dialog: `A dialog is waiting on screen. Open the terminal from the ⋯ menu to answer it.`,
    continuation: `A continuation is pending; recover it on the host.`,
}

// A sent answer locks the buttons until the pane moves on (or a few ticks pass)
const ANSWER_LOCK_MS = 5_000

/**
 * The numbered-choice dialog on the agent's pane, answerable with a click.
 * Each option presses the keys the host parsed for it (a digit; digit + Enter
 * on Claude's preview questions; Enter / Escape on OpenCode's Confirm tab):
 * single choice submits, multi choice toggles and always offers the way on;
 * free-text rows open the terminal, and a focused text field locks the
 * buttons. Each answer carries the question's fingerprint, so a pane that
 * moved on refuses it.
 */
function Question( { session } ) {
    const { question } = session
    const { fingerprint } = question
    // { key, fingerprint, stale }: what was tapped, for which dialog
    const [ sent, set_sent ] = useState( null )
    // Only a host fingerprint lets the monitor refuse a stale answer
    const answerable = can( session, `typing` ) && Boolean( fingerprint )
    const waiting = sent && sent.fingerprint === fingerprint && !sent.stale
    // A multi-select toggle keeps the fingerprint; checkmarks moving is the answer landing
    const marks = question.options.map( option => option.checked ).join()

    useEffect( () => {
        if( !sent ) return
        if( sent.fingerprint !== fingerprint || sent.marks !== marks ) return set_sent( null )
        if( sent.stale ) return
        const timer = setTimeout( () => set_sent( { ...sent, stale: true } ), ANSWER_LOCK_MS )
        return () => clearTimeout( timer )
    }, [ sent, fingerprint, marks ] )

    const terminal = typing => set_ui( { terminal: session.session_id, typing } )
    // `key` names what was tapped (an option's digit, or `next`); `keys` is what the pane gets
    const press = ( key, keys, then ) => {
        set_sent( { key, fingerprint, marks } )
        // Answering ends a snooze, but only once the keys really landed
        answer_question( session, keys, fingerprint ).then( sent => sent && unsnooze( session.thread_id ) )
        then?.()
    }

    // A focused text field takes digits as text: the buttons wait, the terminal answers
    const { editing } = question
    const advance = next_keys( question )
    const locked = !answerable || waiting || editing

    return <QuestionCard aria-label="Question from the agent" role="group">
        <header>
            <ListChecks aria-hidden="true" strokeWidth={ 1.5 } />
            <div>
                <small>{ editing ? `Typing an answer` : question.review ? `Review before submitting` : question.multi ? `Pick any, then continue` : `Waiting on your answer` }</small>
                <p>{ question.text || `The agent is asking you to choose` }</p>
            </div>
        </header>
        { question.context.length > 0 && <Context aria-label="What it is asking about">{ question.truncated ? `…\n` : `` }{ question.context.join( `\n` ) }</Context> }
        { question.tabs.length > 1 && <Tabs aria-label="Questions">
            { question.tabs.map( ( tab, index ) => <li data-done={ tab.done && !tab.submit } key={ index }>{ tab.done && !tab.submit && <Check aria-hidden="true" size={ 12 } strokeWidth={ 2 } /> } { tab.label }</li> ) }
        </Tabs> }
        { !answerable && <Notice>This session runs an older monitor. Answer in the terminal, or restart the session to answer here.</Notice> }
        { answerable && editing && <Notice>The agent is waiting for your typed answer. Finish it in the terminal; a pressed number would land in the text.</Notice> }
        <Choices>
            { question.options.map( option => <button
                aria-pressed={ question.multi && option.checked !== null ? option.checked : undefined }
                data-sent={ waiting && sent.key === option.key }
                disabled={ locked }
                key={ option.key }
                // Free text: open the terminal to read, not live, so no typed key outruns the selection
                onClick={ () => press( option.key, option.keys, option.free_text ? () => terminal( false ) : null ) }
                type="button"
            >
                <kbd>{ option.checked ? <Check aria-hidden="true" size={ 14 } strokeWidth={ 2 } /> : key_label( option ) }</kbd>
                <span>{ option.label }{ ( option.recommended || option.description ) && <small>{ option_hint( option ) }</small> }</span>
            </button> ) }
        </Choices>
        <footer>
            { /* Toggles never submit: a multi-select always offers the way on */ }
            { advance && <Button disabled={ locked } onClick={ () => press( `next`, advance ) } type="button"><ArrowRight aria-hidden="true" strokeWidth={ 1.5 } />{ next_label( question ) }</Button> }
            <Button $quiet onClick={ () => terminal( answerable ) } type="button"><SquareTerminal aria-hidden="true" strokeWidth={ 1.5 } />{ question.truncated ? `Open terminal for the full text` : editing ? `Type in the terminal` : `Open terminal` }</Button>
            { waiting && <Status role="status">Sent, waiting for the agent…</Status> }
            { sent?.stale && <Status $warn role="status">No change yet. It may have refused a changed question; check the terminal.</Status> }
        </footer>
    </QuestionCard>
}

const empty = value => value === null || value === `` || Array.isArray( value ) && !value.length

/**
 * Summary (fresh state, every second) over detail (queue items, plan, reply,
 * terminal; refetched per revision). Empty summary fields fall back to detail.
 */
const merge_session = ( summary, detail ) => {
    if( !detail ) return summary
    const merged = Object.fromEntries( Object.entries( summary ).map( ( [ key, value ] ) => [ key, empty( value ) && !empty( detail[ key ] ) ? detail[ key ] : value ] ) )
    return { ...merged, queue: detail.queue.detailed ? detail.queue : summary.queue }
}

/** The pencil: beside the name, or first of the icons on phones. */
const RenameButton = ( { thread_id } ) => {

    // Pressing the pencil while editing ends the edit (blur saves): that same tap must not start it again
    const ends_edit = useRef( false )
    const press = () => {
        ends_edit.current = get_state().ui.rename === thread_id
    }
    const start = event => {
        // detail 0: Enter or Space, no press came before it
        if( event.detail && ends_edit.current ) return
        set_ui( { rename: thread_id } )
    }

    return <Button $bare $icon aria-label="Rename thread" onClick={ start } onPointerDown={ press } title="Rename thread" type="button"><Pencil aria-hidden="true" strokeWidth={ 1.5 } /></Button>

}

/**
 * Header name: click the pencil (or ⋯ → Rename) to edit, Enter saves.
 * @param {Object} props
 * @param {string} props.thread_id - Thread it names
 * @param {string} props.heading - Name shown
 * @param {Function} [props.fold] - Phones: a tap on the name closes the header, and the pencil sits with the icons
 */
function Name( { thread_id, heading, fold } ) {
    const editing = use_store( state => state.ui.rename === thread_id )
    const [ value, set_value ] = useState( heading )

    useEffect( () => {
        if( editing ) set_value( heading )
    }, [ editing ] )

    // Enter, Escape and the blur that follows unmounting all end the edit:
    // only the first one counts, so Escape cancels and Enter saves once
    const done_ref = useRef( false )
    useEffect( () => {
        if( editing ) done_ref.current = false
    }, [ editing ] )

    const stop = () => {
        done_ref.current = true
        set_ui( { rename: null } )
    }
    const save = event => {
        event.preventDefault()
        if( done_ref.current ) return
        if( value.trim() && value.trim() !== heading ) rename( thread_id, value.trim() )
        stop()
    }
    const cancel = event => {
        if( event.key !== `Escape` ) return
        event.preventDefault()
        stop()
    }

    // Blur saves: an update reload would submit a half-typed name, so updates wait
    if( editing ) return <form data-unsaved onSubmit={ save }>
        <input aria-label="Thread name" autoFocus maxLength={ 80 } onBlur={ save } onChange={ event => set_value( event.target.value ) } onKeyDown={ cancel } value={ value } />
    </form>

    return <>
        <h1 title={ heading }>{ fold
            ? <Toggle aria-expanded aria-label={ `${ heading }: hide the full header` } onClick={ fold } type="button"><span>{ heading }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></Toggle>
            : heading }</h1>
        { !fold && <RenameButton thread_id={ thread_id } /> }
    </>
}


/**
 * What counts as real progress, as one comparable string: the plan's done
 * count and active step, the last finished turn, and needing you or being
 * stuck. Heartbeats, tool calls and your own messages leave it alone.
 * @param {Object|null} session - Merged live session
 * @param {Object|null} doc - Thread document
 * @param {Object|null} row - Triage row
 * @returns {string} Fingerprint
 */
const EMPTY_ENTRIES = []
const EMPTY_QUEUE = { paused: false, items: [] }

const progress_of = ( session, doc, row ) => {
    const plan = session?.plan?.length ? session.plan : doc?.plan || []
    const done = plan.filter( step => step.status === `done` ).length
    const active = plan.findIndex( step => step.status === `active` )
    const turn = ( doc?.entries || EMPTY_ENTRIES ).findLast( entry => entry.kind === `reply` || entry.kind === `tldr` )
    return [ done, active, turn?.id || session?.last_message || ``, row?.needs || ``, session?.status || `` ].join( `|` )
}

/**
 * One thread as a conversation: header (Where we're at and Side chat open as modals),
 * asks, then the stream (oldest at the top, latest reply right above the
 * composer). The queue is a chip in the composer row that opens the list.
 * Works for live threads and, read-mostly, for closed ones from history
 * (Resume instead of Send).
 * @param {Object} props
 * @param {string} props.thread_id - Thread to show
 */
export function ThreadView( { thread_id } ) {

    const desktop = use_desktop()
    const reading = use_reading_width()
    const navigate = useNavigate()
    const model = use_model()
    // A launch still on its way has no session to show yet
    const row = model.rows.find( candidate => candidate.thread_id === thread_id && !candidate.pending )
    const closed = !row && model.history.find( thread => thread.thread_id === thread_id )
    const summary_session = row?.session || null
    const session_id = summary_session?.session_id
    use_leave_closed( thread_id, summary_session, closed )
    const detail = use_store( state => session_id ? state.details[ session_id ] : null )
    const thread = use_store( state => state.threads[ thread_id ] )
    const answer_id = use_store( state => state.ui.answer?.thread_id === thread_id ? state.ui.answer.ask_id : null )
    const composer_ref = useRef( null )
    // After an update reload: where this transcript was being read (scrollTop: new
    // replies land below, so the top offset stays put), held until reached or touched
    const [ resume_at ] = useState( () => take_resume_scroll( thread_id ) )
    const resuming_ref = useRef( resume_at !== null )
    // Follow new messages while you are at the bottom, as a messenger does
    const stick_ref = useRef( resume_at === null )
    // Where we're at (⋯ menu) / Side chat (header icon) open as modals, one at a time.
    // Per thread and kept across an update reload (use_draft), like Thread info and the queue
    const [ modal, set_modal ] = use_draft( `modal:${ thread_id }`, null )
    // The side chat modal's gear: edit the prompt instead of reading the chat
    const [ prompt_open, set_prompt_open ] = use_draft( `report-prompt-open:${ thread_id }`, false )
    // Thread info (name, account, uptime, tokens, tags): ⋯ → Thread info…
    const [ info, set_info ] = use_draft( `info:${ thread_id }`, false )
    const [ queue_open, set_queue_open ] = use_draft( `queue:${ thread_id }`, false )
    // A row's loop countdown was clicked: open this thread on its queue
    const queue_asked = use_store( state => state.ui.queue_for === thread_id )
    useEffect( () => {
        if( !queue_asked ) return
        set_queue_open( true )
        set_ui( { queue_for: null } )
    }, [ queue_asked ] )

    useEffect( () => watch_thread( thread_id ), [ thread_id ] )
    useEffect( () => session_id ? watch_session( session_id ) : undefined, [ session_id ] )
    useEffect( () => set_ui( { cursor: thread_id } ), [ thread_id ] )
    // Opening a woken snooze retires its "Snooze ended" reminder (also when it wakes while open)
    // Closed threads have no row but keep their snooze: read prefs for those
    const woke = row ? row.needs === `woke` : snooze_state( model.prefs, thread_id ) === `woke`
    // Seen means on screen: a background tab left on this thread must not retire the reminder
    useEffect( () => {
        if( !woke ) return
        const seen = () => document.visibilityState === `visible` && clear_woke( thread_id )
        seen()
        document.addEventListener( `visibilitychange`, seen )
        return () => document.removeEventListener( `visibilitychange`, seen )
    }, [ thread_id, woke ] )
    // Every report modal opens on the report; an unsaved prompt draft waits behind the gear
    const modal_ref = useRef( modal )
    useEffect( () => {
        if( modal_ref.current !== modal ) set_prompt_open( false )
        modal_ref.current = modal
    }, [ modal ] )

    const has_status = use_store( state => Boolean( state.snapshot?.status ) )
    // The detail has the queue items, plan and last reply; the summary is fresher for state
    const detail_session = detail?.session || null
    const session = useMemo( () => summary_session && merge_session( summary_session, detail_session ), [ summary_session, detail_session ] )
    const clear_answer = useCallback( () => set_ui( { answer: null } ), [] )
    // Side chat: kept while the modal is closed, outdated once the thread
    // makes real progress (a plan step, a finished turn, needing you or getting stuck)
    // A saved prompt change counts too (on monitors that read it): Outdated offers a report with the new prompt
    const prompt_mark = can( session, `report_prompt` ) ? effective_report_prompt( model.prefs.report_prompt ) : ``
    const report = use_report( session, progress_of( session, thread?.doc, row ), prompt_mark )
    // Manual "where we're at" refresh; the stamp moves when a new summary lands
    const where_stamp = `${ ( session?.where || thread?.doc?.where )?.at || session?.summary_at || `` }|${ session?.summary || `` }`
    const refresh = use_where_refresh( session, where_stamp, detail?.pending )
    const doc = thread?.doc
    // Only the newest entries are here: how to get the rest
    const partial = doc?.partial === true
    const older = useMemo( () => partial ? () => load_older( thread_id ) : null, [ partial, thread_id ] )
    // Thread info lists the tool calls, which come with the whole document
    useEffect( () => {
        if( info ) older?.()
    }, [ info, older ] )
    const asks = model.asks.filter( ask => ask.thread_id === thread_id && ask.status === `open` )
    const answer = asks.find( ask => ask.id === answer_id ) || null
    // Asks shown as cards below the stream drop their "Asked:" line from it. One Set per
    // change of ids, not per render: the timeline's grouping memo is keyed on it
    const ask_ids = asks.map( ask => ask.id ).join( `\n` )
    const hidden_asks = useMemo( () => new Set( ask_ids ? ask_ids.split( `\n` ) : [] ), [ ask_ids ] )

    // Text sends from this page, with the server's delivery status
    const pending_entries = detail?.pending || EMPTY_ENTRIES
    // and before it has any, straight from the tap
    const sent_tick = use_store( state => state.sent_tick )
    const sends = useMemo( () => [
        ...pending_entries.filter( entry => sent_send( entry.request_id ) ).map( entry => ( { ...sent_send( entry.request_id ), ...entry } ) ),
        ...unheard_sends( session_id ).filter( ( { request_id } ) => !pending_entries.some( entry => entry.request_id === request_id ) ),
    ], [ pending_entries, session_id, sent_tick ] )
    // ↑/↓ recall in the composer: what you said here (journal + sends not echoed yet); the composer orders them
    const doc_entries = doc?.entries || EMPTY_ENTRIES
    const history = useMemo( () => [ ...doc_entries.filter( entry => entry.kind === `user` ).map( entry => ( { ...entry, text: spoken_words( read_images( entry.text ).text ) } ) ), ...sends ], [ doc_entries, sends ] )
    // Poll while a recent send has no final status yet (status changes move no revision)
    const settled = new Set( sends.filter( entry => !sending( entry ) ).map( entry => entry.request_id ) )
    const unsettled = Boolean( session_id ) && recent_sends( session_id ).some( request_id => !settled.has( request_id ) )
    useEffect( () => {
        if( !unsettled || !session_id ) return
        const timer = setInterval( () => refresh_detail( session_id ), 1_500 )
        return () => clearInterval( timer )
    }, [ unsettled, session_id ] )

    const respond = ask => {
        set_ui( { answer: { thread_id, ask_id: ask.id } } )
        setTimeout( () => composer_ref.current?.focus(), 0 )
    }
    const dismiss = ask => host( `ask`, { ask_id: ask.id, op: `dismiss` }, `Dismiss note` ).catch( error => toast( error.message, { error: true } ) )

    // A failed send leaves the stream when dropped, or is sent again as a new request
    const resending = useRef( new Set() )
    const drop = useCallback( send => {
        drop_send( send.request_id )
    }, [] )
    const session_ref = useRef( session )
    session_ref.current = session
    const resend = useCallback( send => {
        const current_session = session_ref.current
        if( !current_session?.live ) return toast( `This thread is closed. Resume it to send.`, { error: true } )

        // The first try used the uploads up, and the text alone would point at files that aren't there
        if( send.files ) return toast( `Attach the ${ send.files === 1 ? `file` : `files` } again to resend this message.`, { error: true } )

        // One replacement per failed send: a second click while the first is in flight is ignored
        if( resending.current.has( send.request_id ) ) return
        resending.current.add( send.request_id )
        const operation = message_op( current_session, send.text, [] )
        operation.body.request_id = new_request_id()
        remember_send( operation.body.request_id, send.text, current_session.session_id )
        // The failed bubble stays until the replacement is in, so a failed resend loses nothing
        submit( operation, { label: `Resend` } )
            .then( () => {
                drop( send )
                unsnooze( current_session.thread_id )
                return refresh_detail( current_session.session_id )
            } )
            .catch( error => {
                forget_send( operation.body.request_id )
                toast( `Resend: ${ error.message }`, { error: true } )
            } )
            .finally( () => resending.current.delete( send.request_id ) )
    }, [ drop ] )


    const entries = thread?.doc?.entries

    // Land at the latest reply and keep following while you are at the bottom:
    // any resize of the pane or its content re-pins. Opening an entry is
    // reading back, so it stops following until you scroll down again.
    const working = summary_session?.activity === `running`
    const [ scroll_element, set_scroll_element ] = useState( null )
    // The column scrolls too on the smallest screens: each thread opens with its header in view
    const column = useRef( null )
    useLayoutEffect( () => {
        if( column.current ) column.current.scrollTop = 0
    }, [ thread_id ] )

    // Phones: the header is one line until its name is tapped. Another tap on the name, or
    // touching the conversation or the message box, closes it again
    const [ opened, set_opened ] = useState( false )
    const header = useRef( null )
    // The message box: `open`, `full` (covers the thread), or null at rest
    const [ typing, set_typing ] = useState( () => !desktop && kept( `writing:${ thread_id }` ) ? `full` : null )
    const writing = typing === `full`
    // Editing the name or the note happens in the full header
    const header_field = use_store( state => state.ui.rename === thread_id || state.ui.note_edit === thread_id )
    const slim_header = !desktop && !opened && !header_field
    // The name that was tapped is gone: keyboard and screen readers go on from what replaced it
    const open_header = () => {
        set_opened( true )
        requestAnimationFrame( () => header.current?.focus( { preventScroll: true } ) )
    }
    const fold_header = () => {
        set_opened( false )
        requestAnimationFrame( () => column.current?.querySelector( `[data-slim] h1 button` )?.focus( { preventScroll: true } ) )
    }
    const close_header = () => set_opened( false )
    const typing_changed = useCallback( now => {
        set_typing( now )
        if( now ) set_opened( false )
    }, [] )
    // It stays open after that: closing with the edit would take away the button whose tap ended it
    useEffect( () => {
        if( header_field ) set_opened( true )
    }, [ header_field ] )
    // What arrived behind the full screen counts as read only once it shows (use_unseen)
    useEffect( () => {
        if( !writing ) window.dispatchEvent( new Event( `resize` ) )
    }, [ writing ] )

    const last_top_ref = useRef( 0 )
    const pin = () => {
        if( !scroll_element ) return
        // Back where they were reading, refined as the timeline loads until it fits
        if( resuming_ref.current ) {
            scroll_element.scrollTop = resume_at
            if( Math.abs( scroll_element.scrollTop - resume_at ) <= 1 ) resuming_ref.current = false
        } else if( stick_ref.current ) scroll_element.scrollTop = scroll_element.scrollHeight
    }
    // The full screen takes the box out of the dock, so the stream grew and may have moved:
    // back to the latest reply, or to the spot being read (`follow` left that alone)
    useLayoutEffect( () => {
        if( !writing || !scroll_element ) return
        return () => {
            if( stick_ref.current ) pin()
            else scroll_element.scrollTop = last_top_ref.current
        }
    }, [ writing, scroll_element ] )
    // The person's own scroll or tap ends that hold
    const let_go = () => resuming_ref.current = false
    // Your own send always brings you back to the bottom, as in a messenger
    const sends_ref = useRef( sends.length )
    useLayoutEffect( () => {
        if( sends.length > sends_ref.current ) {
            stick_ref.current = true
            resuming_ref.current = false
        }
        sends_ref.current = sends.length
    }, [ sends.length ] )
    useLayoutEffect( pin, [ scroll_element, entries?.length, sends.length, working ] )
    // An update reload asks where this transcript is read right then (null while following the latest reply)
    useEffect( () => scroll_element ? remember_scroll( thread_id, () => stick_ref.current ? null : scroll_element.scrollTop ) : undefined, [ scroll_element, thread_id ] )
    useEffect( () => {
        if( !scroll_element ) return
        const observer = new ResizeObserver( pin )
        observer.observe( scroll_element )
        if( scroll_element.firstElementChild ) observer.observe( scroll_element.firstElementChild )
        return () => observer.disconnect()
    }, [ scroll_element ] )
    // Scroll events land a frame late, after content may have grown: only a
    // move up lets go, reaching the bottom again picks it back up
    const follow = () => {
        // Behind the full screen only the layout moves it
        if( writing ) return
        const { scrollTop, scrollHeight, clientHeight } = scroll_element
        if( resuming_ref.current ) stick_ref.current = false
        else if( scrollHeight - scrollTop - clientHeight < 96 ) stick_ref.current = true
        else if( scrollTop < last_top_ref.current - 1 ) stick_ref.current = false
        last_top_ref.current = scrollTop
    }
    // Opening an entry is reading back: stop following until you scroll down again
    const release_follow = event => {
        if( event.target.closest( `[aria-expanded]` ) ) stick_ref.current = false
    }
    // The timeline landed you on its "New since you left" divider, or on a search hit: stay there.
    // A search hit also wins over the reading position an update reload is restoring
    const hold_follow = useCallback( ( { seek = false } = {} ) => {
        stick_ref.current = false
        if( !seek ) return
        resuming_ref.current = false
        // The hit lands below the small header; the open one would cover it
        set_opened( false )
    }, [] )
    const end_search = useCallback( () => set_modal( null ), [ set_modal ] )
    // The "N new" jump pill renders here, right above the composer
    const [ jump_slot, set_jump_slot ] = useState( null )

    // No live session: the dispatcher-published host queue of the dormant thread
    const queue = session ? session.queue : doc?.queue || EMPTY_QUEUE
    // A dormant thread's queue is known once its document loaded (an update reload must not close an open panel early)
    const queue_known = session ? session.queue.detailed || !session.capabilities.includes( `queue` ) : Boolean( doc )
    const queued = queue_known && waiting_items( queue ).length > 0
    // An emptied queue closes its panel, so the next queued item doesn't pop it open again
    useEffect( () => {
        if( queue_open && queue_known && !queued ) set_queue_open( false )
    }, [ queue_open, queue_known, queued, set_queue_open ] )

    const agent = session?.agent || closed?.agent
    const repo_key = session?.repo_key || closed?.repo_key
    const picture = use_picture( repo_key )
    const isolated = session ? session.modifiers.includes( `ignore-host-agents-md` ) : closed?.isolated === true
    const sandbox = session ? session.modifiers.includes( `sandbox` ) : closed?.sandbox === true
    // The composer is memoized: same list object until the host or the thread changes
    const skills = useMemo( () => skills_for( model.fleet, { agent, repo_key, isolated, sandbox } ), [ model.fleet?.skills, agent, repo_key, isolated, sandbox ] )
    const agent_name = AGENT_NAMES[ agent ] || agent || `The agent`
    const plan = session?.plan?.length ? session.plan : doc?.plan || EMPTY_ENTRIES
    // The running turn's card: plan step and elapsed time (memoized before early returns so Timeline's React.memo stays effective)
    const active_index = plan.findIndex( step => step.status === `active` )
    const active_text = active_index >= 0 ? plan[ active_index ].text : null
    const live_started_at = working ? turn_start( doc_entries ) || session?.last_activity_at || null : null
    const live_session_id = working && session?.live ? session.session_id : null
    const live_typing = working && Boolean( session?.live ) && can( session, `typing` )
    const live = useMemo( () => working ? {
        agent: agent_name,
        step: active_index >= 0 ? { index: active_index + 1, total: plan.length, text: active_text } : null,
        started_at: live_started_at,
        session_id: live_session_id,
        typing: live_typing,
    } : null, [ working, agent_name, active_index, plan.length, active_text, live_started_at, live_session_id, live_typing ] )
    const muted_patterns = useMemo( () => effective_muted( model.prefs, model.fleet ), [ model.prefs, model.fleet ] )
    // From the full screen it always shows: an open list was only covered
    const toggle_queue = useCallback( () => set_queue_open( open => writing || !open ), [ set_queue_open, writing ] )
    const queue_chip = useMemo( () => queue_known && <QueueChip open={ queue_open && queued && !writing } queue={ queue } session={ session } toggle={ toggle_queue } />, [ queue_known, queue_open, queued, queue, session, toggle_queue, writing ] )

    if( !row && !closed && !doc ) {
        // Wait for live session status before concluding a thread is missing (eager fleet may arrive first)
        if( thread?.error || has_status && ( model.rows.length || model.history.length ) ) return <Body>
            { !desktop && <Back aria-label="Back to threads" to="/threads"><ChevronLeft aria-hidden="true" strokeWidth={ 1.5 } /></Back> }
            <Notice $error role="alert">This thread is not live and not in history. It may have been closed long ago.</Notice>
        </Body>
        return <Body aria-busy="true"><Skeleton $height="5rem" /><Skeleton $height="8rem" /><Skeleton $height="12rem" /></Body>
    }

    const name = row?.name || closed?.name || doc?.name || thread_id
    const heading = display_name( name, session?.title )
    // The live session is the freshest (a refresh lands there first), then the thread doc
    const summary = session?.summary || doc?.summary || closed?.summary || ``
    // Its stamp follows the same source as the plan itself
    const plan_at = session?.plan?.length ? session.plan_at : doc?.plan_at ?? null
    const last_reply = session?.last_message || doc_entries.findLast( entry => entry.kind === `reply` )?.text || ``
    const cost = model.cost[ thread_id ]
    // Safe to close?: the list row's verdict (a merged detail could hold an older one)
    const close_tone = close_look( summary_session )
    const stand_in = row || { thread_id, name, repo_key, pinned: model.prefs.pins.includes( thread_id ), labels: model.prefs.labels[ thread_id ] || [], session: null }
    const modes = session?.modifiers || []
    const muted = model.prefs.notify[ thread_id ] === `mute`
    const muted_mark = muted && <BellOff aria-label="Notifications muted" role="img" strokeWidth={ 1.5 } />
    const has_note = Boolean( note_of( model.prefs, thread_id ) )
    const unread = Boolean( session?.live && ( session.unread || row?.needs ) )
    const tools = doc?.tools || []
    // Merge-back: a colleague hands their clone over; the admin merges one handed over
    const { can_ready, can_merge } = merge_powers( model.me, model.fleet, session )
    // A live session's own `where` wins even when empty (a paragraph-only summary cleared it)
    const where = session ? session.where || null : doc?.where || null
    // Only a real summary time: thread activity is not a summary update
    const where_at = where?.at || session?.summary_at || null
    const can_report = Boolean( session?.live ) && can( session, `report` )
    const report_label = report.outdated ? `Side chat (outdated)` : `Side chat`
    const where_shown = Boolean( where || summary || plan.length || refresh.available )
    // What this thread published (pages, files): header pill + ⋯ item, on dispatchers that serve them
    const artifacts_shown = artifacts_on( model.fleet )
    const artifact_count = artifacts_shown ? model.artifacts.filter( artifact => artifact.thread_id === thread_id ).length : 0
    const open_artifacts = artifacts_shown ? () => set_ui( { artifacts: thread_id } ) : null
    // Opening asks nothing: the chat starts on an editable default question
    const open_report = () => set_modal( `report` )

    const back = !desktop && <Back aria-label="Back to threads" to="/threads"><ChevronLeft aria-hidden="true" strokeWidth={ 1.5 } /></Back>
    const state = row ? glyph_state( row ) : closed?.archived ? `archived` : `closed`
    const menu = <Popover button={ { title: `Thread actions` } } items={ () => thread_menu( stand_in, { navigate, in_thread: true, inline: false, info: () => set_info( true ), artifacts: artifact_count > 0 ? open_artifacts : null, where: where_shown ? () => set_modal( `where` ) : null, search: () => set_modal( `search` ), terminal: false } ) } label="Thread actions" nested />
    const accent = picture ? `var(--accent)` : AGENT_ACCENTS[ agent ] || `var(--line)`
    const portrait = picture && <RepoPicture moving={ is_working( row ) } picture={ picture } />

    // A report being written is polled by this page: updates wait for it to land
    return <Page data-tinted={ picture ? `` : undefined } data-unsaved={ report.status === `pending` || undefined } style={ picture ? { '--hue': picture.hue } : undefined }>
        { /* A custom width is a desktop thing: phones and narrow windows keep the default.
            Desktop keeps a gutter each side for the resize grips, clear of the scrollbar */ }
        <Column ref={ column } style={ { '--reading-width': `${ desktop ? reading.width : READING_WIDTH.initial }rem`, '--reading-gutter': desktop ? `3rem` : `0rem` } }>

            { /* Slim header: title, agent · model, repo, state; the rest under ⋯ → Thread info */ }
            <Header $accent={ accent } data-away={ slim_header || undefined } data-pictured={ picture ? `` : undefined } inert={ writing || slim_header } ref={ header } tabIndex={ -1 }>
                { desktop && portrait }
                <TitleRow>
                    { back }
                    { !desktop && portrait }
                    <Name fold={ desktop ? undefined : fold_header } heading={ heading } thread_id={ thread_id } />
                    { desktop && muted_mark }
                    <Actions>
                        { !desktop && <>{ muted_mark }<RenameButton thread_id={ thread_id } /></> }
                        { /* Phones: once a note exists its post-it's Edit does this, the title keeps the room */ }
                        { ( desktop || !has_note ) && <NoteButton has_note={ has_note } open={ () => get_state().ui.note_edit === thread_id ? document.querySelector( `textarea[data-note]` )?.focus() : set_ui( { note_edit: thread_id } ) } /> }
                        { /* Phones and narrow headers (data-roomy) keep the title readable: Search stays in ⋯ there */ }
                        { desktop && <Pill $bare data-roomy aria-label="Search thread" onClick={ () => set_modal( `search` ) } title="Search thread" type="button"><Search aria-hidden="true" strokeWidth={ 1.5 } /></Pill> }
                        { session?.live && <Pill $bare aria-label="Terminal" onClick={ () => set_ui( { terminal: session.session_id, typing: can( session, `typing` ) } ) } title="Terminal" type="button"><SquareTerminal aria-hidden="true" strokeWidth={ 1.5 } /></Pill> }
                        { can_report && <Pill $bare aria-label={ report_label } onClick={ open_report } title={ report_label } type="button">
                            <ReportIcon><BotMessageSquare aria-hidden="true" strokeWidth={ 1.5 } />{ report.outdated && <OutdatedPill aria-hidden="true" data-outdated>Outdated</OutdatedPill> }</ReportIcon>
                        </Pill> }
                        { /* The same: Artifacts stays in ⋯ there */ }
                        { artifact_count > 0 && desktop && <Pill $bare data-roomy aria-label={ `Artifacts (${ artifact_count })` } onClick={ open_artifacts } title="Artifacts" type="button">
                            <Counted><Files aria-hidden="true" strokeWidth={ 1.5 } /><b>{ artifact_count }</b></Counted>
                        </Pill> }
                        { can_ready && <Pill $bare aria-label="Ready to merge" aria-pressed={ session.ready_to_merge } onClick={ () => set_ready( session, !session.ready_to_merge ) } $tone={ session.ready_to_merge ? `var(--success)` : undefined } title={ session.ready_to_merge ? `Ready to merge: tap to take it back` : `Mark ready to merge` } type="button"><GitMerge aria-hidden="true" strokeWidth={ 1.5 } /></Pill> }
                        { can_merge && session.ready_to_merge && <Pill $bare aria-label="Merge branch" onClick={ () => merge_branch( session, row?.owner_name || undefined ) } $tone="var(--success)" title="Merge branch" type="button"><GitMerge aria-hidden="true" strokeWidth={ 1.5 } /></Pill> }
                        { unread && <Pill $bare aria-label="Mark read" onClick={ () => mark_read( session ) } title="Mark read" type="button"><MailOpen aria-hidden="true" strokeWidth={ 1.5 } /></Pill> }
                        { /* The same: Close stays in ⋯ there (Archive always does) */ }
                        { session?.live && desktop && <Pill $bare $danger={ !close_tone } $tone={ close_tone?.color } data-roomy aria-label="Close" data-close-check={ close_tone?.tone } onClick={ () => close( session, { verdict: true } ) } title={ close_title( close_tone ) } type="button"><Power aria-hidden="true" strokeWidth={ 1.5 } /></Pill> }
                        { /* One ⋯ at a time: the small header has its own while it shows */ }
                        { !slim_header && menu }
                    </Actions>
                </TitleRow>
                <Meta>
                    { /* "Claude Opus" + effort chip; both follow mid-session switches (summary refreshes every second) */ }
                    { agent && <span data-agent>{ [ AGENT_NAMES[ agent ] || agent, model_label( session?.model ) ].filter( Boolean ).join( ` ` ) }{ session?.effort && <Effort title="Reasoning effort">{ session.effort }</Effort> }</span> }
                    { ( session?.directory || closed?.directory ) && <span><Folder aria-hidden="true" strokeWidth={ 1.5 } />{ session?.directory || closed.directory }</span> }
                    <span><StatusGlyph labelled state={ state } /></span>
                    { row?.owner_name && <span><OwnerPill name={ row.owner_name } style={ { maxWidth: `9rem` } } /></span> }
                    { session?.ready_to_merge && <span><ReadyBadge /></span> }
                    { session?.close_when_safe && <span><ClosingBadge /></span> }
                </Meta>
                { /* Note to self: a post-it only you see, never sent to the agent */ }
                <NoteSticky key={ thread_id } thread_id={ thread_id } />
            </Header>
            { slim_header && <SlimHeader $accent={ accent } data-pictured={ picture ? `` : undefined } data-slim inert={ writing }>
                { back }
                { portrait }
                <h1><Toggle aria-expanded={ false } aria-label={ `${ heading }: show the full header` } onClick={ open_header } type="button"><span>{ heading }</span><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></Toggle></h1>
                <StatusGlyph state={ state } />
                { menu }
            </SlimHeader> }
            { info && <Sheet close={ () => set_info( false ) } title="Thread info" width="30rem">
                <Facts>
                    { heading !== name && <><dt><Hash aria-hidden="true" strokeWidth={ 1.5 } />Name</dt><dd>{ name }</dd></> }
                    { session?.account && <><dt><UserRound aria-hidden="true" strokeWidth={ 1.5 } />Account</dt><dd>{ session.account }</dd></> }
                    { session?.started_at && <><dt><Clock aria-hidden="true" strokeWidth={ 1.5 } />Uptime</dt><dd>{ duration( Date.now() - session.started_at ) }</dd></> }
                    { cost?.tokens > 0 && <><dt><Gauge aria-hidden="true" strokeWidth={ 1.5 } />Tokens</dt><dd>{ compact_number( cost.tokens ) }{ cost.percent !== null && cost.percent !== undefined ? ` · ${ cost.percent.toFixed( 1 ) }% of window` : `` }</dd></> }
                    { session?.effort && <><dt><Bot aria-hidden="true" strokeWidth={ 1.5 } />Effort</dt><dd>{ session.effort }</dd></> }
                    { closed && <><dt><Bot aria-hidden="true" strokeWidth={ 1.5 } />Closed</dt><dd>{ ago( closed.closed_at ) } ago</dd></> }
                    { ( modes.length > 0 || stand_in.labels.length > 0 || row?.old_helpers ) && <><dt><Tags aria-hidden="true" strokeWidth={ 1.5 } />Tags</dt><dd>
                        { stand_in.labels.map( label => <Badge $color={ model.prefs.label_colors[ label ] || `var(--accent)` } key={ label }>{ label }</Badge> ) }
                        { modes.map( mode => <Badge key={ mode }>{ mode }</Badge> ) }
                        { row?.old_helpers && <Badge title="Restart to update helpers"><TriangleAlert aria-hidden="true" strokeWidth={ 1.5 } />old helpers</Badge> }
                    </dd></> }
                </Facts>
                { /* Diagnostics, moved here from the terminal: Needs-you verdict, then tool calls */ }
                { session && <Diagnose>
                    <h3>Why it's here</h3>
                    <Notice>{ needs_verdict( session, row?.needs || null ) }</Notice>
                    <ol aria-label="Triage facts">{ needs_facts( session ).map( ( [ label, value ] ) => <li key={ label }><code>{ label }</code> <span>{ value }</span></li> ) }</ol>
                </Diagnose> }
                { session && <Diagnose>
                    <h3>Recent tool calls</h3>
                    { tools.length === 0 ? <Notice>{ partial ? `Loading…` : `No tool records yet.` }</Notice> : <ol aria-label="Recent tool calls">
                        { [ ...tools ].reverse().map( ( tool, index ) => <li key={ index }><code>{ tool.name || tool.tool }</code> <span>{ tool.summary || tool.text || `` }</span></li> ) }
                    </ol> }
                </Diagnose> }
            </Sheet> }


            <Scroll data-transcript inert={ writing } onClickCapture={ release_follow } onFocus={ close_header } onKeyDown={ let_go } onPointerDown={ () => {
                let_go()
                close_header()
            } } onScroll={ follow } onTouchStart={ let_go } onWheel={ () => {
                let_go()
                close_header()
            } } ref={ set_scroll_element }
            >
                <Body>

                    { /* State notices */ }
                    { session?.status === `stuck` && <Notice $error role="alert">It called itself stuck. Read the latest reply, then answer or restart.</Notice> }
                    { session?.status === `frozen` && <Notice>Frozen: the container is paused. Unfreeze from the ⋯ menu.</Notice> }
                    { !( session?.question && session.blocked === `dialog` ) && BLOCKED[ session?.blocked ] && <Notice $warning>{ BLOCKED[ session.blocked ] }</Notice> }
                    { session && !session.capabilities.length && <Notice>This session runs an older Babysit: queue, keys and attachments are off. Restart session to enable them.</Notice> }
                    <ArchivedBanner thread={ closed } />
                    { closed && !closed.archived && <Notice>
                        This thread is closed. <Button onClick={ () => resume( closed ) } style={ { marginLeft: `0.5rem` } } type="button"><RotateCcw aria-hidden="true" strokeWidth={ 1.5 } />Resume</Button>
                    </Notice> }

                    { /* The conversation: oldest first, latest reply last. Keyed by thread so a switch
                        starts a fresh visit (unseen marker, landing); open cards and paging reset with it */ }
                    { doc || last_reply || thread?.error
                        ? <Timeline load_older={ older } drop={ drop } end_search={ end_search } entries={ doc_entries } fallback={ last_reply } hidden_asks={ hidden_asks } hold={ hold_follow } jump_slot={ jump_slot } key={ thread_id } live={ live } muted={ muted_patterns } now={ where?.now || `` } plan={ plan } plan_at={ plan_at } resend={ resend } searching={ modal === `search` } sends={ sends } settled={ !thread?.stale } thread_id={ thread_id } truncated={ Boolean( doc?.truncated ) } />
                        : <Skeleton $height="12rem" /> }

                    { /* A dialog on the pane: answer it right here */ }
                    { session?.live && session.question && <Question session={ session } /> }

                    { /* Asks: the agent's notes to you, right above the composer */ }
                    { asks.map( ask => <Ask aria-label="Note from the agent" key={ ask.id }>
                        <div>
                            <MessageCircleQuestion aria-hidden="true" strokeWidth={ 1.5 } />
                            <div><small>{ agent_name } asks · { ago( ask.created_at ) === `now` ? `just now` : `${ ago( ask.created_at ) } ago` }</small><p>{ ask.text }</p></div>
                        </div>
                        <div>
                            { /* An ask made with a page: answer it in the viewer */ }
                            { ask.artifact_id && artifacts_shown && <Button onClick={ () => set_ui( { artifact: ask.artifact_id } ) } type="button"><AppWindow aria-hidden="true" strokeWidth={ 1.5 } />Open page</Button> }
                            <Button $quiet={ Boolean( ask.artifact_id && artifacts_shown ) } onClick={ () => respond( ask ) } type="button">Respond</Button>
                            <Button $quiet onClick={ () => dismiss( ask ) } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } />Dismiss</Button>
                        </div>
                    </Ask> ) }

                </Body>
            </Scroll>

            { /* Drag the column's edges to widen or narrow it (desktop); remembered per browser */ }
            { desktop && <ReadingResize { ...reading } /> }

            { /* Composer */ }
            <Dock onPointerDown={ close_header }>
                <div inert={ writing } ref={ set_jump_slot } />
                { /* Hidden, not closed, behind the full screen: an unsaved edit in it stays */ }
                { queue_open && queued && <div data-queue hidden={ writing }><QueuePanel close={ () => set_queue_open( false ) } queue={ queue } session={ session } thread_id={ thread_id } /></div> }
                <Composer
                    answer={ answer }
                    chip={ queue_chip }
                    clear_answer={ clear_answer }
                    history={ history }
                    key={ thread_id }
                    on_recall={ older }
                    on_typing={ typing_changed }
                    session={ session }
                    skills={ skills }
                    textarea_ref={ composer_ref }
                    thread_id={ thread_id }
                    title={ heading }
                    wakes={ Boolean( closed?.archived && model.fleet?.host_kinds?.includes( `wake` ) ) }
                />
            </Dock>

        </Column>

        { /* Where we're at: the plan as steps, when it was rebuilt, Refresh, and the way to the report */ }
        { modal === `where` && <Sheet close={ () => set_modal( null ) } title="Where we're at" width="40rem">
            { plan.length || where || summary
                ? <WhereSteps plan={ plan } summary={ summary } where={ where } />
                : <p style={ { color: `var(--muted)`, margin: 0 } }>No plan yet: it appears after the first turn.</p> }
            <WhereFoot>
                { /* A closed or archived thread's summary is history, not a live view */ }
                <p>{ session?.live
                    ? where_at || refresh.busy ? <UpdatedAt at={ where_at } busy={ refresh.busy } /> : `Rebuilt each turn`
                    : <>{ where_at ? <UpdatedAt at={ where_at } label="Last summary" /> : `Last summary` }. Nothing is running.</> }</p>
                { can_report && <Button $quiet onClick={ open_report } type="button"><BotMessageSquare aria-hidden="true" strokeWidth={ 1.5 } />Side chat{ report.outdated && <OutdatedPill>Outdated</OutdatedPill> }</Button> }
                <RefreshButton at={ where_at } refresh={ refresh } />
            </WhereFoot>
        </Sheet> }

        { /* Side chat with a workhorse model about this thread, kept while closed */ }
        { /* The gear swaps in the prompt editor; saving or cancelling comes back to the chat */ }
        { modal === `report` && can_report && <Sheet
            actions={ <Button $bare $icon aria-label="Edit side chat prompt" aria-pressed={ prompt_open } onClick={ () => set_prompt_open( open => !open ) } title="Edit side chat prompt" type="button"><Settings aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
            close={ () => set_modal( null ) }
            title={ prompt_open ? `Side chat prompt` : `Side chat` }
            width="56rem"
        >
            <section style={ { height: `min(44rem, calc(100dvh - 10rem))` } }>
                { prompt_open && <ReportPrompt custom={ model.prefs.report_prompt } done={ () => set_prompt_open( false ) } supported={ can( session, `report_prompt` ) } /> }
                { /* Hidden, not unmounted: a half-typed follow-up survives the gear */ }
                <div hidden={ prompt_open } style={ { height: `100%` } }><StatusReport agent={ agent_name } autofocus={ desktop } report={ report } /></div>
            </section>
        </Sheet> }

    </Page>

}
