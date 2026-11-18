import { spawn } from 'node:child_process'
import { join } from 'node:path'
import { setTimeout as sleep } from 'node:timers/promises'
import { fileURLToPath } from 'node:url'

export type Machine = 'ana' | 'bob'
export type Service = Machine | 'relay'
export type Result = { code: number; stdout: string; stderr: string }
export type BotReply = { page?: string; status?: string; text?: string; rules?: string; error?: string; ok?: boolean }

const harnessDir = fileURLToPath(new URL('..', import.meta.url))
const botPorts: Record<Machine, number> = { ana: 17001, bob: 17002 }
export const relayUrl = 'http://127.0.0.1:18080'

function run(args: string[], input?: string, echo = false): Promise<Result> {
  return new Promise((resolve, reject) => {
    const child = spawn('docker', args, { stdio: ['pipe', 'pipe', 'pipe'] })
    let stdout = ''
    let stderr = ''
    child.stdout.on('data', (chunk: Buffer) => {
      stdout += chunk
      if (echo) process.stderr.write(chunk)
    })
    child.stderr.on('data', (chunk: Buffer) => {
      stderr += chunk
      if (echo) process.stderr.write(chunk)
    })
    child.on('error', reject)
    child.on('close', (code) => resolve({ code: code ?? 1, stdout, stderr }))
    child.stdin.end(input)
  })
}

function ensure(result: Result, what: string): Result {
  if (result.code !== 0) throw new Error(`${what} failed (${result.code}): ${result.stderr || result.stdout}`)
  return result
}

const relayDbScript = [
  "const { DatabaseSync } = require('node:sqlite')",
  'const db = new DatabaseSync(process.env.HANDOFF_DB, { readOnly: true })',
  'console.log(JSON.stringify(db.prepare(process.argv[1]).all(...JSON.parse(process.argv[2]))))',
].join('\n')

export function compose(files: string[] = ['compose.yml']) {
  const base = ['compose', ...files.flatMap((file) => ['-f', join(harnessDir, file)])]

  function exec(service: Service, args: string[], options: { user?: string; input?: string } = {}): Promise<Result> {
    return run([...base, 'exec', '-T', '-u', options.user ?? 'dev', service, ...args], options.input)
  }

  async function bot<T = BotReply>(machine: Machine, path: string, body?: unknown): Promise<T> {
    const token = ensure(await exec(machine, ['cat', '/home/person/bot-token'], { user: 'person' }), `reading ${machine} bot token`).stdout.trim()
    const response = await fetch(`http://127.0.0.1:${botPorts[machine]}${path}`, {
      method: body === undefined ? 'GET' : 'POST',
      headers: { authorization: `Bearer ${token}`, 'content-type': 'application/json' },
      body: body === undefined ? null : JSON.stringify(body),
    })
    return (await response.json()) as T
  }

  return {
    exec,
    bot,
    async up(): Promise<void> {
      ensure(await run([...base, 'up', '-d', '--build'], undefined, true), 'compose up')
    },
    async down(): Promise<void> {
      ensure(await run([...base, 'down', '-v', '--remove-orphans']), 'compose down')
    },
    async logs(service: Service): Promise<string> {
      const result = ensure(await run([...base, 'logs', '--no-color', service]), `logs ${service}`)
      return result.stdout + result.stderr
    },
    async relayDb<Row = Record<string, unknown>>(query: string, ...params: (string | number | null)[]): Promise<Row[]> {
      const result = ensure(await exec('relay', ['node', '-e', relayDbScript, query, JSON.stringify(params)], { user: 'node' }), 'relay db query')
      return JSON.parse(result.stdout) as Row[]
    },
    async waitHealthy(timeoutMs = 120000): Promise<void> {
      const deadline = Date.now() + timeoutMs
      const healthy = async (): Promise<boolean> => {
        try {
          await fetch(relayUrl)
          for (const machine of Object.keys(botPorts) as Machine[]) {
            if ((await bot(machine, '/health')).ok !== true) return false
          }
          return true
        } catch {
          return false
        }
      }
      while (!(await healthy())) {
        if (Date.now() > deadline) throw new Error(`relay and person bots not healthy after ${timeoutMs} ms`)
        await sleep(500)
      }
    },
  }
}

export const { up, down, exec, bot, logs, relayDb, waitHealthy } = compose()
