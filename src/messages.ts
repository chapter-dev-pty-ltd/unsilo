import { execFileSync } from 'node:child_process'
import { copyFileSync, existsSync, mkdirSync, mkdtempSync, rmSync } from 'node:fs'
import { tmpdir } from 'node:os'
import { basename, join } from 'node:path'
import { spec, type Agent } from './agent.ts'
import { board, download as downloadFile } from './board.ts'
import { channels, COMMAND, INBOX_DIR, type Config } from './config.ts'
import {
  ago,
  describeSession,
  HEARTBEAT_MS,
  isId,
  listed,
  open,
  short,
  whoIs,
  type Listed,
  type Session,
} from './sessions.ts'
import { readJson, readText, remove, write } from './state.ts'

export interface Known {
  // The session's record on the board; none until it joins.
  id?: string | undefined
  record: Session
  transcript?: string | undefined
  handle?: string | undefined
  cwd?: string | undefined
}

const LISTEN_MS = 23 * 3600_000
const MAX_TEXT = 10_000

const sleep = (ms: number) => Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, ms)

// Reading any message's ID returns its whole thread: the root and every reply. A read straight
// after a reply is posted can lack it, so this can come back empty for a message that exists.
function findMessage(config: Config, id: string): any {
  const { message, replies = [] } = board(config, ['read', id])
  return [message, ...replies].find((m: any) => m?.id === id)
}

function existingMessage(config: Config, id: string): any {
  const message = findMessage(config, id)
  if (!message) throw new Error(`No message ${id} on the board.`)
  return message
}

// Taken before a session registers, so nothing sent to it is ever missed.
export function seedCursor(config: Config, session: string): void {
  const { cursor } = board(config, ['read', channels(config).messages, '--limit', '1'])
  if (cursor) write(session, 'cursor', cursor)
}

export function stopListener(session: string): boolean {
  const pid = Number(readText(session, 'pid'))
  remove(session, 'pid')
  if (!pid || !isListener(pid)) return false
  killTree(pid)
  return true
}

// The vercel command runs a native binary of its own, which outlives its parent when killed alone.
function killTree(pid: number): void {
  let children: string[] = []
  try {
    children = execFileSync('pgrep', ['-P', String(pid)], { encoding: 'utf8' }).split('\n')
  } catch {}
  for (const child of children.filter(Boolean)) killTree(Number(child))
  try {
    process.kill(pid)
  } catch {}
}

function replyTo(labels: { from?: string; to?: string }, me: string): string | undefined {
  if (labels.from && labels.from !== me) return labels.from
  if (labels.to && labels.to !== me) return labels.to
  return undefined
}

interface Target {
  to: string
  re: string | undefined
  said: string
  mailbox: boolean
}

function mailbox(handle: string, row: Listed | undefined): Target {
  const said = row ? whoIs(row) : `@${handle}`
  return { to: `@${handle}`, re: undefined, said, mailbox: true }
}

function resolveTarget(config: Config, to: string, me: string, rows: Listed[]): Target {
  if (to === 'team') return { to: 'team', re: undefined, said: 'the team', mailbox: false }
  if (to.startsWith('msg_')) {
    const other = replyTo(existingMessage(config, to).labels ?? {}, me)
    if (!other) throw new Error(`${to} isn't a message between connected sessions.`)
    if (other === 'team') return { to: 'team', re: to, said: 'the team', mailbox: false }
    if (other.startsWith('@')) {
      const handle = other.slice(1)
      return mailbox(
        handle,
        rows.find((r) => r.handle === handle),
      )
    }
    return toSession(other, to, rows)
  }
  const matches = rows.filter((r) => r.s.session !== me && isId(r.s.session, to))
  const [only] = matches
  if (!only) {
    throw new Error(
      `No session with id ${to}. Send to a session id from \`${COMMAND} sessions\`, team, or a message id to reply in its thread.`,
    )
  }
  if (matches.length > 1)
    throw new Error(`${to} matches ${matches.length} sessions: give more of the id.`)
  return toSession(only.s.session, undefined, rows)
}

// A closed session can't take it, so it waits for its person's next session.
function toSession(session: string, re: string | undefined, rows: Listed[]): Target {
  const row = rows.find((r) => r.s.session === session)
  if (row && !open(row)) return mailbox(row.handle, row)
  return { to: session, re, said: describeSession(row, session), mailbox: false }
}

export function send(
  config: Config,
  to: string | undefined,
  given: string,
  options: { transcript?: boolean | undefined },
  me: string | undefined,
): string {
  if (!me) throw new Error('Which session? Run send from inside a session, or add --session <id>.')
  if (!to) throw new Error(`Who to? ${COMMAND} send <session id | team | message id> "<text>"`)
  let text = given
  let transcript: { from: string; name: string } | undefined
  if (options.transcript) {
    const known = readJson<Known>(me)
    if (!known?.transcript || !existsSync(known.transcript)) {
      throw new Error("This session's transcript isn't known yet. Try again after this turn.")
    }
    const slug = (known.record.title ?? 'session').toLowerCase().replace(/[^a-z0-9]+/g, '-')
    transcript = { from: known.transcript, name: `${slug}-${short(me)}.jsonl` }
    if (!text.trim()) text = 'The full transcript of this session is attached.'
  }
  if (!text.trim()) throw new Error('Nothing to send: give the text, or pipe it in.')
  if (text.length > MAX_TEXT) {
    throw new Error(`That's ${text.length} characters; a message holds ${MAX_TEXT}. Shorten it.`)
  }
  const target = resolveTarget(config, to, me, listed(config))
  // The board uploads attachments by file name, so the copy is what the reader sees.
  const dir = transcript ? mkdtempSync(join(tmpdir(), 'unsilo-')) : undefined
  let posted: any
  try {
    const attach: string[] = []
    if (dir && transcript) {
      const copy = join(dir, transcript.name)
      copyFileSync(transcript.from, copy)
      attach.push('--attach', copy)
    }
    posted = board(
      config,
      [
        'post',
        target.re ?? channels(config).messages,
        '-',
        '--label',
        `to=${target.to}`,
        '--label',
        `from=${me}`,
        ...attach,
      ],
      text,
    )
  } finally {
    if (dir) rmSync(dir, { recursive: true, force: true })
  }
  const id = posted.message.id as string
  if (target.mailbox) {
    return `${target.said} has no session open, so this is in their mailbox (${id}): the next session they start gets it, within ${MAILBOX_DAYS} days. Their reply wakes this session if it's still open, or waits in your mailbox if not.`
  }
  return `Sent to ${target.said} (${id}). A reply wakes this session on its own; don't wait for it.`
}

const MAILBOX_DAYS = 7

// Claimed, so only one of the person's sessions hands each message over.
export function collectMailbox(config: Config, session: string, handle: string): string {
  // claude -p has nobody to hand messages to.
  if (process.env.CLAUDE_CODE_SESSION_ATTENDED === '0') return ''
  const { threads } = board(config, [
    'read',
    channels(config).messages,
    '--label',
    `to=@${handle}`,
    '--limit',
    '100',
  ])
  const since = Date.now() - MAILBOX_DAYS * 86400_000
  const waiting = (threads as { message: any }[])
    .map((t) => t.message)
    .filter((m) => !m.deleted && !m.labels?.claimed && Date.parse(m.createdAt) > since)
    .sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt))
  if (!waiting.length) return ''
  for (const m of waiting) board(config, ['label', m.id, `claimed=${session}`])
  const rows = listed(config)
  const lines = [
    `While your user was away, ${waiting.length === 1 ? 'a message' : `${waiting.length} messages`} came for them on the team board:`,
  ]
  for (const m of waiting) {
    const from = m.labels?.from as string
    const sender = describeSession(
      rows.find((r) => r.s.session === from),
      from,
      m.author?.handle,
    )
    const files = (m.attachments ?? []) as { name?: string }[]
    const attached = files.length ? ` [attached: ${files.map((f) => f.name).join(', ')}]` : ''
    lines.push(`- From ${sender}, ${ago(m.createdAt)} (${m.id}): ${m.text}${attached}`)
  }
  lines.push(
    `In your first reply, before anything else, tell your user about ${waiting.length === 1 ? 'it' : 'them'}. Then handle each as the unsilo skill says for an incoming message: your user replies, and nothing goes back without their OK (${COMMAND} send <message id> "<reply>").`,
  )
  return lines.join('\n')
}

// Codex shows this as a user message, so it stays short: how to handle it is in the start-up context.
export const DELIVERY_HEADER = `${COMMAND} ·`

function delivery(message: any, sender: string): string {
  const scope = message.labels?.to === 'team' ? ' · to team' : ''
  const files = (message.attachments ?? []) as { name?: string }[]
  const lines = [`${DELIVERY_HEADER} from ${sender}${scope}`, '', message.text, '']
  if (files.length) {
    const names = files.map((f) => f.name ?? 'a file').join(', ')
    lines.push(`📎 ${names} → ${COMMAND} download ${message.id}`)
  }
  lines.push(`↩ ${COMMAND} send ${message.id} "<reply>"`)
  return lines.join('\n')
}

// Board label filters also match on a thread's root, so a reply to one session in a thread that
// went to the whole team reaches every listener: only the message's own labels decide.
function addressedTo(
  labels: Record<string, string | undefined>,
  session: string,
  joined: boolean,
): boolean {
  if (!labels.to || labels.from === session) return false
  return labels.to === session || (joined && labels.to === 'team')
}

// The labels arrive in a step after the post, so a fresh message can still be without them, or
// not be in its thread's read yet.
function settled(config: Config, id: string): any {
  for (let tries = 0; ; tries++) {
    const message = findMessage(config, id)
    if (message?.labels?.to || tries >= 4) return message
    sleep(1000)
  }
}

export function listen(config: Config, session: string, agent: Agent): number {
  // In claude -p a waiting hook keeps the run from exiting, and nobody is there to talk to.
  if (process.env.CLAUDE_CODE_SESSION_ATTENDED === '0') return 0
  const { wake } = spec(agent)
  // Each turn's listener takes over: only the latest one's wake reaches the session.
  stopListener(session)
  if (readJson<Known>(session)?.record.state === 'ended') return 0
  write(session, 'pid', String(process.pid))
  if (!readText(session, 'cursor')) seedCursor(config, session)
  const deadline = Date.now() + LISTEN_MS
  let failures = 0
  let wakeFailures = 0
  try {
    while (Date.now() < deadline) {
      heartbeat(config, session)
      // A session off the board hears only replies to what it sent.
      const joined = Boolean(readJson<Known>(session)?.id)
      const cursor = readText(session, 'cursor')
      let event: any
      try {
        event = board(config, [
          'wait',
          channels(config).messages,
          '--label',
          joined ? `to=${session}|team` : `to=${session}`,
          '--timeout',
          `${HEARTBEAT_MS / 1000}s`,
          ...(cursor ? ['--after', cursor] : []),
        ]).event
        failures = 0
      } catch (error: any) {
        if (/timeout|Nothing matched/i.test(String(error?.stdout ?? error))) continue
        if (++failures > 5) return 0
        sleep(5000)
        continue
      }
      const id = (event.message ?? event.payload)?.id as string | undefined
      // A labelled post also emits labels.changed for the same message.
      const message = event.type === 'message.posted' && id ? settled(config, id) : undefined
      if (!message || !addressedTo(message.labels ?? {}, session, joined)) {
        write(session, 'cursor', event.cursor)
        continue
      }
      const from = message.labels.from as string
      const sender = describeSession(
        listed(config).find((r) => r.s.session === from),
        from,
        message.author?.handle,
      )
      // The cursor only moves on once the message is handed over: after repeated failures the
      // listener stops, and the next one (from the session's next turn) tries it again.
      let woke: 'exit' | 'queued'
      try {
        woke = wake(session, delivery(message, sender))
      } catch {
        if (++wakeFailures > 5) return 0
        sleep(5000)
        continue
      }
      wakeFailures = 0
      write(session, 'cursor', event.cursor)
      if (woke === 'exit') return 2
    }
    return 0
  } finally {
    remove(session, 'pid')
  }
}

// A pid file outlives a listener that was killed, and its pid can be reused by an unrelated process.
function isListener(pid: number): boolean {
  try {
    const command = execFileSync('ps', ['-o', 'command=', '-p', String(pid)], { encoding: 'utf8' })
    return /unsilo.* listen/.test(command)
  } catch {
    return false
  }
}

function heartbeat(config: Config, session: string): void {
  const id = readJson<Known>(session)?.id
  if (!id) return
  try {
    board(config, ['label', id, `alive=${new Date().toISOString()}`])
  } catch {}
}

export function download(config: Config, id: string | undefined): string {
  if (!id) throw new Error(`Which message? ${COMMAND} download <message id>`)
  const files = (existingMessage(config, id).attachments ?? []) as { id: string; name?: string }[]
  if (!files.length) return `${id} has no attachments.`
  const dir = join(INBOX_DIR, id)
  mkdirSync(dir, { recursive: true })
  return files
    .map((f) => {
      const path = join(dir, basename(f.name ?? f.id))
      downloadFile(config, f.id, path)
      return path
    })
    .join('\n')
}
