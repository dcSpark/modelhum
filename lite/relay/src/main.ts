// Entry point of the lite relay. Configuration comes from the environment:
//
//   PORT                     port to listen on (default 8787)
//   HANDOFF_DB               path of the SQLite file (default ./handoff-relay.db)
//   HANDOFF_JOIN_CODE        when set, creating an account needs this code
//   HANDOFF_PUBLIC_URL       the address people reach the relay at, for the landing page
//   HANDOFF_INSTALL_COMMAND  the install command shown on the landing page
//   HANDOFF_RELAY_VERSION    version string reported by /healthz

import { serve, sqliteSql } from "./node.ts";

const env = (name: string) => {
  const value = process.env[name];
  return value === undefined || value === "" ? undefined : value;
};

const port = Number(env("PORT") ?? 8787);
const dbPath = env("HANDOFF_DB") ?? "./handoff-relay.db";
const sql = sqliteSql(dbPath);
const { server } = serve({
  sql,
  joinCode: env("HANDOFF_JOIN_CODE"),
  publicUrl: env("HANDOFF_PUBLIC_URL"),
  installCommand: env("HANDOFF_INSTALL_COMMAND"),
  version: env("HANDOFF_RELAY_VERSION"),
});

server.listen(port, () => {
  console.log(`handoff relay listening on port ${port}, database ${dbPath}, join code ${env("HANDOFF_JOIN_CODE") ? "required" : "not required"}`);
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
