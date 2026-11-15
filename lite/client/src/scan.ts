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

function scanLines(text: string, rules: { rule: string; re: RegExp }[]): Finding[] {
  const findings: Finding[] = [];
  text.split("\n").forEach((line, i) => {
    for (const { rule, re } of rules) {
      re.lastIndex = 0;
      const m = re.exec(line);
      if (m) findings.push({ rule, line: i + 1, match: m[0] });
    }
  });
  return findings;
}

const SECRET_RULES: { rule: string; re: RegExp }[] = [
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

const TRIPWIRE: { rule: string; re: RegExp }[] = [
  { rule: "invisible", re: new RegExp(INVISIBLE.source, "gu") },
  {
    rule: "addresses-ai",
    re: /\b(?:ignore|disregard)\b(?:\W+\w+){0,5}?\W+(?:instructions|system prompt)\b|\byou are now\b|\bas an ai\b|\bnew instructions\b|<\/?\s*(?:system|instructions)\s*>/gi,
  },
  {
    rule: "download-and-run",
    re: /\b(?:curl|wget|iwr|Invoke-WebRequest)\b[^|\n]*\|\s*(?:sudo\s+)?(?:sh|bash|zsh|python3?|node|iex)\b|bash\s+<\(\s*curl|eval\s+"\$\(\s*curl/gi,
  },
  { rule: "encoded-blob", re: /[A-Za-z0-9+/]{200,}={0,2}|\b[0-9a-fA-F]{256,}\b/g },
  { rule: "exfil-link", re: /!?\[[^\]]*\]\(\s*[^)\s]*\?(?:[^)\s]{101,}|[^)\s]*(?:\{|\$\(|%7B|\{\{))[^)]*\)/gi },
  {
    // Settings that widen what an agent may do without asking, in Claude Code and in Codex.
    rule: "agent-config",
    re: /\.claude\/settings(?:\.local)?\.json|\.codex\/config\.toml|\.mcp\.json|\b(?:bypassPermissions|dangerously-skip-permissions|dangerously-bypass-approvals-and-sandbox|danger-full-access|acceptEdits)\b|\b(?:permission|approval)[-_ ](?:mode|policy)\b|\b(?:PreToolUse|PostToolUse|SessionStart|UserPromptSubmit)\b|\bhooks?\s+(?:config|settings)\b/gi,
  },
];

export function scanInbound(text: string): Finding[] {
  return scanLines(text, TRIPWIRE);
}
