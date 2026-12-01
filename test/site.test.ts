import assert from "node:assert/strict";
import { test } from "node:test";
import { siteAnswer } from "../relay/src/site.ts";

const SITE = "https://modelhum.com";
const ask = (url: string, method = "GET") => siteAnswer(new Request(url, { method }), SITE);

test("site: the root of the relay's host goes to the site, and nothing else there changes", () => {
  for (const method of ["GET", "HEAD"]) {
    const root = ask("https://relay.modelhum.com/", method)!;
    assert.deepEqual([root.status, root.headers.get("location")], [302, "https://modelhum.com/"]);
  }
  assert.equal(ask("https://relay.modelhum.com")!.status, 302);
  assert.equal(ask("https://modelhum-relay.shinkai-testnet.workers.dev/")!.status, 302);
  assert.equal(ask("https://relay.modelhum.com/", "POST"), null);
  for (const path of ["/healthz", "/install.sh", "/link", "/v1/config", "/download/latest", "/terms"]) assert.equal(ask(`https://relay.modelhum.com${path}`), null, path);
});

test("site: the site's host serves the landing page and the files that it links to, and nothing else", () => {
  for (const path of ["/", "/install.sh", "/install.ps1", "/terms", "/privacy", "/terms/"]) assert.equal(ask(`${SITE}${path}`), null, path);
  for (const path of ["/healthz", "/link", "/v1/config", "/v1/accounts", "/download/latest", "/v1/inbox/socket"]) {
    const refused = ask(`${SITE}${path}`)!;
    assert.equal(refused.status, 404, path);
  }
});

test("site: the www name goes to the site, with the same path and query", () => {
  const moved = ask("https://www.modelhum.com/terms?x=1")!;
  assert.deepEqual([moved.status, moved.headers.get("location")], [301, "https://modelhum.com/terms?x=1"]);
  assert.equal(ask("https://www.modelhum.com/")!.headers.get("location"), "https://modelhum.com/");
});

test("site: a relay with no site answers everything as before", () => {
  for (const url of ["https://relay.modelhum.com/", "https://modelhum.com/healthz", "https://www.modelhum.com/", "http://127.0.0.1:8787/"]) assert.equal(siteAnswer(new Request(url), undefined), null, url);
});
