#!/usr/bin/env node
import { Args, commands } from "./commands.ts";
import { EXIT, Exit } from "./core.ts";
import { runPageProcess } from "./jobs.ts";

const [name, ...rest] = process.argv.slice(2);

async function main(): Promise<number> {
  if (name === "_page") {
    await runPageProcess(rest[0]!);
    return EXIT.ok;
  }
  const cmd = name ? commands[name] : undefined;
  if (!cmd) {
    console.log("usage: modelhum <setup|login|whoami|contacts|invite|draft|send|status|cancel|sent|inbox|read|open|log|watch> ...");
    return EXIT.usage;
  }
  return cmd(new Args(rest), (line) => console.log(line));
}

main().then(
  (code) => process.exit(code),
  (e) => {
    if (e instanceof Exit) {
      console.log(e.message);
      process.exit(e.code);
    }
    console.error(`modelhum: ${(e as Error).stack ?? e}`);
    process.exit(EXIT.refused);
  },
);
