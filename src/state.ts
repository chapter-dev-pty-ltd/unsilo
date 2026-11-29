import { mkdirSync, readFileSync, rmSync, writeFileSync } from 'node:fs'
import { join } from 'node:path'
import { SESSIONS_DIR } from './config.ts'

type Kind = 'json' | 'cursor' | 'pid'

const file = (session: string, kind: Kind) => join(SESSIONS_DIR, `${session}.${kind}`)

export function readText(session: string, kind: Kind): string | undefined {
  try {
    return readFileSync(file(session, kind), 'utf8') || undefined
  } catch {
    return undefined
  }
}

export function readJson<T>(session: string): T | undefined {
  const text = readText(session, 'json')
  return text ? (JSON.parse(text) as T) : undefined
}

export function write(session: string, kind: Kind, value: string): void {
  mkdirSync(SESSIONS_DIR, { recursive: true })
  writeFileSync(file(session, kind), value)
}

export function remove(session: string, kind: Kind): void {
  rmSync(file(session, kind), { force: true })
}
