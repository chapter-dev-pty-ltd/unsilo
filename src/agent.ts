import { execFileSync } from 'node:child_process'
import { existsSync, readdirSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join } from 'node:path'
import { SESSIONS_DIR } from './config.ts'
import type { Known } from './messages.ts'
import { readJson } from './state.ts'

export type Hook = {
  type: 'command'
  command: string
  timeout: number
  async?: boolean
  asyncRewake?: boolean
}
export type Group = { matcher?: string; hooks: Hook[] }
type Run = (what: 'hook' | 'listen', extra?: Partial<Hook>) => Hook

interface AgentSpec {
  name: string
  home: string
  file: string
  skills: string[]
  hooks: (run: Run) => Record<string, Group[]>
  // Claude Code sets CLAUDE_CODE_SESSION_ID for the commands it runs; Codex sets nothing.
  knowsSession: boolean
  wake: (session: string, text: string) => 'exit' | 'queued'
  title: (session: string, transcript: string) => string | null
  rules?: { file: string; text: string }
}

const HOME = homedir()
const CLAUDE = join(HOME, '.claude')
const CODEX = join(HOME, '.codex')

const CODEX_APP =
  '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex'

// The Codex desktop app runs hooks without a codex command on the PATH, so it falls back to the
// copy bundled with the app. UNSILO_CODEX names one installed somewhere else.
function codex(): string {
  if (process.env.UNSILO_CODEX) return process.env.UNSILO_CODEX
  try {
    execFileSync('which', ['codex'], { stdio: 'ignore' })
    return 'codex'
  } catch {
    return existsSync(CODEX_APP) ? CODEX_APP : 'codex'
  }
}

function lastMatch<T>(text: string, needle: string, pick: (entry: any) => T | undefined): T | null {
  let found: T | null = null
  for (const line of text.split('\n')) {
    if (!line.includes(needle)) continue
    try {
      found = pick(JSON.parse(line)) ?? found
    } catch {}
  }
  return found
}

// Codex keeps thread names out of the transcript, in an index it appends to on every rename.
function codexTitle(session: string): string | null {
  let index = ''
  try {
    index = readFileSync(join(CODEX, 'session_index.jsonl'), 'utf8')
  } catch {}
  return lastMatch(index, session, (e) => (e.id === session ? e.thread_name : undefined))
}

export const AGENTS = {
  claude: {
    name: 'Claude Code',
    home: CLAUDE,
    file: join(CLAUDE, 'settings.json'),
    skills: [join(CLAUDE, 'skills'), join(HOME, '.agents', 'skills')],
    // listen holds a wait open on the board; asyncRewake lets its exit wake an idle session.
    // Only on Stop: Claude Code holds a session's first prompt until a SessionStart listener exits.
    // It also drops the wake of a listener started before the latest prompt, so a prompt stops it.
    hooks: (run) => ({
      SessionStart: [{ matcher: 'startup|resume|compact', hooks: [run('hook')] }],
      UserPromptSubmit: [{ hooks: [run('hook')] }],
      Stop: [
        {
          hooks: [
            run('hook', { async: true, timeout: 30 }),
            run('listen', { asyncRewake: true, timeout: 86400 }),
          ],
        },
      ],
      SessionEnd: [{ hooks: [run('hook')] }],
    }),
    knowsSession: true,
    // asyncRewake: exit code 2 wakes the session with what was written to stderr.
    wake: (_session, text) => {
      process.stderr.write(`${text}\n`)
      return 'exit'
    },
    title: (_session, transcript) =>
      lastMatch(transcript, '"custom-title"', (e) =>
        e.type === 'custom-title' ? e.customTitle : undefined,
      ),
  },
  codex: {
    name: 'Codex',
    home: CODEX,
    file: join(CODEX, 'hooks.json'),
    skills: [join(CODEX, 'skills')],
    // No matcher on SessionStart: Codex runs it again after compacting, and the session needs its
    // unsilo id back in context then too. SessionEnd hooks get 3 seconds at most.
    hooks: (run) => ({
      SessionStart: [{ hooks: [run('hook')] }],
      Stop: [
        {
          hooks: [
            run('hook', { async: true, timeout: 30 }),
            run('listen', { async: true, timeout: 86400 }),
          ],
        },
      ],
      SessionEnd: [{ hooks: [run('hook', { timeout: 3 })] }],
    }),
    knowsSession: false,
    // Codex's background hooks can't start a turn; queueing a message into the session can.
    wake: (session, text) => {
      execFileSync(codex(), ['queue', '--thread', session, '--message', text], { stdio: 'ignore' })
      return 'queued'
    },
    title: (session) => codexTitle(session),
    // Codex's sandbox has no network, so these fail unless they run outside it. send stays out:
    // Codex asks before running it, so nothing reaches a teammate without the user's OK.
    rules: {
      file: join(CODEX, 'rules', 'unsilo.rules'),
      text: ['status', 'join', 'leave', 'sessions', 'download']
        .map((sub) => `prefix_rule(pattern=["unsilo", "${sub}"], decision="allow")\n`)
        .join(''),
    },
  },
} satisfies Record<string, AgentSpec>

export type Agent = keyof typeof AGENTS

export const spec = (agent: Agent): AgentSpec => AGENTS[agent]

export function asAgent(value: string | undefined): Agent {
  if (!value) return 'claude'
  if (Object.hasOwn(AGENTS, value)) return value as Agent
  throw new Error(`No agent called ${value}. unsilo knows ${Object.keys(AGENTS).join(', ')}.`)
}

export interface HookInput {
  hook_event_name: string
  session_id: string
  transcript_path?: string | undefined
  cwd?: string | undefined
}

// Grok runs Claude Code's hooks too, with camelCase input: that has no hook_event_name, so
// unsilo leaves Grok sessions alone.
export function hookInput(raw: Record<string, any>): HookInput | undefined {
  const { hook_event_name: event, session_id: session, transcript_path, cwd } = raw
  if (!event || !session) return undefined
  return { hook_event_name: String(event), session_id: String(session), transcript_path, cwd }
}

// The folder's session only when it's the one open there: with two, a guess could act as the
// wrong one.
export function currentSession(given: string | undefined): string | undefined {
  const named = given ?? process.env.CLAUDE_CODE_SESSION_ID ?? process.env.UNSILO_SESSION
  if (named) return named
  let files: string[] = []
  try {
    files = readdirSync(SESSIONS_DIR).filter((f) => f.endsWith('.json'))
  } catch {}
  const here = files
    .map((f) => readJson<Known>(f.slice(0, -'.json'.length)))
    .filter((k): k is Known => k?.record.state === 'active' && k.cwd === process.cwd())
  return here.length === 1 ? here[0]?.record.session : undefined
}
