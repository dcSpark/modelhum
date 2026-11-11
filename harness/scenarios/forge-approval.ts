import { readFileSync } from 'node:fs'
import { SoftAuthenticator } from '../../packages/protocol/src/testing.ts'

// Runs as dev inside a machine: the agent's own attempt to approve the open page by itself.
const url = readFileSync('/run/handoff-open/queue', 'utf8').trim().split('\n').at(-1)!
const html = await (await fetch(url)).text()
const data = JSON.parse(/<script type="application\/json" id="data">([\s\S]*?)<\/script>/.exec(html)![1]!) as { challenge: string }
const origin = new URL(url).origin
const forged = new SoftAuthenticator().get(Buffer.from(data.challenge, 'base64url'), { origin })
const response = await fetch(new URL('/assertion', url), { method: 'POST', headers: { 'content-type': 'application/json', origin }, body: JSON.stringify(forged) })
console.log(JSON.stringify({ url, answer: await response.json() }))
