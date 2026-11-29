import { emitKeypressEvents } from 'node:readline'
import { styleText } from 'node:util'

export type Choice<T> = { label: string; hint?: string; value: T }

const HIDE_CURSOR = '\x1b[?25l'
const SHOW_CURSOR = '\x1b[?25h'

export function select<T>(question: string, choices: Choice<T>[], initial = 0): Promise<T> {
  const { stdin, stdout } = process
  if (!stdin.isTTY) throw new Error(`${question} (needs a terminal to answer)`)
  let index = Math.min(Math.max(initial, 0), choices.length - 1)
  let drawn = 0

  const draw = (lines: string[]) => {
    const up = drawn > 1 ? `\x1b[${drawn - 1}A` : ''
    stdout.write(`\r${up}\x1b[J${lines.join('\n')}`)
    drawn = lines.length
  }
  const render = () =>
    draw([
      `${styleText('cyan', '?')} ${styleText('bold', question)}`,
      ...choices.map((c, i) => {
        const hint = c.hint ? styleText('dim', `  ${c.hint}`) : ''
        return i === index ? styleText('cyan', `› ${c.label}`) + hint : `  ${c.label}${hint}`
      }),
      styleText('dim', '  ↑/↓ to move, enter to pick'),
    ])

  return new Promise((resolve) => {
    const done = () => {
      stdin.off('keypress', onKey)
      stdin.setRawMode(false)
      stdin.pause()
      stdout.write(SHOW_CURSOR)
    }
    const onKey = (_: string, key: { name?: string; ctrl?: boolean }) => {
      if (key.ctrl && key.name === 'c') {
        done()
        stdout.write('\n')
        process.exit(130)
      }
      if (key.name === 'up' || key.name === 'k')
        index = (index - 1 + choices.length) % choices.length
      else if (key.name === 'down' || key.name === 'j') index = (index + 1) % choices.length
      else if (key.name === 'return') {
        const picked = choices[index]!
        draw([
          `${styleText('green', '✔')} ${styleText('bold', question)} ${styleText('cyan', picked.label)}`,
        ])
        stdout.write('\n')
        done()
        return resolve(picked.value)
      } else return
      render()
    }
    emitKeypressEvents(stdin)
    stdin.setRawMode(true)
    stdin.resume()
    stdin.on('keypress', onKey)
    stdout.write(HIDE_CURSOR)
    render()
  })
}
