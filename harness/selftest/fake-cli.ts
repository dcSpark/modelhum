import { execFileSync } from 'node:child_process'
import { createServer } from 'node:http'
import type { AddressInfo } from 'node:net'

const [mode = '', timeoutMs = '60000', first = '', second = ''] = process.argv.slice(2)

const escape = (value: string) => value.replace(/[&<>"]/g, (c) => `&#${c.charCodeAt(0)};`)

const shared = `
const status = document.querySelector('#status')
const b64 = (buf) => btoa(String.fromCharCode(...new Uint8Array(buf))).replace(/\\+/g, '-').replace(/\\//g, '_').replace(/=+$/, '')
const post = (path, body) => fetch(path, { method: 'POST', body: JSON.stringify(body) }).then((r) => r.json())
const on = (id, fn) => document.querySelector(id).addEventListener('click', async () => {
  try { status.textContent = await fn() } catch (error) { status.textContent = 'error: ' + error.message }
})
`

const pages: Record<string, { body: string; script: string }> = {
  signin: {
    body: `<p id="email">${escape(first)}</p><input id="code"><button id="submit">Continue</button>`,
    script: `
on('#submit', async () => {
  const { ok } = await post('/code', { code: document.querySelector('#code').value })
  if (!ok) throw new Error('wrong code')
  const email = document.querySelector('#email').textContent
  const credential = await navigator.credentials.create({ publicKey: {
    rp: { id: 'localhost', name: 'Handoff' },
    user: { id: crypto.getRandomValues(new Uint8Array(16)), name: email, displayName: email },
    challenge: crypto.getRandomValues(new Uint8Array(32)),
    pubKeyCredParams: [{ type: 'public-key', alg: -7 }],
    authenticatorSelection: { residentKey: 'required', userVerification: 'required' },
  } })
  await post('/event', { event: 'created', credentialId: b64(credential.rawId) })
  return 'done'
})`,
  },
  approve: {
    body: `<p id="action">Send a briefing</p><p id="recipient">bob@acme.test</p><pre id="content">${escape(first)}</pre><p id="findings">No findings</p><button id="approve">Approve</button><button id="refuse">Refuse</button>`,
    script: `
on('#approve', async () => {
  const assertion = await navigator.credentials.get({ publicKey: {
    challenge: crypto.getRandomValues(new Uint8Array(32)), rpId: 'localhost', userVerification: 'required',
  } })
  const flags = new Uint8Array(assertion.response.authenticatorData)[32]
  await post('/event', { event: 'asserted', credentialId: b64(assertion.rawId), up: (flags & 1) !== 0, uv: (flags & 4) !== 0 })
  return 'done'
})
on('#refuse', async () => {
  await post('/event', { event: 'refused' })
  return 'done'
})`,
  },
  open: {
    body: `<pre id="content">${escape(first)}</pre><p id="rules">${escape(second)}</p><button id="release">Release</button>`,
    script: `
status.textContent = 'done'
on('#release', async () => {
  await post('/event', { event: 'released' })
  return 'released'
})`,
  },
}

const page = pages[mode]
if (!page) throw new Error(`usage: fake-cli.ts signin|approve|open <timeoutMs> <text> [rules]`)
const html = `<!doctype html><html><head><meta charset="utf-8"><title>Handoff</title></head><body data-handoff-page="${mode}">${page.body}<p id="status"></p><script type="module">${shared}${page.script}</script></body></html>`

const timer = setTimeout(() => {
  console.log(JSON.stringify({ event: 'timeout' }))
  process.exit(2)
}, Number(timeoutMs))

const server = createServer(async (req, res) => {
  let raw = ''
  for await (const chunk of req) raw += chunk
  if (req.method === 'GET' && req.url === '/') {
    res.writeHead(200, { 'content-type': 'text/html; charset=utf-8' })
    res.end(html)
  } else if (req.method === 'POST' && req.url === '/code') {
    res.end(JSON.stringify({ ok: (JSON.parse(raw) as { code: string }).code === second }))
  } else if (req.method === 'POST' && req.url === '/event') {
    console.log(raw)
    res.end('{}', () => {
      clearTimeout(timer)
      server.close()
      server.closeAllConnections()
    })
  } else {
    res.writeHead(404)
    res.end()
  }
})

server.listen(0, '127.0.0.1', () => {
  execFileSync('xdg-open', [`http://localhost:${(server.address() as AddressInfo).port}/`])
})
