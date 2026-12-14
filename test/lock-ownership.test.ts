import assert from "node:assert/strict";
import { spawn, spawnSync } from "node:child_process";
import { once } from "node:events";
import { existsSync, mkdtempSync, readFileSync, rmSync, utimesSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { test, type TestContext } from "node:test";

function fixture(t: TestContext) {
  const root = mkdtempSync(join(tmpdir(), "modelhum-owner-"));
  t.after(() => rmSync(root, {force:true, recursive:true}));
  const env = { ...process.env, HOME: root, MODELHUM_HOME: root, HANDOFF_HOME: root,
    MODELHUM_AUTO_UPDATE: "off", MODELHUM_SENTRY_DSN: "off" };
  const args = (script: string) => ["--input-type=module", "-e", `
    import {locked, withLock} from "${new URL("../client/src/lib.ts",import.meta.url).href}";
    import {writeFileSync, readFileSync, writeSync} from "node:fs";
    import {join} from "node:path";
    const file = name => join(process.env.MODELHUM_HOME, name);
    ${script}`];
  return { root, env, args };
}

for (const name of ["config.lock","channels.lock"]) {
  test(name + " survives a paused owner and is recoverable after process death", async t => {
    const {root,env,args} = fixture(t);
    const run = name === "config.lock" ? "locked" : 'fn => withLock(file("channels.lock"),fn)';
    const holder = spawn(process.execPath, args(`
      const run = ${run};
      await run(async () => {
        writeSync(1, "ready");
        Atomics.wait(new Int32Array(new SharedArrayBuffer(4)), 0, 0, 60000);
      });
    `), {env,stdio:["ignore","pipe","inherit"]});
    const exited = once(holder,"exit");
    t.after(async () => { if (holder.exitCode === null && holder.signalCode === null) holder.kill(); await exited; });
    try {
      assert.equal(await Promise.race([once(holder.stdout,"data").then(([b])=>String(b)),exited.then(()=>"exited")]),"ready");
      const past = new Date(Date.now()-180000);
      utimesSync(join(root,name),past,past);
      const attempt = spawnSync(process.execPath,args(`
        try {
          ${name === "config.lock" ? 'await locked(async () => writeFileSync(file("overlap"),"yes"), AbortSignal.timeout(300));'
            : 'await withLock(file("channels.lock"), () => writeFileSync(file("overlap"),"yes"));'}
        } catch(e) {
          if (e.name !== "TimeoutError" && e.code !== 3) throw e;
        }
      `),{env,encoding:"utf8",timeout:8000});
      assert.equal(attempt.status,0,attempt.stderr);
      assert.equal(existsSync(join(root,"overlap")),false,"another process entered while the owner was alive");
      assert.ok(existsSync(join(root,name)));
    } finally {
      holder.kill("SIGKILL");
      await exited;
    }
    const recover = spawnSync(process.execPath, args(`
      const run = ${run};
      await run(() => writeFileSync(file("recovered"), "yes"));
    `),{env,encoding:"utf8",timeout:8000});
    assert.equal(recover.status,0,recover.stderr);
    assert.equal(readFileSync(join(root,"recovered"),"utf8"),"yes");
    assert.equal(existsSync(join(root,name)), false);
  });
}

test("concurrent recovery and release serialize updates", async t => {
  const {root,env,args} = fixture(t);
  writeFileSync(join(root,"count"),"0");
  const dead = spawnSync(process.execPath, ["-e",""],{env});
  assert.equal(dead.status,0);
  writeFileSync(join(root,"config.lock"),String(dead.pid));
  const workers = Array.from({length:6},()=>spawn(process.execPath,args(`
    for (let i=0;i<4;i++) await locked(async () => {
      const n = Number(readFileSync(file("count")));
      await new Promise(resolve => setTimeout(resolve,5));
      writeFileSync(file("count"),String(n+1));
    });
  `),{env,stdio:"inherit"}));
  const results = await Promise.all(workers.map(worker => once(worker,"exit")));
  assert.ok(results.every(([code]) => code === 0));
  assert.equal(readFileSync(join(root,"count"),"utf8"),"24");
});
