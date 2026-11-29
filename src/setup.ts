import { execFileSync, spawnSync } from 'node:child_process'
import {
  copyFileSync,
  cpSync,
  existsSync,
  mkdirSync,
  readdirSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs'
import { dirname, join } from 'node:path'
import { fileURLToPath } from 'node:url'
import pkg from '../package.json' with { type: 'json' }
import { board } from './board.ts'
import {
  channels,
  COMMAND,
  CONFIG_FILE,
  readConfig,
  SESSIONS_DIR,
  writeConfig,
  type Config,
} from './config.ts'
import { AGENTS, spec, type Agent, type Group, type Hook } from './agent.ts'
import { endSession } from './hooks.ts'
import { stopListener } from './messages.ts'
import { select } from './prompt.ts'
import { short } from './sessions.ts'

const OURS = /(^|[/"'\s])unsilo"? (hook|listen)( --agent \w+)?$/

type Settings = { hooks?: Record<string, Group[]>; [key: string]: unknown }

const SETUPS = Object.keys(AGENTS) as Agent[]
const present = (agent: Agent) => agent === 'claude' || existsSync(spec(agent).home)

function readSettings(file: string): Settings {
  if (!existsSync(file)) return {}
  return JSON.parse(readFileSync(file, 'utf8'))
}

function withoutOurs(settings: Settings): Settings {
  const hooks: Record<string, Group[]> = {}
  for (const [event, groups] of Object.entries(settings.hooks ?? {})) {
    const kept = groups
      .map((g) => ({ ...g, hooks: g.hooks.filter((h) => !OURS.test(h.command ?? '')) }))
      .filter((g) => g.hooks.length)
    if (kept.length) hooks[event] = kept
  }
  const { hooks: _, ...rest } = settings
  return Object.keys(hooks).length ? { ...rest, hooks } : rest
}

function hooksInstalled(file: string): boolean {
  try {
    return Object.values(readSettings(file).hooks ?? {}).some((groups) =>
      groups.some((g) => g.hooks.some((h) => OURS.test(h.command ?? ''))),
    )
  } catch {
    return false
  }
}

function installHooks(agent: Agent, bin: string): void {
  const { file, hooks } = spec(agent)
  const run = (what: 'hook' | 'listen', extra: Partial<Hook> = {}): Hook => ({
    type: 'command',
    // Quoted, for an install path with spaces in it.
    command: `"${bin}" ${what} --agent ${agent}`,
    timeout: 20,
    ...extra,
  })
  const settings = withoutOurs(readSettings(file))
  for (const [event, groups] of Object.entries(hooks(run))) {
    settings.hooks = { ...settings.hooks, [event]: [...(settings.hooks?.[event] ?? []), ...groups] }
  }
  mkdirSync(dirname(file), { recursive: true })
  if (existsSync(file) && !existsSync(`${file}.before-unsilo`)) {
    copyFileSync(file, `${file}.before-unsilo`)
  }
  writeFileSync(file, `${JSON.stringify(settings, null, 2)}\n`)
}

function removeHooks(agent: Agent): void {
  const { file } = spec(agent)
  if (!existsSync(file)) return
  writeFileSync(file, `${JSON.stringify(withoutOurs(readSettings(file)), null, 2)}\n`)
}

const SKILLS = fileURLToPath(new URL('../skills', import.meta.url))

function installCommand(): string {
  const listed = spawnSync('npm', ['ls', '-g', '--depth=0', '--json', pkg.name], {
    encoding: 'utf8',
  })
  const installed = JSON.parse(listed.stdout || '{}').dependencies?.[pkg.name]?.version
  if (installed === pkg.version) return `The ${COMMAND} command is installed (${pkg.version}).`
  console.log(`Installing the ${COMMAND} command…`)
  const npm = spawnSync('npm', ['install', '-g', `${pkg.name}@${pkg.version}`], {
    stdio: 'inherit',
  })
  if (npm.status !== 0)
    throw new Error(`Couldn't install it. Run npm install -g ${pkg.name}, then ${COMMAND} setup.`)
  return `Installed the ${COMMAND} command (${pkg.version}).`
}

function whichBin(): string {
  try {
    return execFileSync('which', [COMMAND], { encoding: 'utf8' }).trim() || COMMAND
  } catch {
    return COMMAND
  }
}

function whoami(): string | undefined {
  const who = spawnSync('vercel', ['whoami'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'pipe'],
  })
  return who.status === 0 ? who.stdout.trim().split('\n').at(-1) || undefined : undefined
}

async function vercelUser(): Promise<string> {
  const tty = process.stdin.isTTY
  if (spawnSync('vercel', ['--version'], { stdio: 'ignore' }).status !== 0) {
    const install =
      tty &&
      (await select('unsilo talks to the board through the Vercel CLI. Install it now?', [
        { label: 'Yes', value: true },
        { label: 'No', value: false },
      ]))
    if (
      !install ||
      spawnSync('npm', ['install', '-g', 'vercel'], { stdio: 'inherit' }).status !== 0
    )
      throw new Error(
        'unsilo needs the Vercel CLI: npm install -g vercel, then vercel login, then setup again.',
      )
  }
  let user = whoami()
  if (!user && tty) {
    console.log('Log in to Vercel to continue.')
    spawnSync('vercel', ['login'], { stdio: 'inherit' })
    user = whoami()
  }
  if (!user) throw new Error('Log in to Vercel first: vercel login. Then run setup again.')
  return user
}

async function chooseTeam(asked: string | undefined, current: string | null): Promise<string> {
  if (asked) return asked
  if (current) return current
  const out = execFileSync('vercel', ['teams', 'ls', '--json'], {
    encoding: 'utf8',
    stdio: ['ignore', 'pipe', 'ignore'],
  })
  const teams = (JSON.parse(out.slice(out.indexOf('{'))).teams ?? []) as {
    slug: string
    name: string
  }[]
  const [first] = teams
  if (!first)
    throw new Error(
      "Your Vercel account isn't on a team. unsilo needs one your teammates are on too.",
    )
  if (teams.length === 1) return first.slug
  const list = teams.map((t, i) => `  ${i + 1}. ${t.slug}  (${t.name})`).join('\n')
  if (!process.stdin.isTTY) {
    throw new Error(
      `Which Vercel team does your team share? Run ${COMMAND} setup --team <slug> with one of:\n${list}`,
    )
  }
  return select(
    'Which Vercel team does your team share?',
    teams.map((t) => ({ label: t.slug, hint: t.name, value: t.slug })),
  )
}

function createChannels(config: Config): void {
  for (const channel of Object.values(channels(config))) {
    try {
      board(config, ['channels', 'create', channel])
    } catch {}
  }
}

export async function setup(options: {
  team?: string | undefined
  skipInstall?: boolean | undefined
}): Promise<string[]> {
  const said: string[] = []
  const user = await vercelUser()
  if (!options.skipInstall) said.push(installCommand())
  const config = readConfig()
  config.team = await chooseTeam(options.team, config.team)
  try {
    board(config, ['whoami'])
  } catch {
    throw new Error(
      `Couldn't reach the board on ${config.team}. Check you're a member (vercel teams ls), then setup again.`,
    )
  }
  writeConfig(config)
  createChannels(config)
  said.push(
    `On ${config.team}'s board as @${user}, in ${Object.values(channels(config)).join(' and ')}. Settings: ${CONFIG_FILE}`,
  )
  const bin = whichBin()
  const agents = SETUPS.filter(present)
  for (const agent of agents) {
    installHooks(agent, bin)
    for (const folder of spec(agent).skills) cpSync(SKILLS, folder, { recursive: true })
    const { rules } = spec(agent)
    if (rules) {
      mkdirSync(dirname(rules.file), { recursive: true })
      writeFileSync(rules.file, rules.text)
    }
  }
  const names = agents.map((a) => spec(a).name)
  said.push(
    `Installed the unsilo skill and the hooks that connect every session to the board, for ${names.join(', ').replace(/, ([^,]*)$/, ' and $1')}.`,
  )
  if (agents.includes('codex')) {
    said.push(
      'Codex runs new hooks only once you approve them, and the Codex app never asks: run codex once in a terminal and choose "Trust all and continue" (or approve them in /hooks). After that they run in the app too.',
    )
  }
  said.push(
    config.autoJoin
      ? `Ready. Every new session joins the board on its own. Ask one: "what's the team working on?"`
      : `Ready. Sessions can message teammates' sessions straight away, but stay off the board until you ask one to join it. To have every session join on its own, set "autoJoin": true in ${CONFIG_FILE}.`,
  )
  return said
}

export function doctor(me: string | undefined): string[] {
  const config = readConfig()
  return [
    `${COMMAND} ${pkg.version}. Settings: ${CONFIG_FILE}`,
    config.team
      ? `Team: ${config.team}. Channels: ${Object.values(channels(config)).join(', ')}`
      : `Not set up: run ${COMMAND} setup`,
    `Sharing branch: ${config.branch ? 'on' : 'off'}. New sessions join the board: ${config.autoJoin ? 'yes' : 'no, until joined (autoJoin)'}`,
    ...SETUPS.filter(present).map(
      (a) =>
        `${spec(a).name} hooks: ${hooksInstalled(spec(a).file) ? 'installed' : `missing (run ${COMMAND} setup)`}`,
    ),
    `Skill: ${spec('claude').skills.some((f) => existsSync(join(f, 'unsilo'))) ? 'installed' : 'missing'}`,
    ...(me ? [`This session: ${short(me)}`] : []),
  ]
}

export function disconnect(): string[] {
  const config = readConfig()
  for (const agent of SETUPS) {
    removeHooks(agent)
    for (const folder of spec(agent).skills)
      rmSync(join(folder, 'unsilo'), { recursive: true, force: true })
    const { rules } = spec(agent)
    if (rules) rmSync(rules.file, { force: true })
  }
  const sessions = existsSync(SESSIONS_DIR)
    ? readdirSync(SESSIONS_DIR)
        .filter((f) => f.endsWith('.json'))
        .map((f) => f.slice(0, -'.json'.length))
    : []
  let stopped = 0
  let ended = 0
  for (const session of sessions) {
    if (stopListener(session)) stopped++
    try {
      if (config.team && endSession(config, session)) ended++
    } catch {}
  }
  return [
    `Disconnected this machine: removed unsilo's hooks and skill from every agent, stopped ${stopped} listener${stopped === 1 ? '' : 's'} and marked ${ended} open session${ended === 1 ? '' : 's'} ended on the board.`,
    `Run ${COMMAND} setup to reconnect; your settings stay in ${CONFIG_FILE}. To remove the command too: npm uninstall -g ${pkg.name}`,
  ]
}
