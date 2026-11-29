import type { Agent } from './agent.ts'
import { board } from './board.ts'
import { channels, type Config } from './config.ts'
import type { Known } from './messages.ts'
import { readJson } from './state.ts'

export interface Session {
  session: string
  agent?: Agent
  title: string | null
  name: string | null
  repo: string
  branch: string | null
  status?: string | null
  seen: string
  state: 'active' | 'ended'
}

export interface Listed {
  id: string
  handle: string
  s: Session
  alive: string | undefined
}

const IDLE_MS = 30 * 60_000
// A session can close without its SessionEnd hook running (a killed terminal, a crash, a laptop
// gone offline): its listener's heartbeat stopping is the only sign.
export const HEARTBEAT_MS = 5 * 60_000
const STALE_MS = 3 * HEARTBEAT_MS

// Codex session ids are time-ordered UUIDs, so sessions started minutes apart share their
// first characters; the last ones are random for every agent.
export const short = (session: string): string => session.slice(-8)

export const isId = (session: string, given: string): boolean =>
  given.length >= 4 && session.endsWith(given)

export function ago(iso: string, now: number = Date.now()): string {
  const s = Math.max(0, (now - Date.parse(iso)) / 1000)
  if (s < 60) return 'just now'
  if (s < 3600) return `${Math.round(s / 60)}m ago`
  if (s < 86400) return `${Math.round(s / 3600)}h ago`
  return `${Math.round(s / 86400)}d ago`
}

export function listed(config: Config): Listed[] {
  const { threads } = board(config, ['read', channels(config).sessions, '--limit', '500'])
  const rows: Listed[] = []
  for (const { message } of threads) {
    try {
      rows.push({
        id: message.id,
        handle: message.author?.handle ?? '?',
        s: JSON.parse(message.text),
        alive: message.labels?.alive,
      })
    } catch {}
  }
  return rows.sort((a, b) => Date.parse(b.s.seen) - Date.parse(a.s.seen))
}

export const named = (row: Listed, query: string): boolean =>
  [row.handle, row.s.name].some((n) => n?.toLowerCase().includes(query.toLowerCase()))

const lastSign = (row: Listed) =>
  Math.max(Date.parse(row.s.seen), row.alive ? Date.parse(row.alive) : 0)

export const open = (row: Listed, now: number = Date.now()): boolean =>
  row.s.state !== 'ended' && now - lastSign(row) <= STALE_MS

export function activity(row: Listed, now: number = Date.now()): string {
  const { s } = row
  if (s.state === 'ended') return `ended ${ago(s.seen, now)}`
  if (!open(row, now)) return `closed, last seen ${ago(new Date(lastSign(row)).toISOString(), now)}`
  const idle = now - Date.parse(s.seen) > IDLE_MS
  return `${idle ? 'idle' : 'active'}, ${ago(s.seen, now)}`
}

export const whoIs = (row: Listed): string =>
  row.s.name && row.s.name !== row.handle ? `${row.s.name} (@${row.handle})` : `@${row.handle}`

// A session that hasn't joined has no row; the message's author still says whose it is.
export function describeSession(
  row: Listed | undefined,
  session: string,
  handle?: string | undefined,
): string {
  if (!row) return handle ? `@${handle}'s session (${short(session)})` : `session ${short(session)}`
  const title = row.s.title ? ` "${row.s.title}"` : ''
  return `${whoIs(row)}'s session${title} (${short(row.s.session)})`
}

// JSON for the agent to read: the skill says how to show it to the user.
export function sessions(
  config: Config,
  person: string | undefined,
  all: boolean,
  me: string | undefined,
): string {
  const rows = listed(config).filter((row) => (!person || named(row, person)) && (all || open(row)))
  const people = [...new Set(rows.map((r) => r.handle))]
  rows.sort((a, b) => people.indexOf(a.handle) - people.indexOf(b.handle))
  const known = me ? readJson<Known>(me) : undefined
  return JSON.stringify(
    {
      thisSession: me ? { id: short(me), onBoard: Boolean(known?.id) } : null,
      sessions: rows.map((row) => ({
        who: whoIs(row),
        id: short(row.s.session),
        title: row.s.title,
        repo: row.s.repo,
        branch: row.s.branch,
        status: row.s.status ?? null,
        state: open(row) ? 'open' : 'ended',
        lastActive: activity(row),
        isThisSession: row.s.session === me,
      })),
    },
    null,
    2,
  )
}
