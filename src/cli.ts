#!/usr/bin/env node
import { spawn, spawnSync } from 'node:child_process'
import { fstatSync, readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { parseArgs } from 'node:util'
import pkg from '../package.json' with { type: 'json' }
import { asAgent, currentSession, hookInput } from './agent.ts'
import { CONFIG_FILE, readConfig } from './config.ts'
import { hook, join, leave, setStatus } from './hooks.ts'
import { download, listen, send } from './messages.ts'
import { sessions } from './sessions.ts'
import { disconnect, doctor, setup } from './setup.ts'

const USAGE = `unsilo ${pkg.version}

Turn your local Claude Code or Codex sessions into a multiplayer experience.
Share sessions, messages or files with your team, and see what everyone is working on.

Set up, once per machine:
  unsilo setup [--team <slug>]   Install the command, the skill and the hooks for each agent
                                 found, and pick the Vercel team your teammates share
  unsilo doctor                  What's set up, and where
  unsilo board                   Open your team's board in Vercel's viewer
  unsilo disconnect              Take this machine off the board: remove the hooks and the
                                 skill, stop every listener, mark open sessions ended.
                                 setup reconnects

In a session (your agent runs these):
  unsilo join                    Put this session on the board: teammates can see it, and team
                                 messages reach it. New sessions start off it (see autoJoin)
  unsilo leave                   Take this session off the board. It can still send messages,
                                 and replies still wake it
  unsilo status "text"           This session's status line: what it's working on right now
  unsilo sessions                Sessions on the board: who, their id, status, and how recently
           [--person <name>]     active. --person shows one person's, --all includes ended ones
           [--all]
  unsilo send <to> ["text"]      One command to ask, tell and reply. <to> is a session id from
              [--transcript]     sessions, team for everyone, or a message id to reply in its
                                 thread. Without text, it reads it from stdin. --transcript
                                 attaches this session's whole transcript. A session that's
                                 closed gets it in its person's mailbox, for their next session
  unsilo download <message id>   Download a message's attachments

  Outside Claude Code, add --session <id> (the session's start-up context gives it).

Run by the agents' hooks (--agent claude|codex):
  unsilo hook                    Register or refresh this session (reads the hook's input)
  unsilo listen                  Wait for messages to this session and wake it when one comes

Settings live in ${CONFIG_FILE}:
  team (the Vercel team), channel (prefix for <channel>/sessions and <channel>/messages,
  default unsilo), branch (post each session's git branch, default true), autoJoin (every new
  session joins the board, default false).`

// An agent's shell gives commands /dev/null as stdin, which isn't text to send.
function piped(): string {
  const stdin = fstatSync(0)
  return stdin.isFIFO() || stdin.isFile() ? readFileSync(0, 'utf8') : ''
}

const [command, ...rest] = process.argv.slice(2)
const hookCommand = command === 'hook' || command === 'listen'

try {
  const { values, positionals } = parseArgs({
    args: rest,
    allowPositionals: true,
    options: {
      all: { type: 'boolean' },
      person: { type: 'string' },
      transcript: { type: 'boolean' },
      team: { type: 'string' },
      agent: { type: 'string' },
      session: { type: 'string' },
      'skip-install': { type: 'boolean' },
      help: { type: 'boolean', short: 'h' },
      version: { type: 'boolean', short: 'v' },
    },
  })
  const config = readConfig()
  const me = () => currentSession(values.session)
  if (command === '--version' || command === '-v' || values.version) {
    console.log(pkg.version)
  } else if (
    !command ||
    command === 'help' ||
    command === '--help' ||
    command === '-h' ||
    values.help
  ) {
    console.log(USAGE)
  } else if (command === 'setup') {
    for (const line of await setup({ team: values.team, skipInstall: values['skip-install'] }))
      console.log(line)
  } else if (command === 'doctor') {
    for (const line of doctor(me())) console.log(line)
  } else if (command === 'join') {
    console.log(join(config, me()))
  } else if (command === 'leave') {
    console.log(leave(config, me()))
  } else if (command === 'status') {
    console.log(setStatus(config, positionals.join(' '), me()))
  } else if (command === 'board') {
    if (!config.team) throw new Error('Not set up: run unsilo setup')
    // From home: npx refuses to run inside a project whose devEngines names another package manager.
    const args = ['-y', '@vercel/board', 'inspect', '--scope', config.team]
    process.exitCode = spawnSync('npx', args, { stdio: 'inherit', cwd: homedir() }).status ?? 1
  } else if (command === 'disconnect') {
    for (const line of disconnect()) console.log(line)
  } else if (command === 'sessions') {
    console.log(sessions(config, values.person, Boolean(values.all), me()))
  } else if (command === 'send') {
    const [to, ...words] = positionals
    const options = { transcript: values.transcript }
    console.log(send(config, to, words.length ? words.join(' ') : piped(), options, me()))
  } else if (command === 'download') {
    console.log(download(config, positionals[0]))
  } else if (command === '_hook' && positionals[0]) {
    const input = hookInput(JSON.parse(Buffer.from(positionals[0], 'base64url').toString()))
    if (config.team && input) hook(config, input, asAgent(values.agent))
  } else if (hookCommand) {
    const agent = asAgent(values.agent)
    const input = hookInput(JSON.parse(readFileSync(0, 'utf8') || '{}'))
    if (!config.team || !input) process.exit(0)
    if (command === 'listen') {
      process.exitCode = listen(config, input.session_id, agent)
    } else if (input.hook_event_name === 'SessionStart') {
      // What it prints goes into the session's context, so it runs while the session waits.
      const said = hook(config, input, agent)
      if (said) console.log(said)
    } else {
      // The rest happens in a process of its own, so no hook holds up the session: Codex gives
      // SessionEnd 3 seconds at most.
      const payload = Buffer.from(JSON.stringify(input)).toString('base64url')
      const self = [...process.execArgv, process.argv[1] ?? '', '_hook', payload, '--agent', agent]
      spawn(process.execPath, self, { detached: true, stdio: 'ignore' }).unref()
    }
  } else {
    console.log(USAGE)
    process.exitCode = 1
  }
} catch (error) {
  console.error(error instanceof Error ? error.message : error)
  // A failing hook must never get in the way of the session it runs in.
  process.exitCode = hookCommand ? 0 : 1
}
