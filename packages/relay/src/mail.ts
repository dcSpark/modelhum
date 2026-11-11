import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import type { Email } from "@handoff/protocol";

export interface Mail {
  to: Email;
  subject: string;
  text: string;
  code?: string;
}

export type Mailer = (mail: Mail) => void;

// Development transport: one JSON file per email, read by the harness's person bot.
export function dirMailer(dir: string): Mailer {
  return (mail) => {
    const box = join(dir, mail.to);
    mkdirSync(box, { recursive: true, mode: 0o770 });
    writeFileSync(join(box, `${Date.now()}.json`), JSON.stringify(mail), { mode: 0o660 });
  };
}
