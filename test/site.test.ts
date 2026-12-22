import assert from "node:assert/strict";
import { test } from "node:test";
import { browserToSite } from "../relay/src/site.ts";

const SITE = "https://modelhum.com";
const BROWSER = "text/html,application/xhtml+xml,application/xml;q=0.9,*/*;q=0.8";
const ask = (url: string, { method = "GET", accept }: { method?: string; accept?: string } = {}) =>
  browserToSite(new Request(url, { method, headers: accept === undefined ? {} : { accept } }), SITE);

test("site: a browser at the relay's root goes to the site", () => {
  for (const method of ["GET", "HEAD"]) {
    const root = ask("https://relay.modelhum.com/", { method, accept: BROWSER })!;
    assert.deepEqual([root.status, root.headers.get("location"), root.headers.get("vary")], [302, "https://modelhum.com/", "accept"]);
  }
  assert.equal(ask("https://relay.modelhum.com", { accept: BROWSER })!.status, 302);
  assert.equal(ask("https://modelhum-relay.shinkai-testnet.workers.dev/", { accept: BROWSER })!.status, 302);
});

test("site: a program at the root, and every other request, gets the relay's own answer", () => {
  for (const accept of [undefined, "*/*", "text/plain", "application/json"]) assert.equal(ask("https://relay.modelhum.com/", { accept }), null, String(accept));
  assert.equal(ask("https://relay.modelhum.com/", { method: "POST", accept: BROWSER }), null);
  for (const path of ["/link", "/terms", "/privacy", "/install.sh", "/install.ps1", "/download/latest", "/healthz", "/v1/config", "/nothing"]) {
    assert.equal(ask(`https://relay.modelhum.com${path}`, { accept: BROWSER }), null, path);
  }
});

test("site: a relay with no site answers everything as before", () => {
  assert.equal(browserToSite(new Request("https://relay.modelhum.com/", { headers: { accept: BROWSER } }), undefined), null);
});
