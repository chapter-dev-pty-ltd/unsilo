import { execFileSync } from 'node:child_process'
import { COMMAND, type Config } from './config.ts'

function target(config: Config): string[] {
  if (!config.team) throw new Error(`${COMMAND} isn't set up yet. Run: ${COMMAND} setup`)
  return ['--scope', config.team]
}

// Inside Claude Code the Vercel CLI can print a <claude-code-hint/> line before the JSON.
const json = (out: string): any => JSON.parse(out.slice(out.indexOf('{')))

// A post's text goes in on stdin, as -, or text starting with a dash is read as an option.
export function board(config: Config, args: string[], input?: string): any {
  try {
    return json(
      execFileSync('vercel', ['board', ...args, '--json', ...target(config)], {
        encoding: 'utf8',
        input,
        stdio: [input === undefined ? 'ignore' : 'pipe', 'pipe', 'pipe'],
      }),
    )
  } catch (error: any) {
    // Some reads exit 1 while printing the whole result. Real failures print
    // { "status": "error", "reason": … }.
    const out = String(error?.stdout ?? '')
    let result: any
    try {
      result = json(out)
    } catch {
      throw error
    }
    if (result?.status === 'error') {
      throw Object.assign(new Error(result.message ?? 'The board refused that.'), { stdout: out })
    }
    return result
  }
}

export function download(config: Config, attachment: string, path: string): void {
  execFileSync('vercel', ['board', 'download', attachment, path, ...target(config)], {
    stdio: 'ignore',
  })
}
