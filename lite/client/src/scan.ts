// Deterministic scanners, ported from packages/cli/src/scan.ts. Outbound rules stop secrets and
// hidden characters before anything leaves the machine. Inbound rules are a tripwire that holds
// a message until the person releases it.

export interface Finding {
  rule: string;
  line: number;
  match: string;
}

// Unicode tag characters, zero-width characters, bidirectional controls, the byte order mark,
// and the soft hyphen.
export const INVISIBLE = /[\u{E0000}-\u{E007F}​-‏‪-‮⁠-⁤⁦-⁩﻿­]/gu;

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

const QUERY_CHARS = 101;
const PLACEHOLDER = /\{|\$\(|%7B/gi;

/**
 * A Markdown link or image whose address has a query that is long or holds a placeholder, such
 * as [x](https://example.com/?q={secret}). An agent that renders or fetches it sends the query.
 */
function findExfilLink(line: string): string | null {
  // Each of these is the next place of one character, and only ever moves right.
  let open = line.indexOf("[");
  let query = line.indexOf("?");
  let closing = line.indexOf(")");
  let placeholder = -1;
  let placeholderFrom = -1;
  let addressEnd = -1;
  let previous = -1;
  for (let close = line.indexOf("]"); close !== -1 && open !== -1 && query !== -1 && closing !== -1; previous = close, close = line.indexOf("]", close + 1)) {
    if (open <= previous) open = line.indexOf("[", previous + 1);
    if (open === -1) break;
    if (open > close || line[close + 1] !== "(") continue;

    let address = close + 2;
    while (address < line.length && /\s/.test(line[address]!)) address++;
    // The address runs to the next space or closing bracket. Two links can share that end.
    if (address >= addressEnd) {
      addressEnd = address;
      while (addressEnd < line.length && line[addressEnd] !== ")" && !/\s/.test(line[addressEnd]!)) addressEnd++;
    }
    if (query < address) query = line.indexOf("?", address);
    if (query === -1) break;
    if (query >= addressEnd) continue;
    if (closing < addressEnd) closing = line.indexOf(")", addressEnd);
    if (closing === -1) break;

    if (placeholderFrom === -1 || (placeholder !== -1 && placeholder <= query)) {
      PLACEHOLDER.lastIndex = query + 1;
      placeholder = PLACEHOLDER.exec(line)?.index ?? -1;
      placeholderFrom = query + 1;
    }
    const long = addressEnd - (query + 1) >= QUERY_CHARS;
    if (!long && (placeholder === -1 || placeholder >= addressEnd)) continue;
    const start = open > 0 && line[open - 1] === "!" ? open - 1 : open;
    return line.slice(start, closing + 1);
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
