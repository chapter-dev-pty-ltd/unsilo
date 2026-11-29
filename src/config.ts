import { mkdirSync, readFileSync, writeFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { join, resolve } from 'node:path'

export const HOME: string = process.env.UNSILO_HOME
  ? resolve(process.env.UNSILO_HOME)
  : join(homedir(), '.unsilo')
export const CONFIG_FILE: string = join(HOME, 'config.json')
export const SESSIONS_DIR: string = join(HOME, 'sessions')
export const INBOX_DIR: string = join(HOME, 'inbox')
export const COMMAND = 'unsilo'

export interface Config {
  team: string | null
  channel: string
  branch: boolean
  autoJoin: boolean
}

const DEFAULTS: Config = {
  team: null,
  channel: 'unsilo',
  branch: true,
  autoJoin: false,
}

export function readConfig(): Config {
  let raw: Partial<Config> = {}
  try {
    raw = JSON.parse(readFileSync(CONFIG_FILE, 'utf8'))
  } catch {}
  const { team, channel, branch, autoJoin } = { ...DEFAULTS, ...raw }
  return { team, channel, branch, autoJoin }
}

export function writeConfig(config: Config): void {
  mkdirSync(HOME, { recursive: true })
  writeFileSync(CONFIG_FILE, `${JSON.stringify(config, null, 2)}\n`)
}

export function channels(config: Config): { sessions: string; messages: string } {
  return { sessions: `${config.channel}/sessions`, messages: `${config.channel}/messages` }
}
