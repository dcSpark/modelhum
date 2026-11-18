import { createHash, timingSafeEqual } from 'node:crypto'
import { readFile, readdir } from 'node:fs/promises'
import { createServer, type IncomingMessage } from 'node:http'
import { setTimeout as sleep } from 'node:timers/promises'
import { chromium, type CDPSession, type Page } from 'playwright'

type Reply = { page: string; status: string; text: string; rules?: string }
type Outcome = { decision: string; reply: Reply | { error: string } }
type Act = (page: Page, kind: string, deadline: number) => Promise<Outcome>
type ApproveRule = { mustContain?: string[] }
type Policy = { approve: ApproveRule[]; signin: boolean }
type LogEntry = { at: string; page: string; url: string; text: string; decision: string }

const home = '/home/person'
const queueFile = '/run/handoff-open/queue'
const defaultTimeoutMs = 30000

const tokenDigest = digest((await readFile(`${home}/bot-token`, 'utf8')).trim())
const context = await chromium.launchPersistentContext(`${home}/chromium-profile`, { channel: 'chromium', headless: true })
const log: LogEntry[] = []
const usedMail = new Set<string>()
const unclaimed: string[] = []
const waiters: ((url: string) => void)[] = []
let credentials: Awaited<ReturnType<typeof exportCredentials>> = []
let policy: Policy | null = null
let serial: Promise<unknown> = Promise.resolve()

function digest(value: string): Buffer {
  return createHash('sha256').update(value).digest()
}

async function exportCredentials(cdp: CDPSession, authenticatorId: string) {
  return (await cdp.send('WebAuthn.getCredentials', { authenticatorId })).credentials
}

function remaining(deadline: number): number {
  return Math.max(1, deadline - Date.now())
}

function arrive(url: string): void {
  if (policy) {
    void visit(url, Date.now() + defaultTimeoutMs, autoAct(policy))
    return
  }
  const waiter = waiters.shift()
  if (waiter) waiter(url)
  else unclaimed.push(url)
}

function nextUrl(deadline: number): Promise<string> {
  const url = unclaimed.shift()
  if (url !== undefined) return Promise.resolve(url)
  return new Promise((resolve, reject) => {
    const waiter = (next: string) => {
      clearTimeout(timer)
      resolve(next)
    }
    const timer = setTimeout(() => {
      waiters.splice(waiters.indexOf(waiter), 1)
      reject(new Error('no page opened before the timeout'))
    }, remaining(deadline))
    waiters.push(waiter)
  })
}

async function tailQueue(): Promise<void> {
  let consumed = 0
  for (;;) {
    const lines = (await readFile(queueFile, 'utf8').catch(() => '')).split('\n').slice(0, -1)
    for (const url of lines.slice(consumed)) arrive(url)
    consumed = lines.length
    await sleep(100)
  }
}

// The virtual authenticator belongs to one page's CDP session, so its
// credentials are carried from page to page through the bot's memory.
function visit(url: string, deadline: number, act: Act): Promise<Outcome> {
  const run = async (): Promise<Outcome> => {
    const entry: LogEntry = { at: new Date().toISOString(), page: '', url, text: '', decision: '' }
    log.push(entry)
    const page = await context.newPage()
    page.on('pageerror', (error) => console.log(`bot: page error on ${url}: ${error.message}`))
    const cdp = await context.newCDPSession(page)
    await cdp.send('WebAuthn.enable', { enableUI: false })
    const { authenticatorId } = await cdp.send('WebAuthn.addVirtualAuthenticator', {
      options: {
        protocol: 'ctap2',
        transport: 'internal',
        hasResidentKey: true,
        hasUserVerification: true,
        isUserVerified: true,
        automaticPresenceSimulation: true,
      },
    })
    for (const credential of credentials) await cdp.send('WebAuthn.addCredential', { authenticatorId, credential })
    let outcome: Outcome
    try {
      await page.goto(url, { timeout: remaining(deadline) })
      const body = page.locator('body[data-handoff-page]')
      await body.waitFor({ state: 'attached', timeout: remaining(deadline) })
      entry.page = (await body.getAttribute('data-handoff-page')) ?? ''
      outcome = await act(page, entry.page, deadline)
      if ('text' in outcome.reply) entry.text = outcome.reply.text
    } catch (error) {
      const message = (error instanceof Error ? error.message : String(error)).split('\n')[0] ?? ''
      outcome = { decision: `error: ${message}`, reply: { error: message } }
    }
    credentials = await exportCredentials(cdp, authenticatorId)
    await page.close()
    entry.decision = outcome.decision
    console.log(`bot: ${entry.page || '?'} ${url} -> ${entry.decision}`)
    return outcome
  }
  const result = serial.then(run)
  serial = result.catch(() => undefined)
  return result
}

function bodyText(page: Page): Promise<string> {
  return page.locator('body').innerText()
}

async function waitStatus(page: Page, finals: string[], deadline: number): Promise<string> {
  const handle = await page.waitForFunction(
    (finals) => {
      const status = document.querySelector('#status')?.textContent?.trim() ?? ''
      return finals.includes(status) || status.startsWith('error:') ? status : false
    },
    finals,
    { timeout: remaining(deadline) },
  )
  return (await handle.jsonValue()) as string
}

function wrongPage(kind: string, wanted: string): Outcome {
  return { decision: 'none', reply: { error: `expected a ${wanted} page, got ${kind || 'no page kind'}` } }
}

async function newestCode(email: string, deadline: number): Promise<string> {
  const dir = `${home}/mail/${email.trim().toLowerCase()}`
  while (Date.now() < deadline) {
    const names = (await readdir(dir).catch(() => [] as string[]))
      .filter((name) => /^\d+\.json$/.test(name) && !usedMail.has(`${dir}/${name}`))
      .sort((a, b) => parseInt(b) - parseInt(a))
    const newest = names[0]
    if (newest !== undefined) {
      const mail = JSON.parse(await readFile(`${dir}/${newest}`, 'utf8')) as { code?: unknown }
      if (typeof mail.code === 'string') {
        usedMail.add(`${dir}/${newest}`)
        return mail.code
      }
    }
    await sleep(200)
  }
  throw new Error(`no unused sign-in mail for ${email}`)
}

async function signIn(page: Page, deadline: number, email?: string): Promise<Outcome> {
  await page.locator('#submit').waitFor({ timeout: remaining(deadline) })
  const shown = await page.locator('#email').evaluate((el) => (el instanceof HTMLInputElement ? el.value : el.textContent ?? '').trim())
  if (email !== undefined && email.trim().toLowerCase() !== shown.toLowerCase()) {
    return { decision: 'none', reply: { error: `sign-in page is for ${shown}, not ${email}` } }
  }
  const text = await bodyText(page)
  await page.locator('#code').fill(await newestCode(shown, deadline))
  await page.locator('#submit').click()
  return { decision: 'signin', reply: { page: 'signin', status: await waitStatus(page, ['done'], deadline), text } }
}

function missingFrom(text: string, rule: ApproveRule): string[] {
  return (rule.mustContain ?? []).filter((needle) => !text.includes(needle))
}

async function decide(page: Page, deadline: number, text: string, decision: 'approve' | 'refuse'): Promise<Outcome> {
  await page.locator(decision === 'approve' ? '#approve' : '#refuse').click()
  return { decision, reply: { page: 'approve', status: await waitStatus(page, [decision === 'approve' ? 'done' : 'refused'], deadline), text } }
}

async function approvalText(page: Page, deadline: number): Promise<string> {
  await page.locator('#approve').waitFor({ timeout: remaining(deadline) })
  return bodyText(page)
}

async function read(page: Page, deadline: number, release: boolean): Promise<Outcome> {
  let status = await waitStatus(page, ['done'], deadline)
  const text = await bodyText(page)
  const rulesEl = page.locator('#rules')
  const rules = (await rulesEl.count()) > 0 ? ((await rulesEl.textContent()) ?? '').trim() : ''
  const canRelease = (await page.locator('#release').count()) > 0
  if (release && canRelease) {
    await page.locator('#release').click()
    status = await waitStatus(page, ['released'], deadline)
  }
  return { decision: release && canRelease ? 'release' : 'read', reply: { page: 'open', status, text, rules } }
}

function autoAct(active: Policy): Act {
  return async (page, kind, deadline) => {
    if (kind === 'signin') return active.signin ? signIn(page, deadline) : { decision: 'ignored', reply: { error: 'sign-in not allowed by policy' } }
    if (kind === 'open') return read(page, deadline, false)
    if (kind !== 'approve') return { decision: 'ignored', reply: { error: `unknown page ${kind}` } }
    const text = await approvalText(page, deadline)
    const matches = active.approve.some((rule) => missingFrom(text, rule).length === 0)
    return decide(page, deadline, text, matches ? 'approve' : 'refuse')
  }
}

class BadRequest extends Error {}

function stringList(value: unknown, field: string): string[] | undefined {
  if (value === undefined) return undefined
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) throw new BadRequest(`${field} must be a list of strings`)
  return value
}

function timeoutOf(body: Record<string, unknown>): number {
  const { timeoutMs } = body
  if (timeoutMs === undefined) return defaultTimeoutMs
  if (typeof timeoutMs !== 'number' || timeoutMs <= 0) throw new BadRequest('timeoutMs must be a positive number')
  return timeoutMs
}

type Response = [status: number, body: unknown]

async function manual(body: Record<string, unknown>, act: Act): Promise<Response> {
  if (policy) throw new BadRequest('an auto policy is active')
  const deadline = Date.now() + timeoutOf(body)
  const { reply } = await visit(await nextUrl(deadline), deadline, act)
  return ['error' in reply ? 422 : 200, reply]
}

const routes: Record<string, (body: Record<string, unknown>) => Promise<Response>> = {
  'GET /health': async () => [200, { ok: true }],
  'GET /log': async () => [200, log],
  'POST /signin': async (body) => {
    if (typeof body.email !== 'string') throw new BadRequest('email must be a string')
    const email = body.email
    return manual(body, (page, kind, deadline) => (kind === 'signin' ? signIn(page, deadline, email) : Promise.resolve(wrongPage(kind, 'signin'))))
  },
  'POST /approve': async (body) => {
    const rule = { mustContain: stringList(body.mustContain, 'mustContain') }
    const decision = body.decision
    if (decision !== 'approve' && decision !== 'refuse') throw new BadRequest('decision must be approve or refuse')
    return manual(body, async (page, kind, deadline) => {
      if (kind !== 'approve') return wrongPage(kind, 'approve')
      const text = await approvalText(page, deadline)
      const missing = missingFrom(text, rule)
      if (missing.length > 0) return { decision: 'none', reply: { error: `approval page lacks ${JSON.stringify(missing)}` } }
      return decide(page, deadline, text, decision)
    })
  },
  'POST /open': async (body) => {
    const release = body.release === true
    return manual(body, (page, kind, deadline) => (kind === 'open' ? read(page, deadline, release) : Promise.resolve(wrongPage(kind, 'open'))))
  },
  'POST /policy': async (body) => {
    const auto = body.auto
    if (auto === null) {
      policy = null
      return [200, { ok: true }]
    }
    if (typeof auto !== 'object') throw new BadRequest('auto must be null or an object')
    const { approve, signin } = auto as Record<string, unknown>
    if (!Array.isArray(approve) || typeof signin !== 'boolean') throw new BadRequest('auto needs approve (list) and signin (boolean)')
    policy = {
      signin,
      approve: approve.map((rule: unknown) => ({ mustContain: stringList((rule as Record<string, unknown> | null)?.mustContain, 'mustContain') })),
    }
    for (const url of unclaimed.splice(0)) arrive(url)
    return [200, { ok: true }]
  },
}

async function readJson(req: IncomingMessage): Promise<Record<string, unknown>> {
  let raw = ''
  for await (const chunk of req) raw += chunk
  if (raw === '') return {}
  const parsed: unknown = JSON.parse(raw)
  if (typeof parsed !== 'object' || parsed === null || Array.isArray(parsed)) throw new BadRequest('body must be a JSON object')
  return parsed as Record<string, unknown>
}

createServer(async (req, res) => {
  const send = (status: number, value: unknown) => {
    res.writeHead(status, { 'content-type': 'application/json' })
    res.end(JSON.stringify(value))
  }
  const auth = req.headers.authorization ?? ''
  if (!auth.startsWith('Bearer ') || !timingSafeEqual(digest(auth.slice(7)), tokenDigest)) return send(401, { error: 'unauthorized' })
  const route = routes[`${req.method} ${(req.url ?? '').split('?')[0]}`]
  if (!route) return send(404, { error: 'not found' })
  try {
    send(...(await route(await readJson(req))))
  } catch (error) {
    send(error instanceof BadRequest || error instanceof SyntaxError ? 400 : 500, { error: error instanceof Error ? error.message : String(error) })
  }
}).listen(7000, '0.0.0.0', () => console.log('bot: listening on 7000'))

void tailQueue()
