// Entry point of the relay. Configuration comes from the environment:
//
//   PORT                     port to listen on (default 8787)
//   HANDOFF_DB               path of the SQLite file (default ./handoff-relay.db)
//   HANDOFF_JOIN_CODE        when set, creating an account needs this code
//   HANDOFF_PUBLIC_URL       the address people reach the relay at, for the landing page
//   HANDOFF_INSTALL_COMMAND  the install command shown on the landing page
//   HANDOFF_RELAY_VERSION    version string reported by /healthz
//   HANDOFF_DOWNLOADS_DIR    a folder with the release files, as <folder>/<tag>/<file> and the
//                            newest tag in <folder>/latest. When set, the relay serves them at
//                            /download and the installer it serves fetches them from there.
//   HANDOFF_CLERK_PUBLISHABLE_KEY  when set, people sign in with this Clerk application, and
//                                  accounts are only made by signing in
//   HANDOFF_CLERK_AUDIENCE   when set, a sign-in token must name this audience

import { readFileSync } from "node:fs";
import { clerkFromPublishableKey } from "./clerk.ts";
import { folderStore, serve, sqliteSql } from "./node.ts";

const env = (name: string) => {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
};

// The source checkout and the container keep the installers next to the relay directory.
function installScript(name: "install.sh" | "install.ps1"): string | undefined {
  try {
    return readFileSync(new URL(`../../${name}`, import.meta.url), "utf8");
  } catch {
    return undefined;
  }
}

const port = Number(env("PORT") ?? 8787);
const dbPath = env("HANDOFF_DB") ?? "./handoff-relay.db";
const sql = sqliteSql(dbPath);
const downloadsDir = env("HANDOFF_DOWNLOADS_DIR");
const { server } = serve(
  {
    sql,
    joinCode: env("HANDOFF_JOIN_CODE"),
    publicUrl: env("HANDOFF_PUBLIC_URL"),
    installCommand: env("HANDOFF_INSTALL_COMMAND"),
    installScript: installScript("install.sh"),
    windowsInstallScript: installScript("install.ps1"),
    version: env("HANDOFF_RELAY_VERSION"),
    clerk: env("HANDOFF_CLERK_PUBLISHABLE_KEY") ? clerkFromPublishableKey(env("HANDOFF_CLERK_PUBLISHABLE_KEY")!, env("HANDOFF_CLERK_AUDIENCE")) : undefined,
  },
  downloadsDir ? folderStore(downloadsDir) : undefined,
);

server.listen(port, () => {
  const signUp = env("HANDOFF_CLERK_PUBLISHABLE_KEY") ? "accounts by sign-in" : `join code ${env("HANDOFF_JOIN_CODE") ? "required" : "not required"}`;
  console.log(`handoff relay listening on port ${port}, database ${dbPath}, ${signUp}`);
});

for (const signal of ["SIGINT", "SIGTERM"] as const) {
  process.on(signal, () => {
    server.close(() => {
      sql.close();
      process.exit(0);
    });
    server.closeAllConnections();
  });
}
