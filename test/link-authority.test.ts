import assert from "node:assert/strict";
import { existsSync } from "node:fs";
import { join } from "node:path";
import { test } from "node:test";
import { relayAndMachines } from "./harness.ts";
import { lyingRelay } from "./lying-relay.ts";

const { relay, machine } = relayAndMachines();

for (const kind of ["additional", "duplicate", "different device", "other page", "unrelated address"]) {
  test("A-18: validate the link reply for " + kind, async t => {
    const desk = machine(kind.split(" ")[0]!);
    const front = lyingRelay();
    await front.start(relay.url);
    t.after(() => front.stop());
    const email = "test@acme.test";
    const device = kind === "different device" ? "elsewhere" : "studio";
    const accountAgent = (agent: string) => ({
      agent, address: email + "/" + device + "/" + agent, token: "hk_" + (agent === "main" ? "1" : "2").repeat(43),
    });
    const agents = [accountAgent("main")];
    if (kind === "additional") agents.push(accountAgent("second"));
    if (kind === "duplicate") agents.push(accountAgent("main"));
    if (kind === "unrelated address") agents[0]!.address = "other@acme.test/studio/main";
    let machineId = "";
    const calls: string[] = [];
    front.lie({ pre(q) {
      calls.push(q.path);
      if (q.path === "/v1/config") return { signUp: "sign-in" };
      if (q.path === "/v1/links") {
        machineId = (q.body as { machine: string }).machine;
        const page = kind === "other page" ? "https://different.invalid/link" : front.url + "/link";
        return { page, code: "BCDF-GHJK", poll: "hl_" + "X".repeat(43), expires: Date.now() + 600_000 };
      }
      if (q.path === "/v1/links/poll") return { state: "approved", name: "Test", email, device, agents };
      if (q.path === "/v1/me") {
        const agent = agents.find(a => a.token === q.token)!.agent;
        return { email, device, agent, address: email + "/" + device + "/" + agent, machine: machineId, old: false, keys: null };
      }
      if (q.path === "/v1/agents/keys") return {};
    } });
    const args = ["setup", "--relay", front.url, "--wait", "0", "--device", "studio", "--no-browser"];
    const offer = await desk.run(args);
    if (kind === "other page") {
      assert.doesNotMatch(offer.stdout, /different\.invalid/);
      assert(offer.stdout.includes(front.url + "/link"));
      return;
    }
    assert.match(offer.stdout, /BCDF-GHJK/);
    await desk.run(args);
    assert(calls.includes("/v1/links/poll"));
    assert.equal(calls.includes("/v1/agents/keys"), false);
    assert.equal(existsSync(join(desk.home, "config.json")), false);
  });
}
