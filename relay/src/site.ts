import { pathOf } from "./core.ts";

/**
 * A 302 to the web site at `siteUrl` for a browser that asks for the relay's root, or null when
 * the relay answers the request as usual.
 *
 * A browser asks with Accept: text/html. A program at the root, such as curl or an agent, gets
 * the setup steps as text, as on a relay with no site. The relay's other pages (/link, /terms,
 * /privacy), its installers and downloads, and its API do not change.
 */
export function browserToSite(request: Request, siteUrl: string | undefined): Response | null {
  if (siteUrl === undefined) return null;
  if (request.method !== "GET" && request.method !== "HEAD") return null;
  if (pathOf(new URL(request.url)) !== "/") return null;
  if (!(request.headers.get("accept") ?? "").includes("text/html")) return null;
  return new Response(null, { status: 302, headers: { location: new URL(siteUrl).href, "cache-control": "no-store", vary: "accept" } });
}
