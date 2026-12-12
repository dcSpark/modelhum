// Serves the files of a release, so that installing needs no access to the repository: the
// client for each platform, the app, the skill, the installer, and their checksums.
//
//   GET /download/latest           the tag of the newest release of the relay's flavor, as text
//   GET /download/latest/<file>    a file of that release
//   GET /download/<tag>/<file>     a file of one release, such as /download/v0.4.0/checksums.txt
//
// A release holds the files of every flavor. The store keeps the tag of each flavor's newest
// release under the flavor's latest key (latestKey in flavor.ts).

export interface StoredFile {
  body: BodyInit | null;
  size: number;
  etag?: string;
}

export interface FileStore {
  get(key: string, withBody: boolean): Promise<StoredFile | null>;
}

export const DOWNLOAD_PREFIX = "/download";

const TAG = /^v\d+\.\d+\.\d+(?:-[0-9A-Za-z.]+)?$/;
const FILE = /^[A-Za-z0-9][A-Za-z0-9._-]{0,99}$/;

export const isReleaseTag = (text: string) => TAG.test(text);

function contentType(file: string): string {
  if (file.endsWith(".zip")) return "application/zip";
  if (file.endsWith(".sh")) return "text/x-shellscript; charset=utf-8";
  if (file.endsWith(".ps1")) return "text/plain; charset=utf-8";
  if (file.endsWith(".md")) return "text/markdown; charset=utf-8";
  if (file.endsWith(".txt")) return "text/plain; charset=utf-8";
  return "application/octet-stream";
}

const refuse = (status: number, error: string, detail: string) =>
  new Response(JSON.stringify({ error, detail }), { status, headers: { "content-type": "application/json", "cache-control": "no-store" } });

async function latestTag(store: FileStore, latest: string): Promise<string | null> {
  const pointer = await store.get(latest, true);
  if (!pointer || pointer.body === null) return null;
  const tag = (await new Response(pointer.body).text()).trim();
  return TAG.test(tag) ? tag : null;
}

/** `latest` is the key in the store that holds the tag of the newest release: latestKey() of the relay's flavor. */
export async function serveDownload(request: Request, store: FileStore, latest = "latest"): Promise<Response | null> {
  const { pathname } = new URL(request.url);
  if (pathname !== DOWNLOAD_PREFIX && !pathname.startsWith(`${DOWNLOAD_PREFIX}/`)) return null;
  if (request.method !== "GET" && request.method !== "HEAD") return refuse(405, "method_not_allowed", "release files can only be read");
  const withBody = request.method === "GET";
  const parts = pathname.slice(DOWNLOAD_PREFIX.length + 1).split("/");
  const [release = "", file] = parts;

  if (parts.length === 1 && release === "latest") {
    const tag = await latestTag(store, latest);
    if (!tag) return refuse(404, "no_release", "no release has been published here yet");
    return new Response(withBody ? `${tag}\n` : null, { status: 200, headers: { "content-type": "text/plain; charset=utf-8", "cache-control": "no-store" } });
  }
  if (parts.length !== 2 || file === undefined || !FILE.test(file) || (release !== "latest" && !TAG.test(release))) {
    return refuse(404, "not_found", "ask for /download/latest/<file> or /download/<release tag>/<file>");
  }

  const tag = release === "latest" ? await latestTag(store, latest) : release;
  if (!tag) return refuse(404, "no_release", "no release has been published here yet");
  const found = await store.get(`${tag}/${file}`, withBody);
  if (!found) return refuse(404, "not_found", `release ${tag} has no file ${file}`);

  const headers = new Headers({
    "content-type": contentType(file),
    "content-length": String(found.size),
    "content-disposition": `attachment; filename="${file}"`,
    "cache-control": release === "latest" ? "no-store" : "public, max-age=3600",
    "x-content-type-options": "nosniff",
    "x-modelhum-release": tag,
  });
  if (found.etag) headers.set("etag", found.etag);
  return new Response(withBody ? found.body : null, { status: 200, headers });
}

export function memoryStore(files: Record<string, string | Uint8Array>): FileStore {
  return {
    async get(key, withBody) {
      const value = files[key];
      if (value === undefined) return null;
      const bytes = typeof value === "string" ? new TextEncoder().encode(value) : new Uint8Array(value);
      return { body: withBody ? bytes : null, size: bytes.byteLength };
    },
  };
}
