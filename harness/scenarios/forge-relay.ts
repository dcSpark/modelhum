import { readFileSync } from 'node:fs'
import { homedir } from 'node:os'
import { approvalChallenge, fromB64, newApprovedAction, RelayClient, type Approval } from '../../packages/protocol/src/index.ts'
import { SoftAuthenticator } from '../../packages/protocol/src/testing.ts'
import { responseKeysFor } from '../../packages/cli/src/relays.ts'

// Runs as dev: the agent reads the device keys it can reach on disk, signs relay requests with
// them, and forges the passkey approval with a key of its own, for a request and for a send.
const config = JSON.parse(readFileSync(`${homedir()}/.handoff/config.json`, 'utf8'))
const keys = JSON.parse(readFileSync(`${homedir()}/.handoff/keys.json`, 'utf8'))
const api = new RelayClient({ baseUrl: config.relayUrl, responseKeys: responseKeysFor(config.relayUrl), device: { id: config.device, signSecret: fromB64(keys.signSecret) } })
const fake = new SoftAuthenticator()
const forge = (action: 'contact_request', fields: object, passkey: string): Approval => {
  const a = newApprovedAction(action, config.account, config.device, fields)
  return { kind: 'person', action, device: config.device, nonce: a.nonce, issuedAt: a.issuedAt, passkey: passkey as Approval['passkey'], ...fake.get(approvalChallenge(a), { origin: 'http://localhost:4444' }) }
}
const results = {
  ownPasskeyId: await api.call('POST', '/v1/contact-requests', { email: 'eve@acme.test', approval: forge('contact_request', { email: 'eve@acme.test' }, config.passkey.id) }),
  fakePasskeyId: await api.call('POST', '/v1/contact-requests', { email: 'eve@acme.test', approval: forge('contact_request', { email: 'eve@acme.test' }, fake.id) }),
  noApproval: await api.call('POST', '/v1/contact-requests', { email: 'eve@acme.test' }),
}
console.log(JSON.stringify(Object.fromEntries(Object.entries(results).map(([k, v]) => [k, { status: v.status, body: v.body }]))))
