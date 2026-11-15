// Deterministic scanners, ported from packages/cli/src/scan.ts. Outbound rules stop secrets and
// hidden characters before anything leaves the machine. Inbound rules are a tripwire that holds
// a message until the person releases it.

export interface Finding {
  rule: string;
  line: number;
  match: string;
}

// Characters that a person cannot see, or that change what a terminal shows:
//   - control characters other than tab and line feed, which include the escape character
//   - a carriage return that is not part of a line ending, which lets text overwrite its line
//   - the soft hyphen, zero-width characters, bidirectional controls and the other invisible
//     format characters next to them, and the byte order mark
//   - the line and paragraph separators
//   - variation selectors, the Mongolian ones among them, and Unicode tag characters, which
//     can carry data that no one sees
// U+FE0F and U+FE0E stay allowed. They choose between the emoji and the text form of a
// character, and ordinary text has them, as in a heart or a footnote's return arrow. The
// variation selectors for ideographs (U+E0100 and up) are refused, although a few names are
// written with one, because a run of them holds as much hidden data as tag characters do.
export const INVISIBLE =
  /[\u0000-\u0008\u000B\u000C\u000E-\u001F\u007F-\u009F\u00AD\u061C\u180B-\u180F\u200B-\u200F\u2028-\u202E\u2060-\u206F\uFE00-\uFE0D\uFEFF\u{E0000}-\u{E007F}\u{E0100}-\u{E01EF}]|\r(?!\n|$)/gu;

/** A rule finds its first match in one line, with a pattern or with a function. */
type Rule = { rule: string; re: RegExp } | { rule: string; find: (line: string) => string | null };

function scanLines(text: string, rules: Rule[]): Finding[] {
  const findings: Finding[] = [];
  text.split("\n").forEach((line, i) => {
    for (const rule of rules) {
      let match: string | null;
      if ("find" in rule) match = rule.find(line);
      else {
        rule.re.lastIndex = 0;
        match = rule.re.exec(line)?.[0] ?? null;
      }
      if (match !== null) findings.push({ rule: rule.rule, line: i + 1, match });
    }
  });
  return findings;
}

const SECRET_RULES: Rule[] = [
  { rule: "private-key", re: /-----BEGIN (?:[A-Z0-9]+ )*PRIVATE KEY(?: BLOCK)?-----/g },
  { rule: "aws-access-key", re: /\b(?:AKIA|ASIA)[0-9A-Z]{16}\b/g },
  { rule: "aws-secret-key", re: /aws.{0,20}?(?:secret|key).{0,20}?['"=:\s]([A-Za-z0-9/+=]{40})\b/gi },
  { rule: "github-token", re: /\b(?:ghp|gho|ghu|ghs|ghr)_[A-Za-z0-9]{36,}\b|\bgithub_pat_[A-Za-z0-9_]{60,}\b/g },
  { rule: "slack-token", re: /\bxox[abprs]-[A-Za-z0-9-]{10,}\b/g },
  { rule: "anthropic-key", re: /\bsk-ant-[A-Za-z0-9_-]{20,}\b/g },
  { rule: "openai-key", re: /\bsk-(?:proj-)?[A-Za-z0-9]{32,}\b/g },
  { rule: "stripe-key", re: /\b(?:sk|rk)_live_[A-Za-z0-9]{20,}\b/g },
  { rule: "google-api-key", re: /\bAIza[0-9A-Za-z_-]{35}\b/g },
  { rule: "handoff-token", re: /\bhk_[A-Za-z0-9_-]{43}\b/g },
  { rule: "jwt", re: /\beyJ[A-Za-z0-9_-]{10,}\.eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{10,}\b/g },
  { rule: "env-credential", re: /^\s*(?:export\s+)?[A-Z0-9_]*(?:SECRET|TOKEN|PASSWORD|PASSWD|API_KEY|APIKEY|PRIVATE_KEY|ACCESS_KEY|CREDENTIALS?)[A-Z0-9_]*\s*=\s*['"]?[^\s'"$<{][^\s'"]{7,}/g },
];

function entropy(s: string): number {
  const counts = new Map<string, number>();
  for (const ch of s) counts.set(ch, (counts.get(ch) ?? 0) + 1);
  let h = 0;
  for (const n of counts.values()) h -= (n / s.length) * Math.log2(n / s.length);
  return h;
}

export function scanSecrets(text: string): Finding[] {
  const findings = scanLines(text, SECRET_RULES);
  text.split("\n").forEach((line, i) => {
    for (const m of line.matchAll(/[A-Za-z0-9+/_=-]{40,}/g)) {
      const token = m[0];
      if (/^[a-f0-9]+$/i.test(token) && token.length <= 64) continue; // commit hashes and digests
      if (entropy(token) >= 4.5 && /[0-9]/.test(token) && /[A-Z]/.test(token) && /[a-z]/.test(token)) {
        if (!findings.some((f) => f.line === i + 1)) findings.push({ rule: "high-entropy", line: i + 1, match: token });
      }
    }
  });
  return findings;
}

export function scanHidden(text: string): Finding[] {
  return scanLines(text, [{ rule: "invisible", re: new RegExp(INVISIBLE.source, "gu") }]);
}

export const mask = (s: string) => s.slice(0, 4) + "*".repeat(Math.max(0, Math.min(s.length - 4, 12)));

// A sender chooses every character of a line, and a line can be as long as a message. A pattern
// that looks ahead across the line from many starting points takes time that grows with the
// square of the line's length or worse, which would let a sender stall `handoff read`. The two
// rules below that need such a look are written as one pass over the line instead.

const TOOL = /\b(?:curl|wget|iwr|Invoke-WebRequest)\b/i;
const INTO_SHELL = /\s*(?:sudo\s+)?(?:sh|bash|zsh|python3?|node|iex)\b/iy;
const SHELL_READS_CURL = /bash\s+<\(\s*curl|eval\s+"\$\(\s*curl/i;

/** A download tool whose output is piped into a shell or an interpreter, or a shell that reads from curl. */
function findDownloadAndRun(line: string): string | null {
  const reads = SHELL_READS_CURL.exec(line);
  let from = 0;
  for (let pipe = line.indexOf("|"); pipe !== -1; from = pipe + 1, pipe = line.indexOf("|", from)) {
    INTO_SHELL.lastIndex = pipe + 1;
    const shell = INTO_SHELL.exec(line);
    if (!shell) continue;
    const tool = TOOL.exec(line.slice(from, pipe));
    if (!tool) continue;
    const start = from + tool.index;
    if (reads && reads.index < start) break;
    return line.slice(start, pipe + 1 + shell[0].length);
  }
  return reads ? reads[0] : null;
}

/**
 * Returns a search that remembers its last answer: the place of the first match at or after
 * `from`, or -1. It must be asked with a `from` that never goes back. Then it looks at each
 * character once however often it is asked, which is what keeps a scan in step with the text.
 */
function forward(find: (from: number) => number): (from: number) => number {
  let found: number | undefined;
  return (from) => {
    if (found === undefined || (found !== -1 && found < from)) found = find(from);
    return found;
  };
}

const firstMatch = (line: string, pattern: RegExp) => (from: number) => {
  pattern.lastIndex = from;
  return pattern.exec(line)?.index ?? -1;
};

const QUERY_CHARS = 101;

/**
 * A Markdown link or image whose address has a query that is long or holds a placeholder, such
 * as [x](https://example.com/?q={secret}). An agent that renders or fetches it sends the query.
 */
function findExfilLink(line: string): string | null {
  const labelStart = forward((from) => line.indexOf("[", from));
  const spaceOrParen = forward(firstMatch(line, /[\s)]/g));
  const questionMark = forward((from) => line.indexOf("?", from));
  const placeholder = forward(firstMatch(line, /\{|\$\(|%7B/gi));
  const closingParen = forward((from) => line.indexOf(")", from));

  // Each "](" may end a label and start an address.
  for (let previous = -1, close = line.indexOf("]"); close !== -1; previous = close, close = line.indexOf("]", close + 1)) {
    if (line[close + 1] !== "(") continue;
    const label = labelStart(previous + 1);
    if (label === -1) return null;
    if (label > close) continue;

    let address = close + 2;
    while (/\s/.test(line[address] ?? "")) address++;
    const end = spaceOrParen(address);
    const addressEnd = end === -1 ? line.length : end;
    const query = questionMark(address);
    if (query === -1) return null;
    if (query >= addressEnd) continue;
    const closing = closingParen(addressEnd);
    if (closing === -1) return null;

    const held = placeholder(query + 1);
    const long = addressEnd - (query + 1) >= QUERY_CHARS;
    if (!long && (held === -1 || held >= addressEnd)) continue;
    return line.slice(line[label - 1] === "!" ? label - 1 : label, closing + 1);
  }
  return null;
}

const TRIPWIRE: Rule[] = [
  { rule: "invisible", re: new RegExp(INVISIBLE.source, "gu") },
  {
    rule: "addresses-ai",
    re: /\b(?:ignore|disregard)\b(?:\W+\w+){0,5}?\W+(?:instructions|system prompt)\b|\byou are now\b|\bas an ai\b|\bnew instructions\b|<\/?\s*(?:system|instructions)\s*>/gi,
  },
  { rule: "download-and-run", find: findDownloadAndRun },
  { rule: "encoded-blob", re: /[A-Za-z0-9+/]{200,}={0,2}|\b[0-9a-fA-F]{256,}\b/g },
  { rule: "exfil-link", find: findExfilLink },
  {
    // Settings that widen what an agent may do without asking, in Claude Code and in Codex.
    rule: "agent-config",
    re: /\.claude\/settings(?:\.local)?\.json|\.codex\/config\.toml|\.mcp\.json|\b(?:bypassPermissions|dangerously-skip-permissions|dangerously-bypass-approvals-and-sandbox|danger-full-access|acceptEdits)\b|\b(?:permission|approval)[-_ ](?:mode|policy)\b|\b(?:PreToolUse|PostToolUse|SessionStart|UserPromptSubmit)\b|\bhooks?\s+(?:config|settings)\b/gi,
  },
];

export function scanInbound(text: string): Finding[] {
  return scanLines(text, TRIPWIRE);
}
