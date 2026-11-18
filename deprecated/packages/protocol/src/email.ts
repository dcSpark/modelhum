export type Email = string & { readonly __brand: "Email" };

const LOCAL = /^[A-Za-z0-9._+-]{1,64}$/;
const LABEL = /^[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?$/;

// MVP-CON-1: local@domain, unquoted ASCII local part, normalized to lower case.
export function parseEmail(raw: unknown): Email {
  if (typeof raw !== "string" || raw.length > 254) throw new Error("invalid email");
  const at = raw.indexOf("@");
  if (at <= 0 || at !== raw.lastIndexOf("@")) throw new Error("invalid email");
  const local = raw.slice(0, at);
  const labels = raw.slice(at + 1).split(".");
  if (!LOCAL.test(local) || labels.length < 2 || !labels.every((l) => LABEL.test(l))) throw new Error("invalid email");
  return raw.toLowerCase() as Email;
}

export function isEmail(raw: unknown): raw is Email {
  try {
    parseEmail(raw);
    return true;
  } catch {
    return false;
  }
}
