import { json, pathOf } from "./core.ts";

/** The paths of the web site's host. The landing page links to the others with relative addresses. */
const SITE_PATHS = new Set(["/", "/install.sh", "/install.ps1", "/terms", "/privacy"]);

/**
 * The answer that a request gets for the host that it names, when the relay has a web site at
 * `siteUrl`, or null when the relay answers it as usual.
 *
 * On the site's host the relay serves only the landing page and the files that the page links
 * to. The `www.` name of that host goes to the site. On each other host, which is the relay's
 * own, the root goes to the site and the rest is the relay's API.
 */
export function siteAnswer(request: Request, siteUrl: string | undefined): Response | null {
  if (siteUrl === undefined) return null;
  const site = new URL(siteUrl);
  const url = new URL(request.url);
  const path = pathOf(url);
  if (url.hostname === `www.${site.hostname}`) return redirect(301, `${site.origin}${url.pathname}${url.search}`);
  if (url.hostname === site.hostname) return SITE_PATHS.has(path) ? null : json(404, { error: "not_found" });
  if (path === "/" && (request.method === "GET" || request.method === "HEAD")) return redirect(302, site.href);
  return null;
}

const redirect = (status: 301 | 302, location: string) => new Response(null, { status, headers: { location, "cache-control": "no-store" } });
