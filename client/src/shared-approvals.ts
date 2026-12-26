import { currentPins, decided, keysToUse } from "./keys.ts";
import { APPROVALS, ask, otherDevices, tell, type Peer } from "./device-signals.ts";
import { AGENT_NAME, FULL_ADDRESS, identities, loadStored, logFailure, whoAmI, withRelayDeadline, type Config } from "./lib.ts";
import { isDigest, type PublicKeys } from "./seal.ts";
import { decideVouched, emailOf, isApproved, vouchedBy, type Vouched } from "./trust.ts";

/** A signal takes 16 KiB. The keys, the signature and two long addresses leave about 5,700 bytes. */
const LIST_BYTES = 5600;
const LIST = "list";
const CHANGED = "changed";
/** A request of a device that is not approved can start a look, and the relay can invent such requests. */
const LOOK_AGAIN_MS = 10_000;
const LOOK_MS = 3000;
/** The device that asks waits 5 seconds for its answer, also when an approved device is off. */
const COVER_MS = 2000;

const deviceOf = (address: string) => address.split("/")[1]!;

/** One agent on each line: its device and name, and the hashes of its two keys. JSON would take more, because the signal quotes it again. */
const lineOf = ({ address, sign, box }: Vouched, email: string) => `${address.slice(email.length + 1)} ${sign} ${box}`;

/** What the device `by` says that the person approved there. It cannot vouch for its own agents, because an AI there can add one. */
function vouchedIn(config: Config, by: string, body: string): Vouched[] {
  return body.split("\n").flatMap((line) => {
    const [place, sign, box, ...more] = line.split(" ");
    const address = `${config.email}/${place}`;
    if (more.length || !FULL_ADDRESS.test(address) || emailOf(address) !== config.email || !isDigest(sign) || !isDigest(box)) return [];
    return deviceOf(address) === config.device || deviceOf(address) === by || !AGENT_NAME.test(deviceOf(address)) ? [] : [{ address, sign, box }];
  });
}

/** As many agents as a signal takes. */
function listFor(config: Config): string {
  let list = "";
  for (const vouched of vouchedBy(approvedPins(config), config.email)) {
    const longer = list + (list && "\n") + lineOf(vouched, config.email);
    if (Buffer.byteLength(longer) > LIST_BYTES) break;
    list = longer;
  }
  return list;
}

const approvedPins = (config: Config) => currentPins().filter((pin) => pin.email === config.email && pin.comparison === "matched" && pin.address !== null && deviceOf(pin.address) !== config.device);

/** This computer's agents. Another computer can have approved only some of them, and says nothing to the others, so each of them asks. */
function ownAgents(): Config[] {
  const stored = loadStored();
  return stored?.machine && stored.device ? identities({ ...stored, machine: stored.machine, device: stored.device }) : [];
}

async function approvedPeers(config: Config, deadline: number): Promise<Peer[]> {
  const addresses = new Set(approvedPins(config).map((pin) => pin.address));
  if (!addresses.size) return [];
  const me = await withRelayDeadline(Math.max(1, deadline - Date.now()), () => whoAmI(config));
  const found = await otherDevices(config, me.agents.filter((agent) => addresses.has(agent.address)), deadline);
  return [...found.values()].filter((peer): peer is Peer => "keys" in peer && isApproved(currentPins(), config.email, peer.keys));
}

/** A device that is approved here now, because another approved device of the person approved it. */
export interface Shared {
  device: string;
  by: string;
}

/** Approves here what an approved device of the person says that it approved. */
async function takeOver(config: Config, peer: Peer, body: string): Promise<Shared[]> {
  const done = new Set(approvedPins(config).map((pin) => pin.address));
  const by = deviceOf(peer.address);
  const waiting = vouchedIn(config, by, body).filter(({ address }) => !done.has(address));
  if (!waiting.length) return [];
  // The keys come from the relay as at each first use. What the device signed says whether they are the ones that it approved.
  await Promise.all(waiting.map(({ address }) => withRelayDeadline(5000, () => keysToUse(config, address)).catch(() => {})));
  const { devices } = await decided(config, (pins) => {
    const now = isApproved(pins, config.email, peer.keys) ? decideVouched(pins, config.email, waiting) : pins;
    return { do: "taken", pins: now, devices: now.filter((pin) => !pins.includes(pin)).map((pin) => deviceOf(pin.address!)) };
  });
  return [...new Set(devices)].map((device) => ({ device, by }));
}

/** Asks the person's approved devices which others they approved. One that has not approved this device says nothing. `heard` runs after each answer. */
export async function learnApprovals(ms: number, heard: () => void = () => {}): Promise<Shared[]> {
  const deadline = Date.now() + ms;
  const own = ownAgents();
  if (!own[0]) return [];
  const peers = await approvedPeers(own[0], deadline);
  const waiting = new Set(peers.map(({ address }) => address));
  const answered = new AbortController();
  const taking: Promise<Shared[]>[] = [];
  await Promise.all(own.map((config) => ask(config, peers.map((peer) => ({ peer })), APPROVALS, LIST, deadline, answered.signal, ({ peer, reply }) => {
    if (!waiting.delete(peer.address)) return;
    taking.push(takeOver(config, peer, reply!.body).finally(heard));
    if (!waiting.size) answered.abort();
  })));
  const shared = (await Promise.all(taking)).flat();
  return shared.filter((one, i) => shared.findIndex((other) => other.device === one.device) === i);
}

/** Has the person's approved devices look at what this one approved. One that is off looks when its watcher runs again. */
export async function tellApprovals(ms: number): Promise<void> {
  const deadline = Date.now() + ms;
  const own = ownAgents();
  const peers = own[0] ? await approvedPeers(own[0], deadline) : [];
  await Promise.all(own.flatMap((config) => peers.map((peer) => tell(config, peer, APPROVALS, CHANGED, Math.max(1, deadline - Date.now())).catch(() => {}))));
}

export interface ApprovalsWatch {
  /** Looks now, or after the look that runs. */
  look(): Promise<void>;
  /** Whether an approved device approved the holder of these keys. */
  covers(config: Config, keys: PublicKeys): Promise<boolean>;
  answer(config: Config, approved: boolean, body: string): string | undefined;
}

/** The watcher's part: one look at a time, whatever the number of its agents. `tellPerson` hears of each device that a look approves. */
export function watchApprovals(tellPerson: (shared: Shared) => void): ApprovalsWatch {
  let running: Promise<void> | null = null;
  let again = false;
  let lookedAt = 0;
  const waiting = new Set<() => void>();

  async function run(): Promise<void> {
    do {
      again = false;
      lookedAt = Date.now();
      try {
        for (const shared of await learnApprovals(LOOK_MS, () => waiting.forEach((check) => check()))) tellPerson(shared);
      } catch (e) {
        logFailure("look for approvals", 0, e);
      }
    } while (again);
  }

  function look(): Promise<void> {
    if (running) again = true;
    return (running ??= run().finally(() => (running = null)));
  }

  return {
    look,
    async covers(config, keys) {
      const approved = () => isApproved(currentPins(), config.email, keys);
      if (!running && Date.now() - lookedAt < LOOK_AGAIN_MS) return approved();
      const ended = running ?? look();
      // A device that is off never answers, so this does not wait for all of them.
      await new Promise<void>((resolve) => {
        const check = () => {
          if (approved()) done();
        };
        const done = () => {
          clearTimeout(timer);
          waiting.delete(check);
          resolve();
        };
        const timer = setTimeout(done, COVER_MS);
        waiting.add(check);
        void ended.then(done);
      });
      return approved();
    },
    answer(config, approved, body) {
      // The person is asked nothing here: the device wants no access, only the list.
      if (!approved) return;
      if (body === CHANGED) return void look();
      if (body !== LIST) return;
      return listFor(config);
    },
  };
}
