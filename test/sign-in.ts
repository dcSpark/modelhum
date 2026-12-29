import assert from "node:assert/strict";
import { signedIn } from "./fake-clerk.ts";
import { until, type relayAndMachines } from "./harness.ts";

type Machine = ReturnType<ReturnType<typeof relayAndMachines>["machine"]>;

/** Sets a machine up with the sign-in in a browser, which pins no keys on any machine. Returns what setup printed. With `typed`, setup runs at a terminal where the person types that. */
export async function signInWith(relayUrl: string, who: Machine, email: string, args: string[] = [], extra: Record<string, string> = {}, typed?: string): Promise<string> {
  const asking = who.start(["setup", ...args], typed, extra, { terminal: typed !== undefined });
  const code = await until(() => /enter this code:\r?\n {2}([A-Z]{4}-[A-Z]{4})\r?\n/.exec(asking.output().stdout)?.[1] ?? (asking.ended() && assert.fail(asking.output().stderr)), "the code");
  const person = signedIn(Date.now, email, { name: "Person" });
  const post = async (path: string, body: object) => {
    const response = await fetch(relayUrl + path, { method: "POST", headers: { authorization: `Bearer ${person}`, "content-type": "application/json" }, body: JSON.stringify(body) });
    assert.equal(response.status, 200, `${path}: ${await response.clone().text()}`);
    return await response.json() as { address: string; agents: { agent: string }[] };
  };
  await post("/v1/person", {});
  const seen = await post("/v1/links/look", { code });
  await post("/v1/links/answer", { code, approve: true, address: seen.address, agents: seen.agents.map((a) => a.agent) });
  const done = await asking.done;
  assert.equal(done.code, 0, done.stderr);
  return done.stdout;
}
