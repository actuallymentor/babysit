import { Link } from 'react-router-dom'
import styled from 'styled-components'
import { ChevronLeft } from 'lucide-react'
import { MarkdownMessage } from '../molecules/MarkdownMessage.jsx'
import { PageHeading } from '../atoms/Layout.jsx'

// One block in the shell's page row, with the board's gutters
const Page = styled.article`
    height: max-content;
    margin: 0 auto;
    max-width: 60rem;
    min-width: 0;
    padding: 1rem;
    width: 100%;
`

const Back = styled( Link )`
    align-items: center;
    border-radius: 0.5rem;
    color: var(--primary);
    display: inline-flex;
    font-weight: 600;
    gap: 0.25rem;
    margin: -0.5rem 0 0.5rem -0.25rem;
    min-height: 2.75rem;
    padding: 0 0.25rem;
    text-decoration: none;

    svg { height: 1rem; width: 1rem; }
`

// Built from this page's origin, so every example runs as pasted
const reference = origin => `
## 1. Create a key

API keys are read-only and managed on the Babysit host:

\`\`\`
babysit web key add grafana    # prints the key once
babysit web key list
babysit web key remove grafana # stops working at once
\`\`\`

## 2. Call the API

\`\`\`
curl -H "Authorization: Bearer $BABYSIT_KEY" ${ origin }/api/status
\`\`\`

| Endpoint | Returns |
|---|---|
| \`GET /api/status\` | Sessions, usage, views, container CPU/MEM totals |
| \`GET /api/sessions\` | \`{ sessions, usage, views }\` |
| \`GET /api/sessions/:id\` | \`{ session, pending }\`: full state incl. queue items, plan, last reply |
| \`GET /api/threads/:thread_id\` | Thread doc: summary, plan, stats, timeline \`entries[]\`, \`tools[]\` |
| \`GET /api/fleet\` | Launch roots, repos, presets, closed-thread \`history\`, recoverables |
| \`GET /api/asks\` | \`{ asks[] }\`: agent notes per repo, open and recently closed |
| \`GET /api/prefs\` | Synced view prefs: pins, labels, view, notify levels, status report prompt |
| \`GET /api/results\` | Recent host request receipts |
| \`GET /api/system\` | Whole-host CPU, RAM, swap and disk usage |
| \`GET /api/files\` | \`{ files[] }\`: files you sent that the host still stores (name, size, sha256), last used first |
| \`GET /api/usage-stats\` | Written tokens per hour, model, repo and person, last 90 days |
| \`GET /api/disk-map\` | What fills the disk: folders by size, as last measured (admin only) |
| \`GET /api/prompts\` | Babysit's bundled prompts and your versions of them (admin only) |
| \`GET /api/recent-threads\` | The newest 30 threads and their owner |
| \`GET /api/stream\` | Server-sent events, see below |
| \`GET /api/me\` | \`{ role }\`, always \`read\` for API keys |

Host files (\`fleet\`, \`asks\`, \`prefs\`, \`results\`, \`system\`, \`files\`, threads) answer 404 until the host dispatcher publishes them.

## Live updates

\`\`\`
curl -N -H "Authorization: Bearer $BABYSIT_KEY" ${ origin }/api/stream
\`\`\`

| Event | Data |
|---|---|
| \`snapshot\` | \`{ sessions, usage, views, host, threads, generated_at }\`, first |
| \`sessions\` | \`{ sessions, usage, views }\` whenever a session changes |
| \`host\` | \`{ changed: { name: marker } }\`: refetch those host files |
| \`thread:<id>\` | \`{ thread_id, marker }\`: refetch that thread |

\`beat\` events every 15 s (\`beat_ms\` in the snapshot): none for a while means the connection is dead, reconnect. With \`?tab=ID\` a new stream replaces the last one of the same ID. Proxies must not buffer (\`X-Accel-Buffering: no\` is sent).

\`views\`: \`{ needs: [ { session_id, thread_id, need } ], badge, cost: { thread_id: { tokens, share, percent } } }\`, needs ranked woke › question › ask › stuck › auth › done › dry › turn. \`woke\`: a snooze (prefs \`snooze: { thread_id: { until } }\`) ran out; it stays until the thread is opened. \`until: null\` has no end: the thread was dropped on Idle. Snoozed threads are left out until then.

## Errors

| Code | Meaning |
|---|---|
| 401 | Missing, unknown or removed key |
| 403 | Not a GET request: API keys never send messages |
| 404 | Unknown route, or the session is stale |

## \`/api/status\` shape

\`\`\`
{
  generated_at,
  sessions: [ { session_id, babysit_id, thread_id, forked_from, name, agent, model, effort, account, modifiers,
                directory, workspace, repo_key, activity, status, blocked, needs, ready, unread, parked, title,
                summary, preview, attachment, started_at, last_activity_at, updated_at, container, last_opened,
                actions, capabilities, queue: { count, paused, next_at, loop_at, loop_idle_s, uncertain }, stats, versions } ],
  views: { needs, badge, cost },
  containers: { sessions, sampled, cpu_percent, memory_bytes, host_cpus, host_memory_bytes },
  usage: { fetched_at, stale, agents: [ { agent, account, provider, status, message, limits[] } ] } | null
}
\`\`\`

Usage refreshes every 5 minutes on the host (10 while no thread runs); container figures every 30 seconds.
`

/** How to read Babysit's JSON API with a read-only key. */
export function ApiDocsPage() {
    return <Page>
        <Back to="/"><ChevronLeft aria-hidden="true" strokeWidth={ 1.5 } />Back</Back>
        <PageHeading>
            <h1>API</h1>
            <p>Read sessions and usage as JSON from scripts and dashboards.</p>
        </PageHeading>
        <MarkdownMessage copy_blocks={ false }>{ reference( window.location.origin ) }</MarkdownMessage>
    </Page>
}
