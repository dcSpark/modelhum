// Entry point of the relay. Configuration comes from the environment:
//
//   PORT                     port to listen on (default 8787)
//   MODELHUM_DB               path of the SQLite file (default ./modelhum-relay.db)
//   MODELHUM_JOIN_CODE        when set, creating an account needs this code
//   MODELHUM_PUBLIC_URL       the address people reach the relay at, for the landing page
//   MODELHUM_INSTALL_COMMAND  the install command shown on the landing page
//   MODELHUM_RELAY_VERSION    version string reported by /healthz
//   MODELHUM_DOWNLOADS_DIR    a folder with the release files, as <folder>/<tag>/<file> and the
//                            newest tag in <folder>/latest. When set, the relay serves them at
//                            /download and the installer it serves fetches them from there.
//   MODELHUM_CLERK_PUBLISHABLE_KEY  when set, people sign in with this Clerk application, and
//                                  accounts are only made by signing in
//   MODELHUM_MCP_CLIENT_ID   enable /mcp for this Clerk OAuth client and MODELHUM_PUBLIC_URL
//   MODELHUM_MCP_PLUGIN_CLIENT_ID  also accept the ChatGPT plugin's exact OAuth client ID
//   MODELHUM_OPENAI_APPS_CHALLENGE  when set, /.well-known/openai-apps-challenge answers with it
//   MODELHUM_CLERK_AUDIENCE   when set, a sign-in token must name this audience
//   MODELHUM_CLERK_WEBHOOK_SECRET  the signing secret of a Clerk webhook for user.deleted, sent to
//                                 /clerk/webhook. When set, a sign-in deleted in Clerk deletes its account.
//   MODELHUM_FLAVOR           the flavor of Modelhum in flavors.json that the relay is for
//                            (default production). /download/latest gives that flavor's newest
//                            release, and the installers that the relay serves install that flavor.

import { readFileSync } from "node:fs";
import { clerkFromPublishableKey } from "./clerk.ts";
import { parseFlavor } from "./flavor.ts";
import { folderStore, serve, sqliteSql } from "./node.ts";

const env = (name: string) => {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
};

function installScript(name: "install.sh" | "install.ps1"): string | undefined {
  try {
    return readFileSync(new URL(`../../${name}`, import.meta.url), "utf8");
  } catch {
    return undefined;
  }
}

const flavor = parseFlavor(env("MODELHUM_FLAVOR"));
const port = Number(env("PORT") ?? 8787);
const dbPath = env("MODELHUM_DB") ?? "./modelhum-relay.db";
const sql = sqliteSql(dbPath);
const downloadsDir = env("MODELHUM_DOWNLOADS_DIR");
const { server } = serve(
  {
    sql,
    joinCode: env("MODELHUM_JOIN_CODE"),
    publicUrl: env("MODELHUM_PUBLIC_URL"),
    installCommand: env("MODELHUM_INSTALL_COMMAND"),
    installScript: installScript("install.sh"),
    windowsInstallScript: installScript("install.ps1"),
    flavor,
    version: env("MODELHUM_RELAY_VERSION"),
    clerk: env("MODELHUM_CLERK_PUBLISHABLE_KEY") ? clerkFromPublishableKey(env("MODELHUM_CLERK_PUBLISHABLE_KEY")!, env("MODELHUM_CLERK_AUDIENCE")) : undefined,
    mcpClientId: env("MODELHUM_MCP_CLIENT_ID"),
    mcpPluginClientId: env("MODELHUM_MCP_PLUGIN_CLIENT_ID"),
    openaiAppsChallenge: env("MODELHUM_OPENAI_APPS_CHALLENGE"),
    mcpUi: env("MODELHUM_MCP_CLIENT_ID") ? readFileSync(new URL("./modelhum.html", import.meta.url), "utf8") : undefined,
    clerkWebhookSecret: env("MODELHUM_CLERK_WEBHOOK_SECRET"),
  },
  downloadsDir ? folderStore(downloadsDir) : undefined,
);

server.listen(port, () => {
  const signUp = env("MODELHUM_CLERK_PUBLISHABLE_KEY") ? "accounts by sign-in" : `join code ${env("MODELHUM_JOIN_CODE") ? "required" : "not required"}`;
  console.log(`modelhum relay listening on port ${port}, database ${dbPath}, ${signUp}`);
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
