import { mkdirSync, writeFileSync } from 'node:fs'
import { createServer } from 'node:http'
import { DatabaseSync } from 'node:sqlite'

const mailDir = process.env.HANDOFF_DEV_MAIL_DIR ?? '/mail'
new DatabaseSync(process.env.HANDOFF_DB ?? '/data/relay.db').exec('create table if not exists selftest (x)')

createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  if (req.method === 'POST' && req.url === '/mail') {
    const { to, code } = JSON.parse(raw) as { to: string; code: string }
    const dir = `${mailDir}/${to.trim().toLowerCase()}`
    const file = `${dir}/${Date.now()}.json`
    mkdirSync(dir, { recursive: true })
    writeFileSync(file, JSON.stringify({ to, subject: 'Your Handoff sign-in code', text: `Your code is ${code}`, code }))
    res.end(JSON.stringify({ file }))
    return
  }
  res.end('{}')
}).listen(Number(process.env.HANDOFF_PORT ?? 8080))
