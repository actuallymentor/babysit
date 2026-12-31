import { Fragment, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react'
import { useLocation } from 'react-router-dom'
import { Bot, Check, ChevronDown, FolderGit2, FolderPlus, Folders, GitFork, Hourglass, Pencil, Plus, Search, Sparkles, X, Zap } from 'lucide-react'
import { HeldClip, MicButton, OutgoingVoice, Recorder, use_can_speak } from '../molecules/VoiceMessage.jsx'
import { NEW_THREAD, leave_place, read_spoken, send_clip, stop_recording, use_voice, with_mark } from '../../modules/voice.js'
import styled from 'styled-components'
import { Button } from '../atoms/Button.jsx'
import { Notice } from '../atoms/Notice.jsx'
import { Segmented } from '../atoms/Segmented.jsx'
import { Sheet } from '../atoms/Sheet.jsx'
import { AttachButton, DropArea, FileTiles } from '../molecules/Attachments.jsx'
import { LaunchButton, waitable_threads } from '../molecules/LaunchButton.jsx'
import { LaunchOptions } from '../molecules/LaunchOptions.jsx'
import { RemoteStatus } from '../molecules/RemoteStatus.jsx'
import { use_menu_keys } from '../molecules/Popover.jsx'
import { use_desktop } from '../../hooks/use_media.js'
import { use_outside } from '../../hooks/use_outside.js'
import { files_bytes, use_attachments, use_drop, wire_files } from '../../hooks/use_attachments.js'
import { read_files, with_kept_files } from '../../modules/images.js'
import { MAX_REQUEST_BYTES, MAX_TEXT_BYTES, UNSAFE_TEXT, host_op, launch_ref, new_request_id } from '../../modules/data.js'
import { close_sheet, expect_launch, forget_voice_launch, launch, patch_prefs, put_sheet_away, set_ui, toast } from '../../modules/store.js'
import { queue_launch } from '../../modules/actions.js'
import { OWN_LOGIN, launch_accounts, move_accounts, subscriptions_of } from '../../modules/subscriptions.js'
import { time_left } from '../../modules/usage.js'
import { use_name_of } from '../molecules/QueuedThread.jsx'
import { RIGHT_AWAY, draft_of, draft_when, missing_from, moved_on, toggled, when_label, when_of } from '../../modules/launch_when.js'
import { EFFORTS, HOST_AGENTS, MODELS, MODEL_ID, default_of, effort_segments, launch_defaults, legacy_fields, mounts_of, options_of_fields, options_of_session, request_fields } from '../../modules/launch_options.js'
import { group_members, group_title, use_model } from '../../modules/triage.js'
import { ADMIN_ID, grants_of, granted_repos, owner_of } from '../../modules/users.js'
import { AGENT_NAMES, ago, prompt_hint, shortcut_hint } from '../../modules/format.js'

const Field = styled.div`
    display: grid;
    gap: 0.375rem;
    /* One column that never grows past the sheet: long repo names truncate inside it */
    grid-template-columns: minmax(0, 1fr);

    > label, > span { font-size: 0.875rem; font-weight: 600; }
    > input[type='text'], > textarea {
        border: 1px solid var(--border);
        border-radius: 0.5rem;
        font: inherit;
        min-height: 2.5rem;
        padding: 0.5rem 0.75rem;
        width: 100%;
    }
    > textarea { line-height: 1.5; min-height: 8.5rem; resize: vertical; }
    > input:focus, > textarea:focus { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); outline: 2px solid transparent; }
`

// Closed: a search field (or the picked repo as a chip). Open: the list floats below it.
const Combo = styled.div`
    position: relative;

    > label {
        align-items: center;
        border: 1px solid var(--border);
        border-radius: 0.5rem;
        display: flex;
        gap: 0.5rem;
        padding: 0 0.75rem;
    }
    > label:focus-within { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); }
    > label svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    > label input { background: transparent; border: 0; color: var(--text); flex: 1; font: inherit; min-height: 2.5rem; min-width: 0; outline: none; }
    > label input:focus-visible { box-shadow: none; }

    ul {
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        box-shadow: 0 10px 28px rgb(0 0 0 / 14%);
        left: 0;
        list-style: none;
        margin: 0.25rem 0 0;
        /* About a dozen repos; a short window keeps it inside the sheet */
        max-height: max(8rem, min(28rem, 100dvh - 15rem));
        overflow-y: auto;
        padding: 0.25rem;
        position: absolute;
        right: 0;
        top: 100%;
        z-index: 2;
    }

    /* Phone: the list flows inside the sheet, so it scrolls with it instead of
       spilling under the footer or the soft keyboard */
    @media (max-width: 47.99rem) {
        > label { scroll-margin-top: 4.5rem; }
        ul { box-shadow: none; max-height: max(9rem, var(--visible, 100dvh) - 10.5rem); position: static; }
    }
    li > small { color: var(--muted); display: block; font-size: 0.75rem; font-weight: 600; letter-spacing: 0.04em; padding: 0.375rem 0.5rem 0.125rem; text-transform: uppercase; }
    li button { align-items: center; background: none; border: 0; border-radius: 0.375rem; color: var(--text); cursor: pointer; display: flex; gap: 0.5rem; min-height: 2rem; padding: 0 0.5rem; text-align: left; width: 100%; }
    @media (pointer: coarse) { li button { min-height: 2.75rem; } }
    li button:hover, li button[data-active='true'] { background: var(--hover); }
    /* Safari draws its own magnifier next to ours */
    input::-webkit-search-decoration { display: none; }
    li button svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    li button span, li button small { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* One line: the name, then the path in whatever room is left, the age at the end */
    li button span { flex: 0 1 auto; min-width: 0; }
    li button small { color: var(--muted); flex: 1 1 0; font-size: 0.8125rem; min-width: 0; }
    li button small + small { flex: 0 0 auto; font-variant-numeric: tabular-nums; }
    li button > svg:last-child { color: var(--primary); }

    /* Two targets on one line: the icon ticks the repo along with others, the rest picks just this one */
    li[data-repo] { border-radius: 0.375rem; display: flex; }
    li[data-repo]:hover, li[data-repo]:has( > [data-active='true'] ) { background: var(--hover); }
    li[data-repo] > button { background: none; }
    li[data-repo] > [role='option'] { flex: 1; min-width: 0; padding-left: 0.125rem; }
    li[data-repo] > [role='checkbox'] { flex-shrink: 0; justify-content: center; padding: 0; width: 2rem; }
    @media (pointer: coarse) { li[data-repo] > [role='checkbox'] { width: 2.75rem; } }

    /* The icon turns into a box under the pointer, and stays one once ticked */
    [data-box] { border: 1.5px solid var(--border); border-radius: 0.25rem; display: none; height: 1.125rem; place-items: center; width: 1.125rem; }
    li button [data-box] svg { color: var(--on-primary); height: 0.75rem; visibility: hidden; width: 0.75rem; }
    [aria-checked='true'] [data-box] { background: var(--primary); border-color: var(--primary); display: grid; }
    li button[aria-checked='true'] [data-box] svg { visibility: visible; }
    [aria-checked='true'] > svg { display: none; }
    @media (hover: hover) {
        [role='checkbox']:hover [data-box] { border-color: var(--primary); display: grid; }
        [role='checkbox']:hover > svg { display: none; }
    }

    /* "Create new project" stays in view at the foot of a long list */
    li[data-create] { background: var(--surface); border-top: 1px solid var(--line); bottom: -0.25rem; margin-top: 0.25rem; padding: 0.25rem 0; position: sticky; }
    li[data-create] button > svg:first-child { color: var(--primary); }
`

// The picked repo: tap the name to change it, × to clear
const Chip = styled.div`
    align-items: center;
    background: var(--soft);
    border: 1px solid var(--line);
    border-radius: 0.5rem;
    display: flex;
    gap: 0.25rem;
    min-height: 2.5rem;
    padding: 0 0.25rem 0 0.75rem;

    > button:first-child {
        align-items: center;
        background: none;
        border: 0;
        color: var(--text);
        cursor: pointer;
        display: flex;
        flex: 1;
        font: inherit;
        gap: 0.5rem;
        min-height: 2.5rem;
        min-width: 0;
        padding: 0;
        text-align: left;
    }
    /* A fork's parent is shown, not changed */
    > button:first-child:disabled { cursor: default; opacity: 1; }
    > button:first-child svg { color: var(--primary); flex-shrink: 0; height: 1rem; width: 1rem; }
    /* A long name truncates instead of widening the sheet; the path only takes leftover room */
    > button:first-child span { flex: 0 1 auto; font-weight: 600; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > button:first-child small { color: var(--muted); flex: 1 1 0; font-size: 0.8125rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
`

// Several picked repos: one small pill each, × drops it
const Picked = styled.ul`
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    list-style: none;
    margin: 0.5rem 0 0;
    padding: 0;

    li { align-items: center; border: 1px solid var(--line); border-radius: 999px; display: flex; font-size: 0.8125rem; max-width: 100%; min-width: 0; padding-left: 0.75rem; }
    li > span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li > button svg { height: 0.875rem; width: 0.875rem; }
    li[data-more] { border: 0; padding: 0; }
`

// ▾ menus: inline lists (portals would land behind the modal <dialog>)
const MenuBox = styled.div`
    flex-shrink: 0;
    position: relative;

    > [role='menu'] {
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        box-shadow: 0 10px 28px rgb(0 0 0 / 14%);
        display: grid;
        /* One shrinkable column: long rows ellipsize instead of widening the list */
        grid-template-columns: minmax(0, 1fr);
        max-width: min(24rem, calc(100vw - 4rem));
        width: max-content;
        min-width: 13rem;
        padding: 0.25rem;
        position: absolute;
        ${ ( { $align } ) => $align === `left` ? `left: 0;` : `right: 0;` }
        /* Menus in the message bar open upward: below them the sheet ends at the sticky footer */
        ${ ( { $up } ) => $up ? `bottom: calc(100% + 0.25rem); max-height: 16rem; overflow-y: auto;` : `top: calc(100% + 0.25rem);` }
        z-index: 2;
    }
    /* Phones: no higher than the room between the message bar and the sheet's sticky header, and clear of it */
    ${ ( { $up } ) => $up && `@media (max-width: 47.99rem) { > [role='menu'] { max-height: 13rem; } > [role='menu'] button { scroll-margin-top: 4rem; } }` }
    /* Focusable (tabIndex -1): a click on the scrollbar or padding keeps focus inside the menu */
    > [role='menu']:focus { outline: none; }
    > [role='menu'] button { align-items: center; background: none; border: 0; border-radius: 0.375rem; color: var(--text); cursor: pointer; display: flex; font: inherit; gap: 0.5rem; min-height: 2.5rem; padding: 0 0.5rem; text-align: left; white-space: nowrap; }
    > [role='menu'] button:hover, > [role='menu'] button:focus-visible { background: var(--hover); outline: none; }
    > [role='menu'] button svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }
    /* Long names (80 chars) truncate; the hint gives way first */
    > [role='menu'] button span { flex: 0 1 auto; min-width: 0; overflow: hidden; text-overflow: ellipsis; }
    /* The hint only takes what the name leaves */
    > [role='menu'] button small { flex: 1 1 0; min-width: 0; text-align: right; }
    > [role='menu'] button[aria-checked='true'] svg { color: var(--primary); }
    > [role='menu'] button small { color: var(--muted); font-size: 0.75rem; margin-left: auto; overflow: hidden; padding-left: 0.75rem; text-overflow: ellipsis; }
    > [role='menu'] hr { border: 0; border-top: 1px solid var(--line); margin: 0.25rem 0; }
    /* Forced colours drop the hover background: keep a visible focus ring */
    @media (forced-colors: active) { > [role='menu'] button:focus-visible { outline: 2px solid Highlight; } }
`

// First message as a composer: the text, then a bar with prompts (left) and agent (right)
const MessageBox = styled.div`
    border: 1px solid var(--border);
    border-radius: 0.5rem;
    display: grid;
    /* One shrinkable column: a long prompt name truncates in its pill, never widens the sheet */
    grid-template-columns: minmax(0, 1fr);
    /* The drop area covers it */
    position: relative;

    > [data-files] { padding: 0.5rem 0.625rem 0; }
    &:focus-within { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); }
    textarea {
        background: transparent;
        border: 0;
        color: var(--text);
        font: inherit;
        line-height: 1.5;
        min-height: 16rem;
        outline: none;
        padding: 0.5rem 0.75rem;
        resize: vertical;
        width: 100%;
    }
    @media (max-width: 47.99rem) { textarea { min-height: 7.5rem; } }
    /* The box draws the one focus halo */
    textarea:focus-visible { box-shadow: none; }
    > div { align-items: center; display: flex; gap: 0.5rem; padding: 0 0.375rem 0.375rem; }
    /* Phones: just ⚡, as in a thread, or the microphone pushes the agents onto a second line */
    @media (max-width: 47.99rem) { > div > button[aria-label='Prompts'] > span { display: none; } }
    /* Agent ▾ sits right, with or without prompts on the left */
    > div > :last-child { margin-left: auto; }
    > div:empty { display: none; }
    @media (max-width: 47.99rem) {
        /* ⚡ alone (no voice here) stays left. Only ⚡: Fork's lone agent menu opens leftwards from the right edge */
        > div > :is(button[aria-label='Prompts'], :has(> button[aria-label='Saved prompts'])):only-child { margin-left: 0; }
        /* The paperclip keeps the microphone company on the right */
        > div > [data-attach] { margin-left: auto; }
        > div > [data-attach] ~ button[aria-label='Record a voice message'] { margin-left: 0; }
        /* A clip fills the one line; recording never changes the box's height */
        > div > [data-voice-held] { flex: 1; }
        > div > [data-recording] { min-height: 2rem; }
    }
`

// Under the message box, when the options rule files out
const NoFiles = styled.p`
    color: var(--muted);
    font-size: 0.8125rem;
    margin: -0.75rem 0 0;
`

// The recorder, or the clip waiting to go with the message
const Spoken = styled.div``

// Voice messages that did not start their thread yet
const OutgoingList = styled.ul`
    display: grid;
    gap: 0.75rem;
    list-style: none;
    margin: 0;
    padding: 0;

    &:empty { display: none; }
`

// Saved prompt pill: the composer's ⚡ name + ▾, outline, the name gives way first
const Quick = styled.div`
    display: inline-flex;
    min-width: 0;
    /* The list hangs from the whole pill, not the ▾: it stays inside a phone's sheet */
    position: relative;
    > div { position: static; }

    > button { border-radius: 999px 0 0 999px; flex-shrink: 1; max-width: 16rem; min-width: 0; padding-right: 0.625rem; }
    > button > span { overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > div > button { border-left: 0; border-radius: 0 999px 999px 0; width: 2rem; }
`

// Why this agent and account are picked already
const UseUp = styled.p`
    align-items: center;
    background: var(--soft);
    border-radius: 0.5rem;
    display: flex;
    font-size: 0.875rem;
    gap: 0.5rem;
    margin: 0;
    padding: 0.5rem 0.75rem;

    svg { color: var(--primary); flex-shrink: 0; height: 1rem; width: 1rem; }
    b { font-weight: 600; }
`

// Launch stays in view however long the sheet gets
const Footer = styled.div`
    align-items: center;
    background: var(--surface);
    border-top: 1px solid var(--line);
    bottom: 0;
    display: flex;
    gap: 0.5rem 1rem;
    justify-content: space-between;
    margin: 0 -1.25rem -1.25rem;
    padding: 0.75rem 1.25rem;
    position: sticky;
    z-index: 1;

    /* The note on the left; the buttons bring their own layout */
    > div:first-child { display: grid; min-width: 0; }
    > div:first-child > span { color: var(--muted); font-size: 0.875rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    /* A message problem wraps on phones: it says why Launch is off */
    > div:first-child > span[role='status'] { white-space: normal; }
    kbd { font: inherit; font-size: 0.75rem; }
    i { font-style: normal; }

    /* Phones have no ⌘ */
    @media (max-width: 47.99rem) { i, kbd { display: none; } }

    /* Phone, picking a repo: Launch waits below, the list needs the room above the keyboard */
    @media (max-width: 47.99rem) { dialog:has(#repo-list) & { position: static; } }
`

const Code = styled.pre`
    background: var(--code-bg);
    border-radius: 0.5rem;
    color: var(--code-text);
    font-size: 0.8125rem;
    margin: 0;
    padding: 0.75rem;
`

// Model combobox: free-type any CLI model id or pick one of the agent's suggestions
const ModelCombo = styled.div`
    position: relative;

    > div {
        align-items: center;
        border: 1px solid ${ ( { $invalid } ) => $invalid ? `var(--danger)` : `var(--border)` };
        border-radius: 0.5rem;
        display: flex;
        min-height: 2.5rem;
        padding: 0 0.25rem 0 0.75rem;
    }
    > div:focus-within {
        border-color: ${ ( { $invalid } ) => $invalid ? `var(--danger)` : `var(--accent)` };
        box-shadow: 0 0 0 5px var(--halo);
    }
    > div input {
        background: transparent;
        border: 0;
        color: var(--text);
        flex: 1;
        font: inherit;
        min-height: 2.375rem;
        min-width: 0;
        outline: none;
        padding: 0;
    }
    > div input:focus, > div input:focus-visible { border: 0; box-shadow: none; outline: none; }
    > div button {
        align-items: center;
        background: none;
        border: 0;
        border-radius: 0.375rem;
        color: var(--muted);
        cursor: pointer;
        display: inline-flex;
        flex-shrink: 0;
        height: 2rem;
        justify-content: center;
        width: 2rem;
    }
    > div button:hover { background: var(--hover); color: var(--text); }
    > div button svg { height: 1rem; transition: transform 160ms ease; width: 1rem; }
    > div button[aria-expanded='true'] svg { transform: rotate(180deg); }

    ul {
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        box-shadow: 0 10px 28px rgb(0 0 0 / 14%);
        left: 0;
        list-style: none;
        margin: 0.25rem 0 0;
        max-height: 16.5rem;
        overflow-y: auto;
        padding: 0.25rem;
        position: absolute;
        right: 0;
        top: 100%;
        z-index: 3;
    }
    @media (max-width: 47.99rem) {
        ul { box-shadow: none; max-height: min(12rem, var(--visible, 100dvh) * 0.3); position: static; }
    }
    li button {
        align-items: center;
        background: none;
        border: 0;
        border-radius: 0.375rem;
        color: var(--text);
        cursor: pointer;
        display: flex;
        font: inherit;
        gap: 0.5rem;
        justify-content: space-between;
        min-height: 2.375rem;
        padding: 0.25rem 0.5rem;
        text-align: left;
        width: 100%;
    }
    li button:hover, li button[data-active='true'] { background: var(--hover); }
    li button span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    li button[data-default='true'] span { color: var(--muted); }
    li button svg { color: var(--primary); flex-shrink: 0; height: 1rem; width: 1rem; }
`

// Effort: six levels stay one line on a phone, scrolling before they ever wrap
const Levels = styled.div`
    align-items: center;
    display: flex;
    max-width: 100%;
    min-height: 2.5rem;
    overflow-x: auto;
    scrollbar-width: none;

    button { white-space: nowrap; }
    @media (max-width: 47.99rem) { button { padding: 0 0.5rem; } }
`

// Model and effort side by side, wrapping on narrow viewports
const Row = styled.div`
    align-items: start;
    display: flex;
    flex-wrap: wrap;
    gap: 1rem;
`

const AGENTS = Object.keys( AGENT_NAMES )

// UTF-8 byte length; the size check measures with a request id of the real length
const utf8 = new TextEncoder()
const encode = text => utf8.encode( text ).length
const REQUEST_ID_SIZED = `00000000-0000-0000-0000-000000000000`

// Recents first, then alphabetical
const by_recency = ( first, second ) => ( second.recent_at || 0 ) - ( first.recent_at || 0 ) || first.name.localeCompare( second.name )

/** A fleet repo that is really a folder of repos. */
const is_workspace = repo => repo?.kind === `workspace`
// A "Create new project" pick (made on the host at Launch)
const is_new = repo => repo?.kind === `new`

/** Stacked folders for a workspace, the repo glyph otherwise. */
const RepoIcon = ( { repo } ) => is_workspace( repo )
    ? <Folders aria-hidden="true" strokeWidth={ 1.5 } />
    : repo?.kind === `start` ? <Plus aria-hidden="true" strokeWidth={ 1.5 } />
        : is_new( repo ) ? <FolderPlus aria-hidden="true" strokeWidth={ 1.5 } />
            : <FolderGit2 aria-hidden="true" strokeWidth={ 1.5 } />

// ── New project ─────────────────────────────────────────────────────
// "Create new project" rows sit in the repo list like repos: picking one makes a chip,
// and Launch asks the host to mkdir + git init it under that root, then start there

// Same rule as the host (web/server/protocol.js PROJECT_NAME): one plain folder name
const PROJECT_NAME = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/

// The row that asks for a name (no valid one typed yet)
const START_ROW = { key: `new:`, kind: `start`, name: `Create new project` }

/**
 * What a list row says after the name: where it is, and a short fact for the row's end.
 * @param {Object} repo - Picker entry
 * @param {string[]} roots - Launch roots
 * @returns {string[]} `[ where, fact ]`, fact may be empty
 */
const row_detail = ( repo, roots ) => {
    if( repo.kind === `start` ) return [ roots.length === 1 ? `New git repo in ${ roots[0] }` : `New git repo in a launch root`, `` ]
    if( is_new( repo ) ) return [ repo.path, `new git repo` ]
    if( is_workspace( repo ) ) return [ repo.path, `all ${ repo.repo_count } repos` ]
    return [ repo.path, repo.recent_at ? ago( repo.recent_at ) : `` ]
}

// Picked repos shown as pills before "+N more"
const MAX_PILLS = 6

// New-project keys carry a root path (spaces and all): encoded, they stay valid element ids
const option_id = repo => `repo-${ encodeURIComponent( repo.key ) }`

/**
 * Why the repo list is empty: nothing matches, no name yet, a bad name, or a taken one.
 * @param {Object} state - `{ naming, name, roots }`
 * @returns {string}
 */
const empty_note = ( { naming, name, roots } ) => {
    if( !naming ) return `No git repos match under ${ roots.join( `, ` ) }`
    if( !name ) return `Type a folder name for the new git repo`
    if( !PROJECT_NAME.test( name ) ) return `Use letters, digits, dot, dash and underscore; start with a letter or digit`
    return `${ name } already exists in ${ roots.length === 1 ? roots[0] : `every launch root` }`
}

/**
 * A not-yet-made project as a picker entry.
 * @param {string} root - Launch root it goes under
 * @param {string} name - Folder name
 * @returns {Object} `{ key, kind: 'new', name, root, path }`
 */
const new_project = ( root, name ) => ( { key: `new:${ root }/${ name }`, kind: `new`, name, root, path: `${ root.replace( /\/$/, `` ) }/${ name }` } )

/**
 * Repo combobox: the sheet opens on its search with the likely repo highlighted,
 * so Enter or Tab keeps it and moves on to the message. Typing searches everything.
 * A pick becomes a chip; tap it to change, × to clear.
 * With `toggle`, a row's icon ticks it along with the others and the list stays open:
 * ⇧Enter does the same by keyboard. Enter, Tab and Done then keep exactly the ticked ones.
 * @param {Object} props
 * @param {Object[]} props.repos - Fleet repos
 * @param {Object[]} props.picked - Picked repos, one unless `toggle` is given
 * @param {Function} props.pick - Receives the only repo, or null to clear
 * @param {Function} [props.toggle] - Receives a repo to tick or untick; missing = one repo only
 * @param {Function} props.done - Ticking is over: Enter, Tab or Done
 * @param {string[]} props.roots - Launch roots, for the no-match line and new projects
 * @param {boolean} [props.can_create=false] - Offer "Create new project" (the host can make one)
 */
function RepoPicker( { repos, picked, pick, toggle, done, roots, can_create = false, start_on_chip = false } ) {

    const [ value ] = picked
    const several = picked.length > 1
    const is_picked = repo => picked.some( ( { key } ) => key === repo.key )
    const [ all_shown, set_all_shown ] = useState( false )

    // Opens on the search, not the chip: the keyboard starts here. A repo header "+"
    // already picked the repo, so that path starts on the chip
    const [ editing, set_editing ] = useState( !start_on_chip )
    // Open from the start: a preselect landing before focus must highlight, not collapse to the chip
    const [ open, set_open ] = useState( !start_on_chip )
    const [ query, set_query ] = useState( `` )
    const [ active, set_active ] = useState( 0 )
    // Naming a new project: the search field takes the folder name, the list shows where it goes
    const [ naming, set_naming ] = useState( false )
    const ref = useRef( null )
    const input_ref = useRef( null )
    const chip_ref = useRef( null )
    // The last thing done was a tick: Enter and Tab then keep the ticked ones, not the highlighted row
    const ticked_ref = useRef( false )

    // Every repo, recent ones first; typing narrows it
    const found = useMemo( () => {
        // Workspaces (a folder of repos, ~/dev) are pinned first, whatever the query
        const workspaces = repos.filter( is_workspace ).sort( by_recency )
        const sorted = repos.filter( repo => !is_workspace( repo ) ).sort( by_recency )
        const needle = query.toLowerCase()
        return [ ...workspaces, ...sorted ].filter( repo => `${ repo.name } ${ repo.path }`.toLowerCase().includes( needle ) )
    }, [ repos, query ] )

    // Searching: one last row, "Create new project" (it carries the typed text over as the name,
    // so a mistyped repo never becomes a folder on one Enter). Naming: one row per root for a
    // usable name (a root where that folder is already a known repo is skipped)
    const name = query.trim()
    const creates = useMemo( () => {
        if( !can_create ) return []
        if( !naming ) return [ START_ROW ]
        if( !PROJECT_NAME.test( name ) ) return []
        return roots.map( root => new_project( root, name ) ).filter( fresh => !repos.some( repo => repo.path === fresh.path ) )
    }, [ can_create, naming, name, roots, repos ] )
    const shown = [ ...naming ? [] : found, ...creates ]
    // Repos come first; a project that is still to be made is only ever picked alone
    const can_tick = index => Boolean( toggle ) && !naming && index < found.length
    // Nothing real to pick: no repo matches the search, or no usable name yet
    const none = naming ? !creates.length : !found.length

    // Index of the first plain repo with a recency stamp (where the "Recent" label sits)
    const first_recent = shown.findIndex( repo => !is_workspace( repo ) && repo.recent_at )

    // Where the never-used repos start; only worth a label below recent ones
    const first_other = first_recent < 0 ? -1 : shown.findIndex( repo => !is_workspace( repo ) && !repo.recent_at && repo.kind !== `start` )

    // Highlight the picked repo when the list opens without a query
    // (none picked: the most recent plain repo, since pinned workspaces sit above it)
    const preferred = () => {
        const current = shown.findIndex( repo => repo.key === value?.key )
        // Never "Create new project": it is only ever an explicit pick
        return current >= 0 ? current : Math.max( 0, shown.findIndex( repo => !is_workspace( repo ) && repo.kind !== `start` ) )
    }

    // Query cleared: back to the likely repo, not the pinned workspace row at the top
    // (layout effect: lands before the next key press can read a stale highlight)
    // Also when the list itself changes (the fleet landing late), so a stale index never
    // ends up on the create row at the foot
    // (keyed by the repos shown, so a fleet refresh with the same list keeps an arrowed highlight)
    const found_keys = found.map( repo => repo.key ).join( `\n` )
    useLayoutEffect( () => {
        if( !query && !naming ) set_active( preferred() )
    }, [ query, naming, found_keys ] )

    const close = () => {
        set_open( false )
        set_naming( false )
        ticked_ref.current = false
        if( !value ) return
        set_editing( false )
        // The next time starts from the whole list
        set_query( `` )
    }
    use_outside( open, ref, close )

    // Sheet opened: focus the search after <dialog> has placed its own focus
    useEffect( () => {
        if( start_on_chip ) return
        const frame = requestAnimationFrame( () => input_ref.current?.focus() )
        return () => cancelAnimationFrame( frame )
    }, [] )

    // Set from outside while the list is shut (a preset): show the chip.
    // While it is open (a late preselect): highlight it instead
    const seen_ref = useRef( value?.key )
    useEffect( () => {
        if( value?.key === seen_ref.current ) return
        seen_ref.current = value?.key
        if( !value ) return
        if( !open ) return set_editing( false )
        if( !query ) set_active( preferred() )
    }, [ value?.key ] )

    // Phone: lift the field to the top of the sheet so the list has room above the keyboard.
    // On open, focus and typing (the soft keyboard resizes the sheet after focus). Instant:
    // a smooth scroll is cancelled by the focus/caret scroll and never lands
    const lift = () => {
        if( !matchMedia( `(max-width: 47.99rem)` ).matches ) return
        requestAnimationFrame( () => ref.current?.querySelector( `label` )?.scrollIntoView( { block: `start`, behavior: `instant` } ) )
    }
    useEffect( () => {
        if( open ) lift()
    }, [ open ] )

    // Keep the keyboard choice in view in a long result list. Scrolls the list
    // only, never the sheet, so it cannot fight the phone lift above
    useEffect( () => {
        const list = ref.current?.querySelector( `ul` )
        const item = list?.querySelector( `[data-active='true']` )
        if( !open || !item ) return
        const top = item.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop
        // The pinned "Create new project" row covers the list's foot: rows above it stop short of it
        const sticky = item.closest( `[data-create]` ) ? 0 : list.querySelector( `[data-create]` )?.offsetHeight || 0
        const visible = list.clientHeight - sticky
        if( top < list.scrollTop ) list.scrollTop = top
        else if( top + item.offsetHeight > list.scrollTop + visible ) list.scrollTop = top + item.offsetHeight - visible
    }, [ active, open ] )

    // The highlight follows a MOVING pointer only: Chrome also fires mouseenter when a row
    // appears under a resting pointer, and Enter would then take that row instead of the likely repo
    const follow_pointer = ( event, index ) => {
        if( ( event.movementX || event.movementY ) && index !== active ) set_active( index )
    }

    const choose = repo => {

        ticked_ref.current = false

        // "Create new project" without a name yet: the field now takes one
        // The old pick goes: Launch (a click outside, ⌘Enter from the message) must never
        // start the agent in the repo that was picked before naming began
        if( repo.kind === `start` ) {
            if( value ) pick( null )
            set_naming( true )
            set_active( 0 )
            return requestAnimationFrame( () => input_ref.current?.focus() )
        }

        pick( repo )
        set_query( `` )
        set_naming( false )
        set_open( false )
        set_editing( false )
    }

    // The list stays as it is, scroll and search included, for the next tick
    const tick = ( repo, index ) => {
        const [ next ] = is_picked( repo ) ? picked.filter( ( { key } ) => key !== repo.key ) : [ ...picked, repo ]
        // Not a pick from outside: the highlight must not jump to the first ticked one
        seen_ref.current = next?.key
        ticked_ref.current = true
        toggle( repo )
        set_active( index )
    }

    // Moving on with exactly what is ticked: a search only looked at adds nothing
    const keep_picked = () => {
        ticked_ref.current = false
        set_query( `` )
        set_open( false )
        // Nothing ticked is still picking
        set_editing( !picked.length )
        done()
    }

    // A pill's × goes with its pill: the focus stays in the form, where ⌘Enter launches
    const drop = repo => {
        toggle( repo )
        requestAnimationFrame( () => chip_ref.current?.focus() )
    }

    const edit = () => {
        set_editing( true )
        requestAnimationFrame( () => input_ref.current?.focus() )
    }

    const keys = event => {

        // ⌘/Ctrl+Enter and ⌘/Ctrl+S belong to the form (launch with the repo already picked), not to the
        // list. Not while a typed search matches nothing, nor while naming a new project (not picked yet):
        // the picked repo is no longer what the person sees
        if( event.metaKey || event.ctrlKey ) {
            const launch_key = event.key === `Enter` || event.key.toLowerCase() === `s`
            if( launch_key && open && ( naming || query && none ) ) {
                event.preventDefault()
                event.stopPropagation()
            }
            return
        }

        if( event.key === `Escape` && ( open || value || naming ) ) {
            // Naming: back to the repo list. Else close the list (or return to the chip), never the sheet
            event.preventDefault()
            event.stopPropagation()
            if( !naming ) return close()
            set_naming( false )
            // Back on the search: the layout effect re-highlights an empty one, a typed one starts at the top
            return set_active( 0 )
        }
        // Several ticked, or just ticked or unticked down to one or none: that stands, whatever is highlighted
        const keeps = !naming && ( several || ticked_ref.current )
        if( event.key === `Enter` ) {
            event.preventDefault()
            const repo = open ? shown[ active ] : value
            if( event.shiftKey && open && can_tick( active ) ) return tick( repo, active )
            if( keeps ) return keep_picked()
            if( repo ) choose( repo )
            return
        }

        // Tab accepts the highlight and moves on (the picker hands focus to the message);
        // Shift+Tab just leaves
        if( event.key === `Tab` ) {
            if( event.shiftKey ) {
                ticked_ref.current = false
                set_naming( false )
                return set_open( false )
            }
            if( keeps ) {
                event.preventDefault()
                return keep_picked()
            }
            // A typed search with no match, or a name with no row to pick, stays put:
            // falling back to the earlier repo would launch in the wrong place
            if( open && ( naming || query ) && none ) return event.preventDefault()
            const repo = open && shown[ active ] || !naming && value
            if( !repo ) return set_open( false )
            event.preventDefault()
            return choose( repo )
        }

        if( ![ `ArrowDown`, `ArrowUp` ].includes( event.key ) ) return
        event.preventDefault()
        if( !open ) return set_open( true )
        ticked_ref.current = false
        set_active( ( active + ( event.key === `ArrowDown` ? 1 : -1 ) + shown.length ) % Math.max( shown.length, 1 ) )
    }

    // Several: how many, and each as a pill to drop
    if( several && !editing ) return <div>
        <Chip>
            <button aria-label={ `Repos: ${ picked.map( repo => repo.name ).join( `, ` ) }, change` } onClick={ edit } ref={ chip_ref } type="button">
                <FolderGit2 aria-hidden="true" strokeWidth={ 1.5 } />
                <span>{ picked.length } repos</span>
            </button>
            <Button $bare $icon aria-label="Clear repos" onClick={ () => {
                pick( null )
                edit()
            } } type="button"
            ><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </Chip>
        <Picked aria-label="Picked repos">
            { ( all_shown ? picked : picked.slice( 0, MAX_PILLS ) ).map( repo => <li key={ repo.key } title={ repo.path }>
                <span>{ repo.name }</span>
                <Button $bare $icon aria-label={ `Remove ${ repo.name }` } onClick={ () => drop( repo ) } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
            </li> ) }
            { picked.length > MAX_PILLS && <li data-more=""><Button $bare onClick={ () => set_all_shown( !all_shown ) } type="button">{ all_shown ? `Show less` : `+${ picked.length - MAX_PILLS } more` }</Button></li> }
        </Picked>
    </div>

    if( value && !editing ) return <Chip>
        <button aria-label={ `${ is_new( value ) ? `New project` : `Repo` }: ${ value.name }, change` } onClick={ edit } ref={ chip_ref } title={ value.path } type="button">
            <RepoIcon repo={ value } />
            <span>{ value.name }</span>
            <small>{ is_new( value ) ? `new git repo · ${ value.path }` : value.path }</small>
        </button>
        <Button $bare $icon aria-label="Clear repo" onClick={ () => {
            pick( null )
            edit()
        } } type="button"
        ><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
    </Chip>

    return <Combo ref={ ref }>
        <label>
            <Search aria-hidden="true" strokeWidth={ 1.5 } />
            <input
                aria-activedescendant={ open && shown[ active ] ? option_id( shown[ active ] ) : undefined }
                aria-autocomplete="list"
                aria-controls="repo-list"
                aria-expanded={ open }
                aria-label={ naming ? `New project name` : `Search repos` }
                // Sheet focuses it right after showModal: the frame below can lose to a busy main thread
                data-autofocus={ start_on_chip ? undefined : true }
                onChange={ event => {
                    ticked_ref.current = false
                    set_query( event.target.value )
                    set_active( 0 )
                    set_open( true )
                    lift()
                } }
                onFocus={ () => {
                    set_open( true )
                    lift()
                    if( !query ) set_active( preferred() )
                } }
                onKeyDown={ keys }
                placeholder={ naming ? `Name the new project` : several ? `${ picked.length } repos` : value ? value.name : `Search repos` }
                ref={ input_ref }
                role="combobox"
                type="search"
                value={ query }
            />
            { /* The list floats over the message: a mouse needs a way on */ }
            { several && open && !naming && <Button $bare onClick={ keep_picked } type="button">Done</Button> }
        </label>
        { open && <ul aria-labelledby="repo-label" aria-multiselectable={ Boolean( toggle ) } id="repo-list" role="listbox">
            { shown.map( ( repo, index ) => <Fragment key={ repo.key }>
                { /* "Recent" labels the repos only: workspace rows above it carry no header */ }
                { !query && index === first_recent && <li role="presentation"><small>Recent</small></li> }
                { !query && index === first_other && <li role="presentation"><small>Other repos</small></li> }
                { /* No repo matches: say so above the create row, not under it */ }
                { repo.kind === `start` && none && <li style={ { color: `var(--muted)`, padding: `0.5rem` } }>No git repos match under { roots.join( `, ` ) }</li> }
                <li data-create={ repo.kind === `start` || undefined } data-repo={ can_tick( index ) || undefined } role="presentation">
                    { /* Keeps the focus in the search: the next key still lands there, a phone's keyboard stays as it was */ }
                    { can_tick( index ) && <button aria-checked={ is_picked( repo ) } aria-label={ `Include ${ repo.name }` } onClick={ () => tick( repo, index ) } onMouseDown={ event => event.preventDefault() } onMouseMove={ event => follow_pointer( event, index ) } role="checkbox" tabIndex={ -1 } title="Pick several repos (⇧Enter)" type="button">
                        <RepoIcon repo={ repo } />
                        <span data-box=""><Check aria-hidden="true" strokeWidth={ 3 } /></span>
                    </button> }
                    <button aria-selected={ is_picked( repo ) } data-active={ index === active } id={ option_id( repo ) } onClick={ () => choose( repo ) } onMouseMove={ event => follow_pointer( event, index ) } role="option" tabIndex={ -1 } type="button">
                        { !can_tick( index ) && <RepoIcon repo={ repo } /> }
                        <span>{ is_new( repo ) ? `Create “${ repo.name }”` : repo.name }</span>
                        { row_detail( repo, roots ).map( ( text, part ) => part && !text ? null : <small key={ part }>{ text }</small> ) }
                        { !toggle && is_picked( repo ) && <Check aria-hidden="true" strokeWidth={ 1.5 } /> }
                    </button>
                </li>
            </Fragment> ) }
            { none && !creates.length && <li style={ { color: `var(--muted)`, padding: `0.5rem` } }>{ empty_note( { naming, name, roots } ) }</li> }
        </ul> }
    </Combo>

}

/**
 * ▾ menu kept inside the sheet, with the app's menu keys (use_menu_keys).
 * Items with `checked` are radios; `divider` draws a hairline above an item.
 * Pass the Check icon yourself to mark the picked one.
 * @param {Object} props
 * @param {string} props.label - Accessible name of the menu
 * @param {Object[]} props.items - `{ id, label, icon, run, hint?, checked?, divider? }`
 * @param {Object} [props.button] - Extra trigger props (`$quiet`, `aria-label`, `disabled`…)
 * @param {string} [props.align='right'] - Edge the list hangs from: `left` or `right`
 * @param {boolean} [props.up=false] - Open above the trigger (scrolls past 16rem)
 * @param {Object} props.children - Trigger contents
 */
function InlineMenu( { label, items, button = {}, align = `right`, up = false, children } ) {

    const [ open, set_open ] = useState( false )
    const anchor_ref = useRef( null )
    const trigger_ref = useRef( null )
    const menu_ref = useRef( null )
    use_menu_keys( { open, close: () => set_open( false ), trigger_ref, menu_ref, anchor_ref, scroll: true } )

    return <MenuBox $align={ align } $up={ up } ref={ anchor_ref }>
        <Button $quiet aria-expanded={ open } aria-haspopup="menu" onClick={ () => set_open( !open ) } ref={ trigger_ref } title={ label } type="button" { ...button }>{ children }</Button>
        { open && <div aria-label={ label } ref={ menu_ref } role="menu" tabIndex={ -1 }>
            { items.map( ( { id, label: text, icon: Icon, run, hint, checked, divider } ) => <Fragment key={ id }>
                { divider && <hr /> }
                <button aria-checked={ checked } onClick={ () => {
                    // Focus back on the trigger first: the item unmounts, and focus on
                    // <body> would miss the form's ⌘/Ctrl+Enter. A run that moves focus wins
                    trigger_ref.current?.focus()
                    set_open( false )
                    run()
                } } role={ checked === undefined ? `menuitem` : `menuitemradio` } type="button"
                >
                    <Icon aria-hidden="true" strokeWidth={ 1.5 } /><span>{ text }</span>{ hint && <small>{ hint }</small> }
                </button>
            </Fragment> ) }
        </div> }
    </MenuBox>

}


// Agent chips in the composer bar: one per agent to launch, + Agent adds one
const Agents = styled.div`
    align-items: center;
    display: flex;
    flex-wrap: wrap;
    gap: 0.375rem;
    justify-content: flex-end;
    min-width: 0;
    /* Panels hang from the whole row's right edge, so they never run off the sheet */
    position: relative;
`

// One agent's settings: agent, model, effort. Beside each other on desktop, stacked on phones
const Settings = styled.div`
    display: grid;
    gap: 0.75rem;
    grid-template-columns: minmax(0, 1fr);
    min-width: 0;
    &[data-tune] { grid-template-columns: minmax(8.5rem, auto) minmax(0, 1fr); }

    /* Suggestions always in view at a fixed height: nothing folds or resizes under a tap */
    [role='listbox'] { box-shadow: none; height: 8.5rem; max-height: none; position: static; }
    small { color: var(--muted); font-size: 0.75rem; }

    > div:first-child { align-content: start; display: grid; }
    &[data-tune] > div:first-child { border-right: 1px solid var(--line); padding-right: 0.5rem; }
    > div:first-child button { align-items: center; background: none; border: 0; border-radius: 0.375rem; color: var(--text); cursor: pointer; display: flex; font: inherit; font-size: 0.875rem; gap: 0.5rem; min-height: 2.25rem; padding: 0 0.5rem; text-align: left; }
    > div:first-child button:hover, > div:first-child button:focus-visible { background: var(--hover); outline: none; }
    > div:first-child button[aria-checked='true'] { background: var(--soft); font-weight: 600; }
    > div:nth-child(2) { align-content: start; display: grid; gap: 0.75rem; min-width: 0; }

    @media (max-width: 47.99rem) {
        &[data-tune] { grid-template-columns: minmax(0, 1fr); }
        /* Two by two: the model list below stays on screen */
        > div:first-child { grid-template-columns: repeat(2, minmax(0, 1fr)); }
        > div:first-child button { min-height: 2.75rem; }
        > div:first-child button svg { height: 1rem; width: 1rem; }
        &[data-tune] > div:first-child { border-bottom: 1px solid var(--line); border-right: 0; padding: 0 0 0.5rem; }
    }
`

// One agent: the pill opens its panel (agent, model, effort); × drops it from the group
const AgentPill = styled.div`
    display: inline-flex;

    > button:first-child small { color: var(--muted); font-size: 0.75rem; font-weight: 400; }
    /* With a ×, the two halves read as one pill */
    &[data-removable] > button:first-child { border-radius: 999px 0 0 999px; padding-right: 0.5rem; }
    &[data-removable] > button:nth-child(2) { border-left: 0; border-radius: 0 999px 999px 0; padding: 0 0.5rem 0 0.375rem; }

    /* Opens downward, into space the sheet can scroll to (upward it overflowed past the
       sheet top on phones). The sheet's scroll-padding clears footer and desktop header */
    > [role='dialog'] {
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.625rem;
        top: calc(100% + 0.375rem);
        box-shadow: 0 12px 32px rgb(0 0 0 / 16%);
        padding: 0.5rem;
        position: absolute;
        right: 0;
        width: min(35rem, calc(100vw - 3rem));
        z-index: 3;
    }
    > [role='dialog']:not([data-tune]) { width: 12rem; }
`

/** Words for a picked model and effort; empty while both are the agent's default. */
const tuning = ( { model, effort } ) => [ model.trim(), effort ].filter( Boolean ).join( ` · ` )

/**
 * A panel under its trigger, inside the sheet: opening moves focus in and the panel into view;
 * Escape folds the panel (never the sheet), as do a tap outside and focus moving on.
 * @param {string} focus - Selector of what takes focus on open
 * @returns {Object} `{ open, set_open, shut, ref, trigger_ref }`; `shut` hands focus back to the trigger
 */
const use_panel = focus => {

    const [ open, set_open ] = useState( false )
    const ref = useRef( null )
    const trigger_ref = useRef( null )
    use_outside( open, ref, () => set_open( false ) )

    const shut = () => {
        set_open( false )
        trigger_ref.current?.focus()
    }

    useEffect( () => {
        if( !open ) return
        ref.current?.querySelector( focus )?.focus()
        // Focus moved by a press folds nothing: its click still has to land where it was
        // aimed, and use_outside folds the panel then
        let by_pointer = false
        const press = () => {
            by_pointer = true
        }
        const release = () => {
            by_pointer = false
        }
        // Captured before the dialog sees it, wherever focus is
        const escape = event => {
            release()
            if( event.key !== `Escape` ) return
            event.preventDefault()
            event.stopPropagation()
            shut()
        }
        // Focus moving elsewhere (Tab-out, another pill) folds it
        const away = event => !by_pointer && !ref.current?.contains( event.target ) && set_open( false )
        // Bring the whole panel on screen once; its size never changes under a tap
        ref.current?.querySelector( `[role='dialog']` )?.scrollIntoView( { block: `nearest` } )
        document.addEventListener( `pointerdown`, press, true )
        document.addEventListener( `click`, release, true )
        // A press that turns into a scroll never clicks
        document.addEventListener( `pointercancel`, release, true )
        document.addEventListener( `keydown`, escape, true )
        document.addEventListener( `focusin`, away )
        return () => {
            document.removeEventListener( `pointerdown`, press, true )
            document.removeEventListener( `click`, release, true )
            document.removeEventListener( `pointercancel`, release, true )
            document.removeEventListener( `keydown`, escape, true )
            document.removeEventListener( `focusin`, away )
        }
    }, [ open ] )

    return { open, set_open, shut, ref, trigger_ref }

}

/** What an agent launches with: the host's defaults, its effort segments, and the words for anything changed. */
const use_tuning = ( entry, isolated ) => {
    // What "default" runs, as the host knows it, so the pickers can name it
    const fallback = default_of( use_model().fleet, entry.agent, isolated )
    const effort_pick = effort_segments( entry.agent, entry.effort, { fallback: fallback.effort } )
    // The hint says what the segments say: an explicit default level reads as the default
    return { fallback, effort_pick, hint: tuning( { model: entry.model, effort: effort_pick.value } ), name: AGENT_NAMES[ entry.agent ] }
}

/**
 * Agent, model and effort of one agent to launch.
 * @param {Object} props
 * @param {Object} props.entry - `{ id, agent, model, effort }`
 * @param {Function} props.change - Receives the next entry
 * @param {Function} props.done - Called after an agent is picked
 * @param {boolean} props.tune - The host takes model/effort on launch
 * @param {boolean} [props.isolated] - The launch ignores host preferences (its own default model)
 */
function AgentSettings( { entry, change, done, tune, isolated = false } ) {

    const ref = useRef( null )
    const { fallback, effort_pick, name } = use_tuning( entry, isolated )
    const model_ok = !entry.model.trim() || MODEL_ID.test( entry.model.trim() )

    // Another agent's model and effort mean nothing here
    const pick = agent => {
        change( agent === entry.agent ? entry : { ...entry, agent, model: ``, effort: `` } )
        done()
    }

    // Arrows walk the agents (two columns on phones)
    const keys = event => {
        const step = { ArrowDown: 1, ArrowRight: 1, ArrowUp: -1, ArrowLeft: -1 }[ event.key ]
        const radios = [ ...ref.current.querySelectorAll( `[role='radio']` ) ]
        const at = radios.indexOf( document.activeElement )
        if( at < 0 || !step ) return
        event.preventDefault()
        radios[ ( at + step + radios.length ) % radios.length ].focus()
    }

    return <Settings data-tune={ tune ? true : undefined }>
        <div aria-label="Agent" onKeyDown={ keys } ref={ ref } role="radiogroup">
            { AGENTS.map( agent => <button aria-checked={ agent === entry.agent } key={ agent } onClick={ () => pick( agent ) } role="radio" type="button">
                { agent === entry.agent ? <Check aria-hidden="true" strokeWidth={ 1.5 } /> : <Bot aria-hidden="true" strokeWidth={ 1.5 } /> }{ AGENT_NAMES[ agent ] }
            </button> ) }
        </div>
        { tune && <div>
            <Field>
                <label htmlFor={ `model-${ entry.id }` }>Model</label>
                <ModelPicker agent={ entry.agent } change={ model => change( { ...entry, model } ) } default_model={ fallback.model } id={ `model-${ entry.id }` } inline placeholder={ `${ name } default` } valid={ model_ok } value={ entry.model } />
            </Field>
            { EFFORTS[ entry.agent ]?.length > 0 && <Field><span>Effort</span><Levels><Segmented change={ effort => change( { ...entry, effort } ) } label="Effort" options={ effort_pick.options } value={ effort_pick.value } /></Levels></Field> }
            { /* The bottom line carries the model error: nothing above it moves under a tap */ }
            <small role={ model_ok ? undefined : `alert` } style={ model_ok ? undefined : { color: `var(--danger)` } }>{ !model_ok ? `One model id, no spaces` : fallback.model ? `Default tracks the current default; a picked model is pinned` : `Default = what ${ name } picks on its own` }</small>
        </div> }
    </Settings>

}

/**
 * One agent to launch, as a pill: its name, and its model · effort only once
 * changed from the default. Tap opens a panel to switch agent, model, effort.
 * @param {Object} props - As AgentSettings, plus:
 * @param {Function} [props.remove] - Drop this agent (shown when there are several)
 */
function AgentChip( { entry, change, remove, tune, isolated = false } ) {

    // Focus lands on the checked agent, as in a menu
    const { open, set_open, shut, ref, trigger_ref } = use_panel( `[role='radio'][aria-checked='true']` )
    const { hint, name } = use_tuning( entry, isolated )

    return <AgentPill data-removable={ remove ? true : undefined } ref={ ref }>
        <Button $quiet aria-expanded={ open } aria-haspopup="dialog" aria-label={ `Agent: ${ name }${ hint ? `, ${ hint }` : `` }` } onClick={ () => set_open( !open ) } ref={ trigger_ref } type="button">
            { name }{ hint && <small>{ hint }</small> }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
        </Button>
        { remove && <Button $quiet $icon aria-label={ `Remove ${ name }` } onClick={ remove } title={ `Remove ${ name }` } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button> }
        { open && <div aria-label={ `${ name } settings` } data-tune={ tune ? true : undefined } role="dialog">
            <AgentSettings change={ change } done={ shut } entry={ entry } isolated={ isolated } tune={ tune } />
        </div> }
    </AgentPill>

}

// ── Phone: repo and agent side by side, the message box keeps only ⚡ and the microphone ──

// Around the repo on desktop too: turning a phone must not remount a half-typed search
const Pair = styled.div`
    display: grid;
    grid-template-columns: minmax(0, 1fr);

    @media (max-width: 47.99rem) {
        align-items: start;
        container-type: inline-size;
        gap: 0.625rem;
        grid-template-columns: minmax(0, 1fr) fit-content(50%);

        /* The repo's path gives way to its name: the footer still says where it runs */
        ${ Chip } small { display: none; }
        /* The open repo list spans the sheet, not its half of the line */
        ${ Combo } ul, ${ Picked } { width: 100cqw; }
    }
`

// No box of its own: the field takes the pair's right half, its open panel the line below
const AgentBox = styled.div`
    display: contents;

    > ${ Field } > button {
        align-items: center;
        background: var(--soft);
        border: 1px solid var(--line);
        border-radius: 0.5rem;
        color: var(--text);
        cursor: pointer;
        display: flex;
        font: inherit;
        gap: 0.5rem;
        min-height: 2.625rem;
        padding: 0 0.75rem;
        width: 100%;
    }
    > ${ Field } > button:focus-visible { border-color: var(--accent); box-shadow: 0 0 0 5px var(--halo); outline: 2px solid transparent; }
    /* The model gives way first, a long name (large text) after it */
    > ${ Field } > button span { min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > ${ Field } > button small { color: var(--muted); flex-shrink: 1000; font-size: 0.75rem; min-width: 0; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > ${ Field } > button svg { color: var(--muted); flex-shrink: 0; height: 1rem; width: 1rem; }

    /* In the flow, as the repo list: the sheet grows and scrolls with it, Launch stays in view */
    > [role='dialog'] {
        background: var(--surface);
        border: 1px solid var(--line);
        border-radius: 0.625rem;
        display: grid;
        gap: 0.25rem;
        grid-column: 1 / -1;
        grid-template-columns: minmax(0, 1fr);
        padding: 0.5rem;
        /* The sheet's own header is sticky */
        scroll-margin-top: 4rem;
    }
    hr { border: 0; border-top: 1px solid var(--line); margin: 0.25rem 0; width: 100%; }
`

// One agent of several: tap for its settings, × drops it
const AgentLine = styled.div`
    align-items: center;
    display: flex;
    gap: 0.5rem;
    scroll-margin-top: 4rem;

    /* Already finger-sized: no hit area over the settings right below */
    > button::before { inset-block: 0; }
    > button:first-child { flex: 1; justify-content: flex-start; min-height: 2.75rem; min-width: 0; padding: 0 0.5rem; }
    > button:first-child small { color: var(--muted); font-size: 0.75rem; font-weight: 400; margin-left: auto; overflow: hidden; text-overflow: ellipsis; white-space: nowrap; }
    > button:first-child svg { transition: transform 160ms ease; }
    > button[aria-expanded='true'] svg { transform: rotate(180deg); }
`

// Where focus lands in the agent panel: the checked agent, or the first of several
const PANEL_FOCUS = `[role='radio'][aria-checked='true'], [data-agent]`

/** A row of the phone's agent panel, its settings folded below it. */
function AgentRow( { entry, open, toggle, remove, change, tune, isolated } ) {
    const { hint, name } = use_tuning( entry, isolated )
    return <div>
        <AgentLine>
            <Button $bare aria-expanded={ open } aria-label={ `Agent: ${ name }${ hint ? `, ${ hint }` : `` }` } data-agent={ entry.id } onClick={ toggle } type="button">
                { name }<small>{ hint || ( tune ? `default model` : `` ) }</small><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
            </Button>
            <Button $bare $icon aria-label={ `Remove ${ name }` } onClick={ remove } type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></Button>
        </AgentLine>
        { open && <AgentSettings change={ change } done={ toggle } entry={ entry } isolated={ isolated } tune={ tune } /> }
    </div>
}

/**
 * Every agent to launch behind one field, for phones: `Claude`, or `Claude +1`.
 * One agent opens straight on its settings; several are rows, one unfolded at a time.
 * @param {Object} props
 * @param {Object[]} props.agents - Entries, as AgentSettings takes them
 * @param {Function} props.change - `( index, entry )`
 * @param {Function} props.remove - `( index )`
 * @param {Function} [props.add] - Adds an agent and returns its id; left out where one is all there is
 * @param {boolean} props.busy - Launching: nothing changes any more
 * @param {boolean} props.tune
 * @param {boolean} [props.isolated]
 */
function AgentField( { agents, change, remove, add, busy, tune, isolated = false } ) {

    const { open, set_open, shut, ref, trigger_ref } = use_panel( PANEL_FOCUS )
    const [ unfolded, set_unfolded ] = useState( null )
    const { hint, name } = use_tuning( agents[ 0 ], isolated )
    const several = agents.length > 1

    // Rows come and go under the finger: focus stays in the panel, or it would fold
    // An unfolding row goes to the top of the sheet, so its settings have room below it
    const focus_row = ( id, top = false ) => requestAnimationFrame( () => {
        const row = ref.current?.querySelector( id ? `[data-agent='${ id }']` : PANEL_FOCUS )
        row?.focus()
        if( top ) row?.parentElement.scrollIntoView( { block: `start` } )
    } )

    const drop = index => {
        remove( index )
        set_unfolded( null )
        focus_row()
    }
    // The new one unfolds: which agent it is comes next
    const extend = () => {
        const id = add()
        set_unfolded( id )
        focus_row( id, true )
    }

    const toggle = id => {
        const opens = unfolded !== id
        set_unfolded( opens ? id : null )
        focus_row( id, opens )
    }

    const shared = { tune, isolated }
    // Starts as it reads on screen (voice control), then names the rest
    const label = several ? `Agents: ${ name } +${ agents.length - 1 } (${ agents.slice( 1 ).map( entry => AGENT_NAMES[ entry.agent ] ).join( `, ` ) })` : `Agent: ${ name }${ hint ? `, ${ hint }` : `` }`

    return <AgentBox aria-busy={ busy } aria-label="Agents" inert={ busy || undefined } ref={ ref } role="group">
        <Field>
            <span>{ several ? `Agents` : `Agent` }</span>
            <button aria-expanded={ open } aria-haspopup="dialog" aria-label={ label } onClick={ () => {
                set_unfolded( null )
                set_open( !open )
            } } ref={ trigger_ref } type="button"
            >
                <span>{ name }{ several && ` +${ agents.length - 1 }` }</span>{ !several && hint && <small>{ hint }</small> }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
            </button>
        </Field>
        { open && <div aria-label={ several ? `Agents to launch` : `${ name } settings` } role="dialog">
            { several
                ? agents.map( ( entry, index ) => <AgentRow change={ next => change( index, next ) } entry={ entry } key={ entry.id } open={ unfolded === entry.id } remove={ () => drop( index ) } toggle={ () => toggle( entry.id ) } { ...shared } /> )
                : <AgentSettings change={ next => change( 0, next ) } done={ shut } entry={ agents[ 0 ] } { ...shared } /> }
            { add && <>
                <hr />
                <AgentLine><Button $bare aria-label="Add an agent" onClick={ extend } type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } />Add an agent</Button></AgentLine>
            </> }
        </div> }
    </AgentBox>

}

/** A fresh agent entry; ids keep React keys and field ids apart. */
// As the protocol: the host starts a queued launch's agents together, or not yet
const MAX_QUEUED_AGENTS = 6

const agent_entry = agent => ( { id: new_request_id(), agent, model: ``, effort: `` } )

/**
 * Searchable model combobox: pick from the agent's suggested models or type
 * any CLI model id. Inline listbox keeps it inside the modal <dialog>.
 * @param {Object} props
 * @param {string} props.id - Input id (paired with its <label>)
 * @param {string} props.agent - Current agent key
 * @param {string} props.value - Current model value ('' = default)
 * @param {Function} props.change - Receives the next model value
 * @param {string} props.placeholder - Shown when empty (also the Default row label)
 * @param {string} [props.default_model] - The model "default" runs today: named on the Default row
 * @param {boolean} props.valid - False marks the input invalid
 * @param {boolean} [props.inline] - Suggestions always shown (inside a panel), never a dropdown
 */
function ModelPicker( { id, agent, value, change, placeholder, default_model = null, valid, inline = false } ) {

    const [ open, set_open ] = useState( false )
    // Clicking the chevron shows every suggestion even when a custom model id is typed
    const [ show_all, set_show_all ] = useState( false )
    const [ active, set_active ] = useState( -1 )
    const ref = useRef( null )
    const input_ref = useRef( null )
    // Suppresses the focus handler when pick()/clear/toggle programmatically returns focus
    const suppress_focus = useRef( false )
    // Only scroll the highlighted row into view on keyboard movement
    const scroll_active = useRef( false )

    const close_list = () => {
        set_open( false )
        set_show_all( false )
        set_active( -1 )
    }
    use_outside( open, ref, close_list )

    // Switching agents clears any stale highlight index
    useEffect( () => {
        set_active( -1 )
        set_show_all( false )
    }, [ agent ] )

    // The host's live catalog (Codex's own, newest first) beats the built-in list
    const { fleet } = use_model()
    const published = fleet?.models?.[ agent ]
    // The default slug is always pinnable, even when the catalog doesn't list it (a config.toml pick)
    const listed = published?.length ? published : MODELS[ agent ] || []
    const suggestions = default_model && !listed.includes( default_model ) ? [ default_model, ...listed ] : listed
    // "default" by name (`Codex default · gpt-6.3-astra`): it follows the default, while the
    // same slug listed below pins it
    const default_label = default_model ? `${ placeholder } · ${ default_model }` : placeholder
    const trimmed = value.trim()
    const query = trimmed.toLowerCase()
    // Picking an already-suggested value or toggling via the chevron still shows the full list
    const filtering = !show_all && Boolean( query ) && !suggestions.includes( trimmed )
    // The default row matches on its words, never the slug: typing `astra` finds the pinnable row first
    const default_matches = !filtering || placeholder.toLowerCase().includes( query ) || `default`.includes( query )
    const items = [
        ...default_matches ? [ { value: ``, label: default_label, is_default: true } ] : [],
        ...suggestions.filter( model => !filtering || model.toLowerCase().includes( query ) ).map( model => ( { value: model, label: model, is_default: false } ) ),
    ]
    // A list that changes under the highlight (fleet refresh, agent switch) drops it: Enter never picks a moved row
    const items_key = items.map( item => `${ item.value }\0${ item.label }` ).join( `\n` )
    useEffect( () => set_active( -1 ), [ items_key ] )

    // Inline: always mounted at its fixed height, even with no match, so nothing below it moves
    const list_open = inline ||  open && items.length > 0 

    // Keep the keyboard-highlighted option visible inside the scrollable list
    useEffect( () => {
        if( !scroll_active.current ) return
        scroll_active.current = false
        const list = ref.current?.querySelector( `ul` )
        const item = list?.querySelector( `[data-active='true']` )
        if( !list_open || !item ) return
        const top = item.getBoundingClientRect().top - list.getBoundingClientRect().top + list.scrollTop
        if( top < list.scrollTop ) list.scrollTop = top
        else if( top + item.offsetHeight > list.scrollTop + list.clientHeight ) list.scrollTop = top + item.offsetHeight - list.clientHeight
    }, [ active, list_open ] )

    const focus_silently = () => {
        suppress_focus.current = true
        input_ref.current?.focus()
        suppress_focus.current = false
    }

    const pick = next => {
        // Inline: a tap on a suggestion never focuses the box (that raises a phone's keyboard)
        const refocus = !inline || document.activeElement === input_ref.current
        change( next )
        close_list()
        if( refocus ) focus_silently()
    }

    const keys = event => {
        // ⌘/Ctrl+Enter and ⌘/Ctrl+S belong to the form
        if( event.metaKey || event.ctrlKey ) return

        if( event.key === `Escape` && list_open && !inline ) {
            event.preventDefault()
            event.stopPropagation()
            return close_list()
        }
        // Bare Enter never submits the form (⌘/Ctrl+Enter launches): pick highlighted option or close the list
        if( event.key === `Enter` ) {
            event.preventDefault()
            if( list_open && active >= 0 && items[ active ] ) return pick( items[ active ].value )
            return close_list()
        }
        if( ![ `ArrowDown`, `ArrowUp` ].includes( event.key ) ) return
        if( !items.length ) return
        event.preventDefault()
        scroll_active.current = true
        if( !open ) {
            set_open( true )
            set_active( event.key === `ArrowDown` ? 0 : items.length - 1 )
            return
        }
        const delta = event.key === `ArrowDown` ? 1 : -1
        set_active( active < 0 ? delta > 0 ? 0 : items.length - 1 : ( active + delta + items.length ) % items.length )
    }

    return <ModelCombo $invalid={ !valid } onBlur={ event => !ref.current?.contains( event.relatedTarget ) && close_list() } onKeyDown={ keys } ref={ ref }>
        <div>
            <input
                aria-activedescendant={ list_open && active >= 0 && items[ active ] ? `${ id }-opt-${ active }` : undefined }
                aria-autocomplete="list"
                aria-controls={ list_open ? `${ id }-list` : undefined }
                aria-expanded={ list_open }
                aria-invalid={ !valid }
                autoComplete="off"
                id={ id }
                maxLength={ 64 }
                onChange={ event => {
                    change( event.target.value )
                    set_open( true )
                    set_show_all( false )
                    set_active( -1 )
                } }
                onClick={ () => set_open( true ) }
                onFocus={ () => {
                    if( !suppress_focus.current ) set_open( true )
                } }
                placeholder={ default_label }
                ref={ input_ref }
                role="combobox"
                spellCheck={ false }
                type="text"
                value={ value }
            />
            { value && <button aria-label="Clear model" onClick={ () => pick( `` ) } onMouseDown={ event => event.preventDefault() } tabIndex={ -1 } title="Use default" type="button"><X aria-hidden="true" strokeWidth={ 1.5 } /></button> }
            { !inline && <button aria-expanded={ list_open } aria-label="Model suggestions" onClick={ () => {
                if( list_open ) close_list()
                else {
                    set_show_all( true )
                    set_open( true )
                    set_active( -1 )
                }
                focus_silently()
            } } onMouseDown={ event => event.preventDefault() } tabIndex={ -1 } type="button"
            ><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></button> }
        </div>
        { list_open && <ul aria-label="Model suggestions" id={ `${ id }-list` } role="listbox" tabIndex={ -1 }>
            { items.map( ( item, index ) => {
                const selected = trimmed === item.value
                return <li key={ item.value || `__default` } role="presentation">
                    <button
                        aria-selected={ selected }
                        data-active={ index === active }
                        data-default={ item.is_default || undefined }
                        id={ `${ id }-opt-${ index }` }
                        onClick={ () => pick( item.value ) }
                        onMouseDown={ event => event.preventDefault() }
                        role="option"
                        tabIndex={ -1 }
                        type="button"
                    >
                        <span>{ item.label }</span>
                        { selected && <Check aria-hidden="true" strokeWidth={ 1.5 } /> }
                    </button>
                </li>
            } ) }
            { !items.length && <li role="presentation"><small>No matching suggestions · any model id works</small></li> }
        </ul> }
    </ModelCombo>

}

/**
 * New thread: repo (preselected from the open thread or the most recent one),
 * then the first message as a composer: ⚡ saved prompt pill (fills the message)
 * and Agent ▾ in its bar. Mode and switch chips (YOLO, Clone, Loop, Docker, Devices)
 * stay in view; Advanced holds name, preset, AGENTS.md, host, ports, env, account, DNS. Launch sits
 * in a sticky footer; ⌘/Ctrl+Enter or ⌘/Ctrl+S launches from anywhere. One `launch` request per
 * agent. Several repos: one `queue_launch` each, and nothing that ties their threads together;
 * ▾ beside Launch queues it instead (after threads or pull requests close, or at a time);
 * the page stays put and the thread appears in the sidebar and board right away.
 * @param {Object} props
 * @param {Object} props.prefill - `{ repo_key? }` from a repo header "+", `{ queued }`, a queued launch to edit, or `{ use_up }`, the
 *   subscription to start on before it resets (resets.js)
 */
export function NewThreadSheet( { prefill } ) {

    const { fleet, usage, rows, history, prefs, me, queued, users } = use_model()
    const desktop = use_desktop()
    // Edit: the queued launch as it was when the sheet opened
    const [ editing ] = useState( () => prefill?.queued || null )
    const { pathname } = useLocation()
    // A colleague launches only in the folders they were granted, and never makes new projects
    const grants = grants_of( me )
    const repos = granted_repos( fleet?.repos || [], grants )

    // Likely repo: explicit prefill, else the open thread's, else the most recent
    const open_thread = pathname.match( /^\/t\/([^/]+)/ )?.[ 1 ]
    const open_repo = [ ...rows || [], ...history || [] ].find( thread => thread.thread_id === open_thread )?.repo_key
    const likely = editing?.launch.repo_key || prefill?.repo_key || open_repo || [ ...repos ].sort( by_recency ).find( repo => repo.recent_at )?.key || null

    const [ repo_keys, set_repo_keys ] = useState( editing?.launch.project || !likely ? [] : [ likely ] )
    // A "Create new project" pick: made on the host at Launch, so it is not in the fleet yet
    const [ fresh, set_fresh ] = useState( () => editing?.launch.project ? new_project( editing.launch.root, editing.launch.project ) : null )
    // "Add an agent" to a group: the next agent is one the group doesn't run yet
    const [ group ] = useState( () => prefill?.group || null )
    const group_rows = group ? group_members( rows || [], group ) : []
    const [ agents, set_agents ] = useState( () => {
        if( editing ) return editing.agents.map( ( { agent, model, effort } ) => ( { ...agent_entry( agent ), model: model || ``, effort: effort || `` } ) )
        const taken = group_rows.map( row => row.session?.agent )
        return [ agent_entry( group ? AGENTS.find( value => !taken.includes( value ) ) || `claude` : prefill?.use_up?.agent || `claude` ) ]
    } )
    // An edited one names its files in its message: they show as files, not as text
    const [ before ] = useState( () => read_files( editing?.launch.message || prefill?.message || `` ) )
    const [ message, set_message ] = useState( before.text )
    const kept_files = useState( () => before.files.map( ( file, index ) => ( { ...file, key: `${ index }-${ file.line }` } ) ) )
    const [ options, set_options ] = useState( () => editing ? options_of_fields( editing.launch ) : { ...launch_defaults(), account: prefill?.use_up?.account || null } )
    const [ name, set_name ] = useState( () => editing?.launch.name || `` )
    const [ preset_id, set_preset_id ] = useState( () => editing?.launch.preset_id || null )
    // What it waits for (modules/launch_when.js); null launches now
    const name_of = use_name_of()
    // (one that was to start right away waits for nothing but room)
    const [ when, set_when ] = useState( () => editing && editing.when.at !== RIGHT_AWAY.at ? draft_of( editing.when ) : null )
    const [ first_when ] = useState( when )
    // The last queue request per repo, until the host answers it
    const attempts_ref = useRef( {} )
    const [ busy, set_busy ] = useState( false )
    const [ away, set_away ] = useState( false )
    const files = use_attachments( { state: kept_files, sending: busy } )
    const takes_files = Boolean( fleet?.host_features?.includes( `message_files` ) )
    const can_attach = takes_files && !options.host
    const { dragging, box: drop_box, paste } = use_drop( { enabled: can_attach && !busy, add: files.add } )
    // Speak the first message instead of typing it
    const { recording, held } = use_voice( NEW_THREAD )

    const close = () => close_sheet( prefill )
    // Each gets its own threads. The first one stands in where a single repo is meant
    const picked_repos = fresh ? [ fresh ] : [ ...new Set( repo_keys.map( key => repos.find( repo => repo.key === key || repo.path === key ) ).filter( Boolean ) ) ]
    const [ known_repo ] = picked_repos
    const many_repos = picked_repos.length > 1
    // Several repos go through the host's queue: it starts them as there is room, where a direct
    // launch is refused once too much runs, after the sheet has closed
    const can_queue = Boolean( fleet?.host_features?.includes( `launch_queue` ) )
    // An edit changes one queued launch, and an added agent joins one group: both stay in one repo
    const can_pick_many = can_queue && !editing && !group
    const message_ref = useRef( null )

    // A repo header "+" names a known repo: start on its chip, typing the message.
    // Decided once at open; a stale or not-yet-loaded key falls back to the search
    const [ prefilled ] = useState( () => Boolean( ( prefill?.repo_key || editing ) && known_repo ) )
    useEffect( () => {
        if( !prefilled ) return
        const frame = requestAnimationFrame( () => message_ref.current?.focus() )
        return () => cancelAnimationFrame( frame )
    }, [] )

    // The fleet can land after the sheet opened: preselect then, once.
    // Focus stays on the repo search, where Enter/Tab confirm the preselect
    const seeded_ref = useRef( false )
    useEffect( () => {
        if( seeded_ref.current || !likely || !repos.length ) return
        seeded_ref.current = true
        if( !repo_keys.length ) set_repo_keys( [ likely ] )
    }, [ likely, repos.length ] )

    // Several agents launch as one group, each with its own model and effort (newer hosts)
    const can_group = Boolean( fleet?.host_features?.includes( `groups` ) )
    const can_tune = Boolean( fleet?.host_features?.includes( `launch_model` ) )
    const several = agents.length > 1
    // Switch rules follow the strictest agent: host runtime is Claude/Codex only
    const agent = agents.find( entry => !HOST_AGENTS.includes( entry.agent ) )?.agent || agents[ 0 ]?.agent || `claude`
    // An account belongs to one agent: only a single-agent launch can pick one
    // Codex on the host runtime always uses the computer's own login
    const own_login = Boolean( fleet?.subscriptions ) && options.host && agent === `codex`
    // One without a name is the host's own login: picked by hand, the launch has to say so
    const accounts = several || own_login ? [] : launch_accounts( fleet, usage, agent )
        .map( entry => entry.account ? entry : { ...entry, account: OWN_LOGIN, label: AGENT_NAMES[ agent ] } )
    // Said for as long as that subscription is the one picked
    const { use_up } = prefill || {}
    const uses_up = use_up && !several && !own_login && agent === use_up.agent && options.account === use_up.account && time_left( use_up.resets_at )
    // Dispatchers before 2.38.0 refuse devices, host, ports and env keys
    const rich = Boolean( fleet?.host_features?.includes( `launch_options` ) )
    // Every preset: this repo's first, others labelled with their repo (picking one switches repo)
    const presets = ( fleet?.presets || [] )
        .map( preset => ( { ...preset, repo_label: preset.repo_key === known_repo?.key ? null : repos.find( repo => repo.key === preset.repo_key )?.name } ) )
        .sort( ( first, second ) => Boolean( first.repo_label ) - Boolean( second.repo_label ) )
    // Workspaces can't be cloned (it would copy every repo), nor can an empty new project: no switch, never sent on
    const workspace = is_workspace( known_repo )
    const uncloneable = repo => is_workspace( repo ) || is_new( repo )
    const no_clone = picked_repos.length > 0 && picked_repos.every( uncloneable )
    // Only dispatchers that advertise it can mkdir + git init a new project
    const can_create = !grants && Boolean( fleet?.host_features?.includes( `new_project` ) )
    // The admin's own checkouts, one repo at a time
    const has_remote = !grants && known_repo && !many_repos && !no_clone && Boolean( fleet?.host_features?.includes( `repo_sync` ) )
    const preset = presets.find( entry => entry.id === preset_id )

    // Saved prompts, as in the thread composer — tracked separately via `last_launch_prompt`
    // so picking a prompt in a running thread never moves the New thread pill (and vice versa).
    // Older dispatchers without `launch_prompt` fall back to `last_prompt`.
    const prompts = prefs?.prompts || []
    const can_prompt = fleet?.host_features?.includes( `prompts` )
    const separate_prompt = Boolean( fleet?.host_features?.includes( `launch_prompt` ) )
    const last_prompt_id = separate_prompt ? prefs?.last_launch_prompt : prefs?.last_prompt
    // The bundled ones (remindme, safeclose) are for a running thread: here they wait in the menu
    const current_prompt = prompts.find( prompt => prompt.id === last_prompt_id ) || prompts.find( prompt => !prompt.id.startsWith( `default-` ) )

    // Another repo. Picked threads stay: they are the same threads. Its pull requests are
    // other ones, so picked numbers are asked for again; "all" follows the repo
    const last_repo_ref = useRef( null )
    useEffect( () => {
        if( known_repo ) last_repo_ref.current = known_repo.key
    }, [ known_repo?.key ] )
    const pick_repo = repo => {
        const makes_new = is_new( repo )
        set_fresh( makes_new ? repo : null )
        set_repo_keys( makes_new || !repo ? [] : [ repo.key ] )
        // Cleared to pick again: nothing changes until something else is picked
        if( !when || !repo || repo.key === last_repo_ref.current ) return
        const no_place = makes_new || is_workspace( repo )
        if( when.kind === `threads` && when.all ) set_when( { ...when, everywhere: makes_new || Boolean( when.everywhere && last_repo_ref.current && !fresh ) } )
        if( when.kind === `pulls` && no_place ) {
            // Never a launch by surprise: it still waits, for the threads there
            set_when( { ...draft_when( `threads` ), everywhere: makes_new } )
            toast( `No pull requests there: it waits for open threads instead` )
        } else if( when.kind === `pulls` && !when.all ) set_when( { ...when, numbers: [] } )
    }

    // Tick or untick one of several. A preset belongs to one repo, and so do pull requests
    const toggle_repo = repo => {
        set_preset_id( null )
        // The first tick is an ordinary pick
        if( !picked_repos.length || fresh ) return pick_repo( repo )
        const keys = toggled( picked_repos.map( ( { key } ) => key ), repo.key )
        set_repo_keys( keys )
        if( keys.length < 2 ) return
        // Waiting for every repo would have them wait for each other, one after the other
        // (kept while single threads are picked, it would count again once those are unticked)
        if( when?.kind === `threads` && when.everywhere ) {
            set_when( { ...when, everywhere: false } )
            if( when.all ) toast( `Each repo waits for its own threads` )
        }
        if( when?.kind !== `pulls` ) return
        set_when( draft_when( `threads` ) )
        toast( `Pull requests are for one repo: it waits for open threads instead` )
    }

    // A pick fills the message (appended below anything typed); Launch starts it
    const use_prompt = prompt => {
        // Trailing whitespace goes; leading indentation (a Markdown code block) stays
        const body = prompt.body.trimEnd()
        // Only trailing newlines go: two trailing spaces are a Markdown line break
        set_message( current => current.trim() ? `${ current.replace( /\n+$/, `` ) }\n\n${ body }` : body )
        // Always: another device may have moved the default since
        patch_prefs( separate_prompt ? { last_launch_prompt: prompt.id } : { last_prompt: prompt.id } )
        requestAnimationFrame( () => {
            const box = message_ref.current
            box?.focus()
            box?.setSelectionRange( box.value.length, box.value.length )
        } )
    }
    const prompt_items = [
        // Actions, not radios: a check only marks the pill's current prompt
        ...prompts.map( prompt => ( { id: `prompt-${ prompt.id }`, label: prompt.name, hint: prompt_hint( prompt ), icon: prompt === current_prompt ? Check : Zap, run: () => use_prompt( prompt ) } ) ),
        { id: `prompts-edit`, label: `Edit prompts…`, icon: Pencil, divider: prompts.length > 0, run: () => set_ui( { prompts: true } ) },
    ]
    // An agent changed, added or dropped: its account override goes; host runtime is Claude/Codex only
    const set_agent_list = next => {
        set_agents( next )
        const keeps = next.length === 1 && agents.length === 1 && next[ 0 ].agent === agents[ 0 ].agent
        if( keeps ) return
        set_options( { ...options, account: null, ...next.some( entry => !HOST_AGENTS.includes( entry.agent ) ) && { host: false } } )
    }
    const change_agent = ( index, entry ) => set_agent_list( agents.map( ( current, at ) => at === index ? entry : current ) )
    // + Agent: the first one not picked yet (a second Claude with another model is a pick away)
    const add_agent = () => {
        const entry = agent_entry( AGENTS.find( value => !agents.some( other => other.agent === value ) ) || `claude` )
        set_agent_list( [ ...agents, entry ] )
        return entry.id
    }
    const remove_agent = index => set_agent_list( agents.filter( ( _, at ) => at !== index ) )
    const models_ok = agents.every( entry => !entry.model.trim() || MODEL_ID.test( entry.model.trim() ) )
    // Picking the checked preset again clears it; one from another repo switches repo
    const preset_items = presets.map( entry => ( { id: entry.id, label: entry.label, hint: entry.repo_label || undefined, icon: entry.id === preset_id ? Check : Sparkles, checked: entry.id === preset_id, run: () => {
        set_preset_id( entry.id === preset_id ? null : entry.id )
        if( entry.id === preset_id ) return
        pick_repo( repos.find( repo => repo.key === entry.repo_key ) || { key: entry.repo_key } )
    } } ) )

    // One request per agent and repo; a group id ties one repo's agents together (Add an agent
    // reuses the group's). Every repo has its own: threads in different repos are not related.
    // Built once: the size check measures exactly what Launch sends
    const group_ids_ref = useRef( {} )
    const group_of = repo => editing?.launch.group || group || ( group_ids_ref.current[ repo.key ] ||= new_request_id() )
    // Agents already launched from this sheet (a refusal mid-group): the rest still join their group
    const [ launched, set_launched ] = useState( [] )
    const options_for = repo => ( { ...options, ...uncloneable( repo ) && { clone: false }, ...own_login && { account: null } } )
    const base_of = repo => ( {
        // A new project goes by name and root: the host makes it (every agent of a group lands in it)
        ...fresh ? { project: fresh.name, root: fresh.root } : { repo_key: repo.key },
        ...rich ? request_fields( options_for( repo ), { offered: mounts_of( fleet ).map( mount => mount.name ) } ) : legacy_fields( options_for( repo ) ),
        ...name.trim() && { name: name.trim() },
        ...message.trim() && { message: with_kept_files( message, files.items ) },
        ...preset_id && { preset_id },
        ...can_group && ( several || group || editing?.launch.group || launched.includes( repo.key ) ) && { group: group_of( repo ) },
    } )
    // Host runtime always reads host preferences (request_fields drops the switch there)
    const isolated = !options.host && options.ignore_host_agents_md
    const agent_fields = entry => ( {
        agent: entry.agent,
        ...can_tune && entry.model.trim() && { model: entry.model.trim() },
        // The default level goes as no pick, as the segments show it
        ...can_tune && entry.effort && entry.effort !== default_of( fleet, entry.agent, isolated ).effort && { effort: entry.effort },
    } )
    const places = picked_repos.map( repo => ( { repo, base: base_of( repo ) } ) )
    // Launched directly, each agent is a request of its own
    const requests = known_repo ? agents.map( entry => ( { ...places[ 0 ].base, ...agent_fields( entry ) } ) ) : []

    // The host refuses a first message over its cap or with control characters: say so before Launch does.
    // The web server also caps the whole request (17 KiB), where newlines and quotes count double once
    // JSON-escaped: measure the exact body Launch would send
    // The host names the files under the text: they share its room
    const bytes = encode( message ) + files_bytes( files.items )
    // New ones travel beside the message, one list for every agent and repo
    const new_files = wire_files( files.items )
    const along = new_files.length ? { files: new_files } : {}
    // Queued, one request per repo carries every agent: `launch` holds what they share
    const live_entry = editing && moved_on( editing, queued.find( entry => entry.id === editing.id ) )
    const queue_fields = ( stored, { base } ) => ( { when: stored, launch: base, agents: agents.map( agent_fields ), ...editing && { replaces: editing.id, rev: ( live_entry || editing ).rev } } )
    const now = Date.now()
    const stored_when = when && when_of( when, now )
    // Edited to start now: due at once, through the same queue. A repo whose request was never answered
    // stays there too (a direct launch beside it could start it twice), and so do the last of several
    const [ stays_queued, set_stays_queued ] = useState( false )
    const queues = Boolean( when || editing || many_repos || stays_queued )
    // The largest request stands in for all of them
    const largest = ( queues ? places.map( place => queue_fields( stored_when || RIGHT_AWAY, place ) ) : requests )
        .reduce( ( most, fields ) => Math.max( most, encode( JSON.stringify( host_op( queues ? `queue_launch` : `launch`, { ...fields, ...along, request_id: REQUEST_ID_SIZED } ).body ) ) ), 0 )
    const body_too_big = largest > MAX_REQUEST_BYTES
    const unsafe = UNSAFE_TEXT.test( message )
    const message_invalid = bytes > MAX_TEXT_BYTES || body_too_big || unsafe
    // Launch is off for the message, a bad model id, or a bad port (Advanced may be folded): the footer says which
    // Host runtime sends no ports: a bad draft there holds nothing
    const ports_invalid = options.ports_invalid && !options.host
    // Fixed host ports bind once: a second container on the same port would fail to start
    const ports_shared = ( several || many_repos || Boolean( group ) ) && !options.host && ( options.ports || [] ).length > 0
    const crowded = queues && agents.length > MAX_QUEUED_AGENTS
    const files_problem = files_refusal( files, message, options.host, held || recording )
    const invalid = message_invalid || files.uploading || Boolean( files_problem ) || ports_invalid || !models_ok || ports_shared || crowded || Boolean( when && !stored_when )
    const size = `${ bytes.toLocaleString() } / 16,384 bytes${ body_too_big && bytes <= MAX_TEXT_BYTES ? ` · newlines and quotes count double` : `` }`
    // Blocking reasons first; the near-cap count is only a heads-up
    const problem = unsafe ? `Unsupported control characters`
        : bytes > MAX_TEXT_BYTES || body_too_big ? size
            : files_problem ? files_problem : ports_invalid ? `Fix the ports under Advanced`
                : !models_ok ? `One model id per agent, no spaces`
                    : ports_shared ? `Ports bind once: ${ many_repos ? `several threads` : `a group's agents` } can't share them; clear the ports under Advanced`
                        : crowded ? `${ many_repos ? `Several repos start` : `A queued thread starts` } at most ${ MAX_QUEUED_AGENTS } agents${ many_repos ? ` each` : `` }`
                            : when && !stored_when ? missing_from( when )
                                : bytes > MAX_TEXT_BYTES * 0.9 ? size : ``

    // Launch later: what there is to wait for. An edited one also keeps threads that are open
    // but not live (crashed, restarting), so saving it never lets one go unseen
    const owner = editing ? owner_of( editing ) : me?.admin === false ? me.id : ADMIN_ID
    const owner_grants = owner === ADMIN_ID ? null : owner === me?.id ? grants : grants_of( users.find( user => user.id === owner ) )
    // A colleague's launch can only wait for their own threads, whoever edits it
    const theirs = record => owner === ADMIN_ID || owner_of( record ) === owner
    const live_threads = waitable_threads( ( rows || [] ).filter( row => theirs( row.session ) ), session => owner_of( session ) === owner )
    const open_threads = [
        ...live_threads,
        ...( editing?.waiting_on || [] ).filter( blocker => blocker.kind === `thread` && !live_threads.some( thread => thread.thread_id === blocker.thread_id ) )
            .map( blocker => ( { thread_id: blocker.thread_id, title: blocker.name || `A thread`, state: `closed`, repo: blocker.state || `Not running`, repo_key: editing.when.scope === `repo` ? editing.repo?.key : undefined, mine: true } ) ),
    ]

    const can_speak = use_can_speak()
    // Put away it has left already: by the time it closes, another sheet may be recording
    useEffect( () => away ? undefined : () => leave_place( NEW_THREAD ), [ away ] )

    // Saved prompt control: the pill + ▾ once any exist, else a button to make one
    // Phones, and before there is one to offer: one ⚡ that opens the list
    const prompt_control = can_prompt && ( prompts.length
        ? !desktop || !current_prompt ? <InlineMenu align="left" button={ { $icon: true, 'aria-label': `Saved prompts` } } items={ prompt_items } label="Saved prompts" up><Zap aria-hidden="true" strokeWidth={ 1.5 } /></InlineMenu> : <Quick>
            <Button $quiet onClick={ () => use_prompt( current_prompt ) } title={ `Use “${ current_prompt.name }”` } type="button"><Zap aria-hidden="true" strokeWidth={ 1.5 } /><span>{ current_prompt.name }</span></Button>
            <InlineMenu align="left" button={ { $icon: true, 'aria-label': `Saved prompts` } } items={ prompt_items } label="Saved prompts" up><ChevronDown aria-hidden="true" strokeWidth={ 1.5 } /></InlineMenu>
        </Quick>
        : <Button $quiet onClick={ () => set_ui( { prompts: true } ) } aria-label="Prompts" title="Saved prompts" type="button"><Zap aria-hidden="true" strokeWidth={ 1.5 } /><span>Prompts</span></Button> )

    // Name and preset are rare: they lead the Advanced disclosure, and its summary when set
    const lead_summary = [ name.trim() && `“${ name.trim() }”`, preset?.label ].filter( Boolean )
    const lead = <>
        { /* Rarely typed: threads name themselves from the first message */ }
        <Field>
            <label htmlFor="thread-name">Name</label>
            <input id="thread-name" maxLength={ 80 } onChange={ event => set_name( event.target.value ) } placeholder="Optional · named from your first message" type="text" value={ name } />
        </Field>

        { /* A preset belongs to one repo */ }
        { presets.length > 0 && !many_repos && <Field>
            <span>Preset</span>
            <div>
                <InlineMenu align="left" button={ { 'aria-label': `Preset: ${ preset?.label || `None` }` } } items={ preset_items } label="Presets">
                    <Sparkles aria-hidden="true" strokeWidth={ 1.5 } />{ preset ? preset.label : `None` }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                </InlineMenu>
            </div>
        </Field> }
    </>

    /** The same launch, carried by the recording: the host transcribes it, then starts the threads. */
    const submit_spoken = async () => {
        // The host takes at most this many requests per recording: one per repo when queued, else one per thread
        if( ( queues ? places : agents ).length > MAX_QUEUED_AGENTS ) return toast( `A voice message starts at most ${ MAX_QUEUED_AGENTS } ${ queues ? `repos` : `agents` }`, { error: true } )
        // A queued launch that was spoken: its message has room for one recording
        if( read_spoken( message ) ) return toast( `This message already has a recording. Send the new one as its own thread`, { error: true } )
        set_busy( true )
        try {
            const clip = recording ? await stop_recording() : held
            if( !clip ) return
            const spoken = { message: with_kept_files( with_mark( message, clip ), files.items ) }
            const queued_launch = () => {
                const stored = live_entry && when === first_when ? live_entry.when : when ? when_of( when, Date.now() ) : RIGHT_AWAY
                if( !stored ) throw new Error( `that time has passed` )
                return places.map( place => host_op( `queue_launch`, queue_fields( stored, { ...place, base: { ...place.base, ...spoken } } ) ).body )
            }
            const sends = queues ? queued_launch() : requests.map( request => host_op( `launch`, { ...request, ...spoken } ).body )
            const title = name.trim() || message.trim().split( `\n` )[ 0 ].slice( 0, 80 ) || `Voice message`
            // Before it goes out: a refusal takes these rows away again
            if( !queues ) sends.forEach( body => expect_launch( clip.id, body, { directory: known_repo.path, title, message } ) )
            await send_clip( clip, sends, new_files ).catch( error => {
                forget_voice_launch( clip.id )
                throw error
            } )
            files.sent( files.items )
            toast( when ? `Queued once your voice message is transcribed` : `Starts once your voice message is transcribed` )
            close()
        } catch ( error ) {
            toast( `Launch: ${ error.message }`, { error: true } )
        } finally {
            set_busy( false )
        }
    }

    const submit = async event => {
        event.preventDefault()
        if( !known_repo || busy || invalid ) return
        if( recording || held ) return submit_spoken()
        set_busy( true )
        // Later, an edit of something queued, or several repos: one request per repo,
        // and the sheet stays until the host took them
        if( queues ) {
            try {
                const sent_at = Date.now()
                // Untouched, it is what the queue made of it since the sheet opened
                const stored = live_entry && when === first_when ? live_entry.when : when ? when_of( when, sent_at ) : RIGHT_AWAY
                // It read as a time when the button was drawn, and passed since
                if( !stored ) throw new Error( `that time has passed` )
                const answers = await Promise.allSettled( places.map( place => {
                    const { key } = place.repo
                    const body = { ...queue_fields( stored, place ), ...along }
                    // Sent before without an answer: the same request again, so it is queued once
                    // (the time as it was picked: `2h` reads later each time)
                    const same = JSON.stringify( [ { ...body, when: null }, when ] )
                    const last = attempts_ref.current[ key ]
                    if( last?.same !== same ) attempts_ref.current[ key ] = { same, request_id: new_request_id() }
                    const settled = () => delete attempts_ref.current[ key ]
                    return queue_launch( { ...body, request_id: attempts_ref.current[ key ].request_id } ).then( answer => {
                        settled()
                        // Ticked again, it is a new launch with a stack of its own
                        delete group_ids_ref.current[ key ]
                        return answer
                    }, error => {
                        if( error.refused ) settled()
                        throw error
                    } )
                } ) )
                const failed = places.flatMap( ( { repo }, index ) => answers[ index ].status === `rejected` ? [ { repo, message: answers[ index ].reason.message } ] : [] )
                if( failed.length ) {
                    // Only the repos that are not queued, or that nobody answered for, stay for another try
                    set_stays_queued( true )
                    if( !many_repos ) throw new Error( failed[ 0 ].message )
                    set_repo_keys( failed.map( ( { repo } ) => repo.key ) )
                    // Each reason once, with the repos it is about
                    const reasons = [ ...new Set( failed.map( entry => entry.message ) ) ]
                    throw new Error( reasons.map( reason => `${ failed.filter( entry => entry.message === reason ).map( ( { repo } ) => repo.name ).join( `, ` ) }: ${ reason }` ).join( ` · ` ) + ` · launch again for the repos still here` )
                }
                files.sent( files.items )
                const threads = places.length * agents.length
                toast( many_repos ? when ? `Queued in ${ places.length } repos` : `Starting ${ threads } threads in ${ places.length } repos…` : when ? answers[ 0 ].value : `Starting…` )
                close()
            } catch ( error ) {
                toast( `Queue: ${ error.message }`, { error: true } )
                // The repo field was off while sending and let go of the focus: ⌘Enter needs it in the form
                if( desktop ) requestAnimationFrame( () => message_ref.current?.focus() )
            } finally {
                set_busy( false )
            }
            return
        }
        // The thread shows as Starting… at once, so the sheet has nothing left to say; a refusal brings it back
        put_sheet_away( prefill )
        set_away( true )
        try {
            // Stays on this page: the threads show up in the sidebar and board as Starting…
            // One at a time, so a refusal stops the rest instead of half a group failing silently.
            // Each launched agent leaves the sheet: a retry sends only the rest, into the same group
            for( const [ index, request ] of requests.entries() ) {
                const title = name.trim() || message.trim().split( `\n` )[ 0 ].slice( 0, 80 ) || `New ${ AGENT_NAMES[ request.agent ] } thread`
                const answer = await launch( { ...request, ...along }, { directory: known_repo.path, title }, `Launch ${ AGENT_NAMES[ request.agent ] } in ${ name.trim() || known_repo.name }` )
                // The rest is not for the next person to launch
                if( answer.signed_out ) return
                set_agents( current => current.length > 1 ? current.filter( entry => entry.id !== agents[ index ].id ) : current )
                set_launched( current => [ ...current, known_repo.key ] )
            }
            files.sent( files.items )
            const where = fresh ? `new project ${ fresh.name }` : known_repo.name
            toast( requests.length > 1 ? `Launching ${ requests.length } agents in ${ where }…` : group ? `Adding ${ AGENT_NAMES[ requests[ 0 ].agent ] } to the group…` : `Launching in ${ where }…` )
            close()
        } catch ( error ) {
            set_away( false )
            toast( `Launch: ${ error.message }${ requests.length > 1 ? ` · the agents still here did not launch; launch again to retry them` : `` }`, { error: true } )
        } finally {
            set_busy( false )
        }
    }

    // ⌘/Ctrl+Enter or ⌘/Ctrl+S launches from any field
    const shortcut = event => {
        const launch_key = event.key === `Enter` || event.key.toLowerCase() === `s`
        if( !launch_key || !( event.metaKey || event.ctrlKey ) ) return
        event.preventDefault()
        event.currentTarget.requestSubmit()
    }

    if( !fleet ) return <Sheet close={ close } title="New thread">
        <Notice>Launching from the web needs the host dispatcher. Run <code>babysit web init</code> on the host to install it.</Notice>
    </Sheet>

    if( !fleet.roots.length ) return <Sheet close={ close } title="New thread">
        <Notice>No launch roots configured, so the web cannot start threads. Allow folders on the host:</Notice>
        <Code>babysit web roots add ~/dev</Code>
        <p style={ { color: `var(--muted)`, margin: 0 } }>Git repos under these folders appear here. Existing folders only; nothing outside them can launch.</p>
    </Sheet>

    if( grants && !repos.length ) return <Sheet close={ close } title="New thread">
        <Notice>No folders are shared with you yet. Ask the admin to grant you one.</Notice>
    </Sheet>

    // While it is sent its repos are fixed, as the agents are
    const repo_field = <Field inert={ busy || undefined }>
        <span id="repo-label">{ many_repos ? `Repos` : `Repo` }</span>
        <RepoPicker pick={ repo => {
            pick_repo( repo )
            set_preset_id( null )
            if( repo ) requestAnimationFrame( () => message_ref.current?.focus() )
        } } done={ () => requestAnimationFrame( () => message_ref.current?.focus() ) } picked={ picked_repos } toggle={ can_pick_many ? toggle_repo : undefined }
        repos={ repos } roots={ fleet.roots } can_create={ can_create } start_on_chip={ prefilled }
        />
    </Field>

    // The microphone, or what came out of it
    const clip = recording ? <Recorder recording={ recording } /> : held && <HeldClip clip={ held } disabled={ busy } />
    const mic = can_speak && !recording && <MicButton disabled={ busy || Boolean( read_spoken( message ) ) } place={ NEW_THREAD } />

    const attach = can_attach && <AttachButton disabled={ busy } files={ files } />

    return <Sheet away={ away } close={ close } max_height="60rem" title={ editing ? `Edit queued thread` : group ? `Add an agent` : `New thread` } width="54rem">
        { /* data-unsaved: its picks live only here, so an update reload waits until it closes (pwa.js can_swap) */ }
        <form data-unsaved onKeyDown={ shortcut } onSubmit={ submit } style={ { display: `grid`, gap: `1.125rem`, gridTemplateColumns: `minmax(0, 1fr)` } }>

            { /* Repo; on phones the agent shares its line */ }
            <Pair>
                { repo_field }
                { !desktop && <AgentField add={ can_group && !group ? add_agent : undefined } agents={ agents } busy={ busy } change={ change_agent } isolated={ isolated } remove={ remove_agent } tune={ can_tune } /> }
                { has_remote && <RemoteStatus key={ known_repo.key } repo={ known_repo } /> }
            </Pair>

            { uses_up && <UseUp data-use-up><Hourglass aria-hidden="true" strokeWidth={ 1.5 } /><span>Runs on <b>{ use_up.name }</b>: { use_up.left }% of its week left, resets in { uses_up }</span></UseUp> }

            { /* First message as a composer: the actual work, with prompts and agent in its bar */ }
            <OutgoingList><OutgoingVoice place={ NEW_THREAD } /></OutgoingList>
            <MessageBox { ...drop_box }>
                <DropArea count={ dragging } />
                <FileTiles disabled={ busy } files={ files } />
                <textarea aria-describedby="first-message-problem" aria-invalid={ message_invalid } aria-label="First message" id="first-message" onChange={ event => set_message( event.target.value ) } onPaste={ paste } placeholder="What should it work on? (optional)" ref={ message_ref } value={ message } />
                { desktop && clip && <Spoken>{ clip }</Spoken> }
                { desktop ? <div>
                    { prompt_control }
                    { attach }
                    { mic }
                    <Agents aria-busy={ busy } aria-label="Agents" inert={ busy || undefined } role="group">
                        { agents.map( ( entry, index ) => <AgentChip change={ next => change_agent( index, next ) } entry={ entry } isolated={ isolated } key={ entry.id } remove={ several ? () => remove_agent( index ) : undefined } tune={ can_tune } /> ) }
                        { /* A group needs a newer host; adding to an existing group stays at one more */ }
                        { can_group && !group && <Button $quiet aria-label="Add an agent" onClick={ add_agent } title="Same prompt in another agent: they launch as a group" type="button"><Plus aria-hidden="true" strokeWidth={ 1.5 } />Agent</Button> }
                    </Agents>
                </div> : <div>
                    { /* One line, always: the recorder takes it over, a clip takes the microphone's place */ }
                    { !recording && prompt_control }
                    { !recording && attach }
                    { clip || mic }
                </div> }
            </MessageBox>
            { takes_files && options.host && <NoFiles>Files can't go with Host runtime (Advanced)</NoFiles> }

            { /* Switches as chips, always in view; name, preset and rarer flags behind Advanced */ }
            <LaunchOptions accounts={ accounts } agent={ agent } change={ set_options } env_groups={ fleet.env_groups } lead={ lead } mounts={ mounts_of( fleet ) } lead_summary={ lead_summary } no_clone={ no_clone } options={ options } rich={ rich } swipe />

            <Footer>
                { /* Only a problem with the message is announced (it wraps); the repo path is not a live region */ }
                <div>
                    <span id="first-message-problem" role="status">{ problem }</span>
                    { !problem && <span>{ known_repo ? <>{ group ? `Joins “${ group_title( group_rows ) }” · ` : several ? many_repos ? `One group per repo · ` : `One group · ` : `` }{ stored_when && `${ when_label( stored_when, { name_of } ) } · ` }{ fresh ? `New git repo at ` : `In ` }{ many_repos ? picked_repos.map( repo => repo.name ).join( `, ` ) : known_repo.path }<i> · </i><kbd>{ shortcut_hint( `Enter` ) }</kbd></> : `Pick a repo to launch` }</span> }
                </div>
                <LaunchButton
                    busy={ busy } change={ set_when } count={ Math.max( 1, picked_repos.length ) * agents.length } disabled={ !known_repo || invalid } draft={ when } editing={ Boolean( editing ) }
                    no_pulls={ !known_repo ? `Pick a repo first` : many_repos ? `One repo at a time` : fresh ? `Not for a new project` : workspace ? `Not for a folder of repos` : owner_grants && !owner_grants.env ? `Needs the env grant` : null }
                    offered={ can_queue } queued={ queued.filter( entry => entry.id !== editing?.id && entry.state !== `launching` && theirs( entry ) ) }
                    repo={ known_repo && { key: fresh ? null : known_repo.key, name: many_repos ? `each repo` : known_repo.name, keys: picked_repos.map( ( { key } ) => key ) } } threads={ open_threads }
                />
            </Footer>

        </form>
    </Sheet>

}

// ── Fork ────────────────────────────────────────────────────────────

// Why a sheet's files can't go yet
function files_refusal( { items }, message, host, spoken ) {
    if( !items.length ) return ``
    if( host ) return `Files can't go with Host runtime: remove them, or turn it off under Advanced`
    return message.trim() || spoken ? `` : `Say what to do with the files`
}

// Agents without a native CLI fork: theirs is always a summary handoff
const NO_NATIVE_FORK = [ `antigravity` ]

/**
 * Fork a running thread: its history and files go along, the options start as
 * the parent's and every one can change, model and effort included. Lands as
 * its own thread nested under the parent (a `fork` request; Starting… row).
 * Mode and the YOLO / Loop / Docker chips, account and DNS come from the
 * shared LaunchOptions (no clone: the fork decides its files). Devices and env
 * follow the parent; ports are dropped (two threads can't bind one port).
 * @param {Object} props
 * @param {string} props.fork - The parent's session id
 */
export function ForkSheet( { sheet } ) {

    const { fork } = sheet

    const { usage, rows, fleet } = use_model()

    // Held from the first render, so a parent that goes away mid-edit still names the sheet
    const [ parent ] = useState( () => ( rows || [] ).find( row => row.session?.session_id === fork && !row.pending )?.session || null )
    const has = flag => Boolean( parent?.modifiers?.includes( flag ) )
    // Host conversations fork in place, with the same agent and mode
    const host_parent = has( `host` )
    // A folder of repos can't be copied: such a fork reads it (Mudbox) or runs sandboxed
    const workspace_parent = parent?.workspace_kind === `workspace`

    const [ agent, set_agent ] = useState( () => AGENTS.includes( parent?.agent ) ? parent.agent : `claude` )
    const [ message, set_message ] = useState( `` )
    const [ name, set_name ] = useState( `` )
    // Empty = what the host would use anyway (the parent's settings for the same agent, else
    // the agent's default). Never prefilled: the published model can be a picker label, no CLI id
    const [ model, set_model ] = useState( `` )
    const [ effort, set_effort ] = useState( `` )
    // As the parent runs; its account sticks for the same agent
    // The parent's account only for a Claude container parent: records carry the nested Claude
    // login on every agent, and the host refuses accounts for agents without them (host: fixed)
    // A paused one can't be asked for: the host then picks
    const parent_paused = subscriptions_of( fleet, `claude` ).some( ( { name, paused } ) => paused && name === parent?.account )
    const initial_account = parent?.agent === `claude` && !host_parent && !parent_paused ? parent.account || null : null
    const [ options, set_options ] = useState( () => {
        if( !parent ) return launch_defaults()
        const own = options_of_session( parent )
        // No ports: a fork drops them
        return { ...own, clone: false, ports: [], account: initial_account, ...workspace_parent && !host_parent && own.mode === `regular` && { mode: `mudbox` } }
    } )
    const [ busy, set_busy ] = useState( false )
    const [ away, set_away ] = useState( false )
    const message_ref = useRef( null )
    const files = use_attachments( { state: useState( [] ), sending: busy } )
    const can_attach = !host_parent && Boolean( fleet?.host_features?.includes( `message_files` ) )
    const { dragging, box: drop_box, paste } = use_drop( { enabled: can_attach && !busy, add: files.add } )

    const close = () => close_sheet( sheet )

    // Straight to the message: there is no repo to pick
    useEffect( () => {
        const frame = requestAnimationFrame( () => message_ref.current?.focus() )
        return () => cancelAnimationFrame( frame )
    }, [] )

    const same_agent = agent === parent?.agent
    // A fork carries the conversation along: same rule as a thread that moves
    const accounts = move_accounts( fleet, usage, agent )
    const efforts = EFFORTS[ agent ] || []
    // Another agent's "default" is named; the same agent's empty pick means the parent's launch
    const fallback = default_of( fleet, agent, !options.host && options.ignore_host_agents_md )
    const effort_pick = effort_segments( agent, effort, same_agent ? { inherit: `Parent's launch` } : { fallback: fallback.effort } )
    const default_model = same_agent ? null : fallback.model
    const model_ok = !model.trim() || MODEL_ID.test( model.trim() )

    // A model, effort or account of another agent means nothing here
    const pick_agent = value => {
        if( value === agent ) return
        set_agent( value )
        set_model( `` )
        set_effort( `` )
        set_options( { ...options, account: value === parent?.agent ? initial_account : null } )
    }
    const agent_items = ( host_parent ? [ agent ] : AGENTS ).map( value => ( { id: value, label: AGENT_NAMES[ value ], icon: value === agent ? Check : Bot, checked: value === agent, run: () => pick_agent( value ) } ) )

    // What the fork gets, as the host decides it (plan_fork_history): the agent's own fork
    // for the same agent with one, outside a sandbox; else a summary. A sandbox parent's
    // files lived in its container: a fork gets the repo instead
    const parent_sandbox = has( `sandbox` )
    const native = same_agent && !parent_sandbox && !NO_NATIVE_FORK.includes( agent ) && options.mode !== `sandbox`
    // Another agent gets a summary, not the chat itself: say so in words, not just a shorter label
    const history_label = native ? `History` : same_agent ? `History summary` : `Summary only (another agent)`
    const files_label = host_parent ? `, sharing its workspace`
        : options.mode === `sandbox` ? `, no files`
            : parent_sandbox ? options.mode === `regular` ? ` and a fresh copy of the repo` : `, reading the repo`
                : options.mode === `regular` ? ` and a copy of its files` : `, reading its files`

    // Every option explicit both ways, or the parent's would carry over.
    // Host threads take no mode, Docker, account or DNS (the dispatcher refuses them)
    const fields = parent && {
        ...launch_ref( parent ),
        agent,
        yolo: options.yolo,
        loop: options.loop,
        ...!host_parent && {
            mode: options.mode,
            docker: options.docker,
            ...options.account && { account: options.account },
            // null = unknown (older monitor): the host carries the parent's over
            ...options.dns && { dns: options.dns },
        },
        ...name.trim() && { name: name.trim() },
        ...message.trim() && { message },
        ...model.trim() && { model: model.trim() },
        // Another agent's default level goes as no pick, as its segments show it
        ...effort && ( same_agent || effort !== fallback.effort ) && { effort },
    }

    // The host refuses an oversized or control-character message: say so before Fork does
    const bytes = encode( message ) + files_bytes( files.items )
    const files_problem = files_refusal( files, message )
    const along = files.items.length ? { files: wire_files( files.items ) } : {}
    const body_too_big = Boolean( fields ) && encode( JSON.stringify( host_op( `fork`, { ...fields, ...along, request_id: REQUEST_ID_SIZED } ).body ) ) > MAX_REQUEST_BYTES
    const unsafe = UNSAFE_TEXT.test( message )
    const message_invalid = bytes > MAX_TEXT_BYTES || body_too_big || unsafe
    // Same words as the dispatcher's refusal, which stays the real check (the kind may be stale)
    const uncopyable = workspace_parent && !host_parent && options.mode === `regular`
    // Mirrors the dispatcher: a read-only fork of a clone would live outside the web roots
    const clone_mudbox = ( has( `clone` ) || Boolean( parent?.launch?.clone ) ) && !host_parent && options.mode === `mudbox`
    const invalid = message_invalid || files.uploading || Boolean( files_problem ) || !model_ok || uncopyable || clone_mudbox
    const problem = unsafe ? `Unsupported control characters`
        : bytes > MAX_TEXT_BYTES * 0.9 || body_too_big ? `${ bytes.toLocaleString() } / 16,384 bytes`
            : files_problem ? files_problem : !model_ok ? `One model id, no spaces`
                : uncopyable ? `A folder of repos cannot be copied; fork it as Mudbox`
                    : clone_mudbox ? `A clone thread forks as Regular (a fresh copy) or Sandbox` : ``

    const submit = async event => {
        event.preventDefault()
        if( !parent || busy || invalid ) return
        set_busy( true )
        try {
            const title = name.trim() || `${ parent.name }-fork`
            // As in New thread: gone at once, back when refused
            put_sheet_away( sheet )
            set_away( true )
            const answer = await launch( { ...fields, ...along }, { directory: parent.directory, title, repo_key: parent.repo_key, forked_from: parent.thread_id }, `Fork ${ parent.name }`, `fork` )
            if( answer.signed_out ) return
            files.sent( files.items )
            toast( `Forking ${ parent.name }…` )
            close()
        } catch ( error ) {
            set_away( false )
            toast( `Fork: ${ error.message }`, { error: true } )
        } finally {
            set_busy( false )
        }
    }

    // ⌘/Ctrl+Enter or ⌘/Ctrl+S forks from any field
    const shortcut = event => {
        const go = event.key === `Enter` || event.key.toLowerCase() === `s`
        if( !go || !( event.metaKey || event.ctrlKey ) ) return
        event.preventDefault()
        event.currentTarget.requestSubmit()
    }

    if( !parent ) return <Sheet close={ close } title="Fork thread">
        <Notice>That thread is no longer running, so it cannot be forked from here.</Notice>
    </Sheet>

    // Name leads Advanced, as in New thread
    const lead = <Field>
        <label htmlFor="thread-name">Name</label>
        <input id="thread-name" maxLength={ 80 } onChange={ event => set_name( event.target.value ) } placeholder={ `Optional · ${ parent.name }-fork` } type="text" value={ name } />
    </Field>

    return <Sheet away={ away } close={ close } max_height="60rem" title="Fork thread" width="54rem">
        { /* data-unsaved: its picks live only here, so an update reload waits until it closes */ }
        <form data-unsaved onKeyDown={ shortcut } onSubmit={ submit } style={ { display: `grid`, gap: `1.125rem`, gridTemplateColumns: `minmax(0, 1fr)` } }>

            { /* What is copied, in place of the repo */ }
            <Field>
                <span>Fork of</span>
                <Chip>
                    <button disabled title={ parent.directory } type="button">
                        <GitFork aria-hidden="true" strokeWidth={ 1.5 } />
                        <span>{ parent.name }</span>
                        <small>{ history_label }{ files_label }</small>
                    </button>
                </Chip>
            </Field>

            { /* First message, with the agent in its bar */ }
            <MessageBox { ...drop_box }>
                <DropArea count={ dragging } />
                <FileTiles disabled={ busy } files={ files } />
                <textarea aria-describedby="fork-problem" aria-invalid={ message_invalid } aria-label="First message" id="first-message" onChange={ event => set_message( event.target.value ) } onPaste={ paste } placeholder="What should the fork do next? (optional)" ref={ message_ref } value={ message } />
                <div>
                    { can_attach && <AttachButton disabled={ busy } files={ files } /> }
                    <InlineMenu button={ { 'aria-label': `Agent: ${ AGENT_NAMES[ agent ] }`, disabled: host_parent } } items={ agent_items } label="Agent" up>
                        { AGENT_NAMES[ agent ] }<ChevronDown aria-hidden="true" strokeWidth={ 1.5 } />
                    </InlineMenu>
                </div>
            </MessageBox>

            { /* Model and effort: the reason most forks happen */ }
            <Row>
                <Field style={ { flex: `1 1 13rem` } }>
                    <label htmlFor="fork-model">Model</label>
                    <ModelPicker
                        agent={ agent }
                        change={ set_model }
                        default_model={ default_model }
                        id="fork-model"
                        placeholder={ same_agent ? `Same as parent's launch` : `${ AGENT_NAMES[ agent ] } default` }
                        valid={ model_ok }
                        value={ model }
                    />
                </Field>
                { efforts.length > 0 && <Field><span>Effort</span><Levels><Segmented change={ set_effort } label="Effort" options={ effort_pick.options } value={ effort_pick.value } /></Levels></Field> }
            </Row>

            <LaunchOptions accounts={ host_parent ? [] : accounts } agent={ agent } change={ set_options } lead={ lead } lead_summary={ name.trim() ? [ `“${ name.trim() }”` ] : [] } no_clone no_mode={ host_parent } options={ options } rich={ false } />

            <Footer>
                <div>
                    <span id="fork-problem" role="status">{ problem }</span>
                    { !problem && <span>In { parent.directory }<i> · </i><kbd>{ shortcut_hint( `Enter` ) }</kbd></span> }
                </div>
                <Button disabled={ busy || invalid } type="submit"><GitFork aria-hidden="true" strokeWidth={ 1.5 } />{ busy ? `Forking…` : `Fork` }</Button>
            </Footer>

        </form>
    </Sheet>

}
