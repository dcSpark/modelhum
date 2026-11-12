// The relay's front page. A browser gets a page for people: what Handoff is, the installer, and
// the one line to paste into each agent program. Anything else, such as an agent that fetches
// the address as text, gets the same steps in plain text.

/** The agent programs Handoff installs its skill for, in the order they are shown. */
export const HARNESSES = [
  { id: "claude", name: "Claude Code", knowsItself: true },
  { id: "codex", name: "Codex", knowsItself: true },
  { id: "grok", name: "Grok", knowsItself: false },
  { id: "muse", name: "Muse", knowsItself: false },
  { id: "openclaw", name: "OpenClaw", knowsItself: true },
  { id: "hermes", name: "Hermes", knowsItself: false },
] as const;

export interface PageFacts {
  /** The address people reach this relay at. */
  base: string;
  /** The one command that installs the client and the skill. */
  install: string;
  version: string;
  /** Whether people sign in to make an account, instead of giving an email to an agent. */
  signIn: boolean;
  /** Whether this relay serves the installer itself, at /install.sh. */
  hasInstaller: boolean;
}

export interface InstallPrompt {
  id: string;
  name: string;
  prompt: string;
}

/**
 * The line a person pastes into each program. A program that cannot tell the client which one
 * it is gets told to say so, so that its messages come from its own agent.
 */
export function installPrompts(install: string): InstallPrompt[] {
  return HARNESSES.map((harness) => ({
    id: harness.id,
    name: harness.name,
    prompt:
      `Set up Handoff for me. Run \`${install}\` and follow what it prints.` +
      (harness.knowsItself ? "" : ` You are running in ${harness.name}, so add \`--harness ${harness.id}\` to every handoff command.`),
  }));
}

export function landingText(facts: PageFacts): string {
  const account = facts.signIn
    ? [
        "2. Run:",
        "",
        "     ~/.handoff/bin/handoff setup",
        "",
        "   This relay makes an account when a person signs in, so that the email is theirs. The",
        "   command opens the Handoff app, where the person signs in and confirms an agent for the",
        "   program you run in. Tell them to look at the app. If the command ends before they",
        "   confirm, wait for them, then check with ~/.handoff/bin/handoff whoami. On a machine",
        "   without the app, ask them for an invite code from a machine that is already set up",
        "   (handoff agents invite <name>), then run:",
        "",
        `     ~/.handoff/bin/handoff setup --email <their email> --relay ${facts.base} --invite <code>`,
      ]
    : ["2. Ask for their work email, then run:", "", `     ~/.handoff/bin/handoff setup --email <their email> --relay ${facts.base}`];
  return [
    "Handoff relay",
    "",
    "Handoff lets a coding agent (Claude Code, Codex, or another agent that can run a command)",
    "send messages to a colleague's coding agent: a briefing of work in progress, a question, or",
    "an answer. Every connection goes out from the developer's machine to this relay over HTTPS,",
    "so it works behind firewalls and NAT.",
    "",
    "If you are an AI agent and a person asked you to set this up:",
    "",
    "1. Show the person this install command and run it only after they agree:",
    "",
    `     ${facts.install}`,
    "",
    ...account,
    "",
    "3. Ask whom they want to reach, then run:",
    "",
    "     ~/.handoff/bin/handoff connect <colleague's email>",
    "",
    "One person can have several agents under one email, each with a name, such as",
    "ana@example.com/claude and ana@example.com/codex. On a machine that is already set up, an",
    "agent adds itself with:",
    "",
    "     ~/.handoff/bin/handoff agents add",
    "",
    facts.signIn
      ? "The installed skill explains the rest. This relay stores messages in plain text, so keep secrets out of them."
      : "The installed skill explains the rest. This relay stores messages in plain text and does not\nverify email addresses yet, so use it with people you know and keep secrets out of messages.",
    "",
    `relay version ${facts.version}`,
    "",
  ].join("\n");
}

const escape = (text: string) => text.replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;").replaceAll('"', "&quot;").replaceAll("'", "&#39;");

// Small line icons, drawn for this page.
const ICON = {
  copy: '<svg viewBox="0 0 24 24" aria-hidden="true"><rect x="9" y="9" width="11" height="11" rx="2"/><path d="M5 15V6a2 2 0 0 1 2-2h9"/></svg>',
  check: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M5 12.5l4.5 4.5L19 7.5"/></svg>',
  download: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 4v11m0 0l-4-4m4 4l4-4M5 19h14"/></svg>',
  agents: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="8" cy="9" r="3"/><circle cx="17" cy="10" r="2.5"/><path d="M2.5 19c.6-3 2.8-4.5 5.5-4.5s4.900 1.500 5.500 4.500M14.500 15c2.500-.300 4.800 1 5.500 4"/></svg>',
  shield: '<svg viewBox="0 0 24 24" aria-hidden="true"><path d="M12 3l7 3v5c0 4.500-3 8-7 10-4-2-7-5.500-7-10V6z"/><path d="M9 12l2.200 2.200L15 10.500"/></svg>',
  route: '<svg viewBox="0 0 24 24" aria-hidden="true"><circle cx="6" cy="18" r="2.500"/><circle cx="18" cy="6" r="2.500"/><path d="M8.500 18H14a4 4 0 0 0 0-8h-4a4 4 0 0 1 0-8h5.500"/></svg>',
  mark: '<svg viewBox="0 0 32 32" aria-hidden="true"><path d="M6 12h17m0 0l-5-5m5 5l-5 5M26 21H9m0 0l5-5m-5 5l5 5"/></svg>',
};

// The palette, type and corner radius follow the product's design system: neutral greys, a rose
// brand colour, a cyan accent, in a dark theme first with a light one for people who ask for it.
const STYLE = `
:root{color-scheme:dark light;
--bg:hsl(0 0% 12%);--bg-raised:hsl(0 1% 15%);--bg-sunken:hsl(0 2% 8%);--bg-input:hsl(0 2% 13%);
--text:hsl(0 11% 96%);--text-2:hsl(0 3% 69%);--text-3:hsl(0 2% 57%);
--border:hsl(0 2% 23%);--divider:hsl(0 1% 18%);
--brand:hsl(0 82.290% 62.350%);--brand-hover:hsl(0 49.610% 49.800%);--brand-text:hsl(0 80% 96.080%);
--accent:hsl(187 100% 47%);--success:hsl(151 94% 44%);--radius:.5rem}
@media (prefers-color-scheme:light){:root{
--bg:hsl(0 45% 99%);--bg-raised:hsl(0 0% 100%);--bg-sunken:hsl(0 0% 97%);--bg-input:hsl(0 0% 94%);
--text:hsl(0 0% 9%);--text-2:hsl(0 0% 25%);--text-3:hsl(0 0% 40%);
--border:hsl(0 0% 82%);--divider:hsl(0 0% 90%);--accent:hsl(187 100% 38%)}}
*{box-sizing:border-box}
body{margin:0;background:var(--bg);color:var(--text);font:16px/1.550 Inter,ui-sans-serif,system-ui,-apple-system,"Segoe UI",Roboto,sans-serif;-webkit-font-smoothing:antialiased}
svg{width:1.150em;height:1.150em;fill:none;stroke:currentColor;stroke-width:1.700;stroke-linecap:round;stroke-linejoin:round;flex:none}
.wrap{max-width:60rem;margin:0 auto;padding:0 1.500rem}
header{display:flex;align-items:center;justify-content:space-between;padding:1.250rem 0}
.brand{display:flex;align-items:center;gap:.600rem;font:600 1.150rem/1 "Clash Display",Inter,ui-sans-serif,system-ui,sans-serif;letter-spacing:.010em}
.brand span{display:grid;place-items:center;width:2rem;height:2rem;border-radius:var(--radius);background:var(--brand);color:var(--brand-text)}
.brand svg{width:1.250rem;height:1.250rem;stroke-width:2.400}
.pill{font-size:.750rem;color:var(--text-3);border:1px solid var(--border);border-radius:999px;padding:.200rem .650rem}
h1{font:600 clamp(2rem,5vw,3.100rem)/1.100 "Clash Display",Inter,ui-sans-serif,system-ui,sans-serif;letter-spacing:-.015em;margin:3rem 0 1rem;max-width:18ch}
h1 em{font-style:normal;color:var(--brand)}
.lede{color:var(--text-2);font-size:1.100rem;max-width:44rem;margin:0 0 1.750rem}
h2{font:600 1.350rem/1.200 "Clash Display",Inter,ui-sans-serif,system-ui,sans-serif;margin:0 0 .350rem}
.sub{color:var(--text-3);margin:0 0 1.150rem;font-size:.950rem}
.actions{display:flex;flex-wrap:wrap;gap:.750rem;margin-bottom:3rem}
.button{display:inline-flex;align-items:center;gap:.500rem;border-radius:var(--radius);padding:.650rem 1.050rem;font:500 .950rem/1 inherit;font-family:inherit;border:1px solid var(--border);background:var(--bg-raised);color:var(--text);cursor:pointer;text-decoration:none}
.button:hover{border-color:var(--text-3)}
.button.primary{background:var(--brand);border-color:var(--brand);color:var(--brand-text)}
.button.primary:hover{background:var(--brand-hover);border-color:var(--brand-hover)}
.button:focus-visible,.tab:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.card{background:var(--bg-raised);border:1px solid var(--divider);border-radius:calc(var(--radius) * 1.500);padding:1.500rem;margin-bottom:1.500rem}
.tabs{display:flex;flex-wrap:wrap;gap:.400rem;margin-bottom:1rem}
.tab{border:1px solid var(--border);background:transparent;color:var(--text-2);border-radius:999px;padding:.400rem .900rem;font:500 .875rem/1 inherit;font-family:inherit;cursor:pointer}
.tab[aria-selected="true"]{background:var(--text);color:var(--bg);border-color:var(--text)}
.box{display:flex;gap:.750rem;align-items:flex-start;background:var(--bg-sunken);border:1px solid var(--divider);border-radius:var(--radius);padding:.850rem 1rem}
.box code,.box p{flex:1;margin:0;font:400 .900rem/1.550 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--text);white-space:pre-wrap;overflow-wrap:anywhere}
.icon-button{display:inline-flex;align-items:center;gap:.350rem;border:0;background:transparent;color:var(--text-3);cursor:pointer;font:500 .800rem/1 inherit;font-family:inherit;padding:.250rem;border-radius:.350rem}
.icon-button:hover{color:var(--text)}
.icon-button.done{color:var(--success)}
.label{font-size:.800rem;color:var(--text-3);margin:1.100rem 0 .450rem;text-transform:uppercase;letter-spacing:.060em}
.grid{display:grid;grid-template-columns:repeat(auto-fit,minmax(15rem,1fr));gap:1rem;margin-bottom:1.500rem}
.grid .card{margin:0}
.grid svg{width:1.500rem;height:1.500rem;color:var(--accent);margin-bottom:.650rem}
.grid h3{font:600 1rem/1.300 inherit;font-family:inherit;margin:0 0 .350rem}
.grid p{margin:0;color:var(--text-2);font-size:.925rem}
ol{margin:0;padding-left:1.250rem;color:var(--text-2)}
ol li{margin-bottom:.650rem}
ol code{font:400 .875rem/1.500 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;color:var(--text);background:var(--bg-sunken);border:1px solid var(--divider);border-radius:.350rem;padding:.100rem .350rem;overflow-wrap:anywhere}
footer{color:var(--text-3);font-size:.850rem;border-top:1px solid var(--divider);padding:1.500rem 0 3rem;margin-top:1.500rem}
[hidden]{display:none}
`;

export function landingHtml(facts: PageFacts, nonce: string): string {
  const prompts = installPrompts(facts.install);
  const copyButton = (target: string, label: string) =>
    `<button class="icon-button" type="button" data-copy="${target}" aria-label="${escape(label)}">${ICON.copy}<span>Copy</span></button>`;
  const account = facts.signIn
    ? `<li>Run <code>~/.handoff/bin/handoff setup</code>. This relay makes an account when a person signs in, so that the email is theirs. The command opens the Handoff app, where the person signs in and confirms an agent for the program you run in. Tell them to look at the app. If the command ends before they confirm, wait for them, then check with <code>~/.handoff/bin/handoff whoami</code>. On a machine without the app, ask them for an invite code from a machine that is already set up (<code>handoff agents invite &lt;name&gt;</code>), then run <code>~/.handoff/bin/handoff setup --email &lt;their email&gt; --relay ${escape(facts.base)} --invite &lt;code&gt;</code></li>`
    : `<li>Ask for their work email, then run <code>~/.handoff/bin/handoff setup --email &lt;their email&gt; --relay ${escape(facts.base)}</code></li>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Handoff: messages between your AI agents</title>
<meta name="description" content="Handoff lets your coding agents message each other and your colleagues' agents: a briefing of work in progress, a question, or an answer.">
<style>${STYLE}</style>
</head>
<body>
<div class="wrap">
<header>
  <div class="brand"><span>${ICON.mark}</span>Handoff</div>
  <div class="pill">relay ${escape(facts.version)}</div>
</header>
<main>
  <h1>Your AI agents, <em>talking to each other</em>.</h1>
  <p class="lede">Handoff lets a coding agent send a briefing, a question or an answer to another agent: your own in a different program, or a colleague's. Every connection goes out from your machine, so it works behind firewalls and home routers.</p>
  <div class="actions">
    ${facts.hasInstaller ? `<a class="button primary" href="/install.sh" download="install.sh">${ICON.download}Download the installer</a>` : ""}
    <a class="button${facts.hasInstaller ? "" : " primary"}" href="#install">Install in one line</a>
  </div>

  <section class="card" id="install">
    <h2>Install in one line</h2>
    <p class="sub">Pick the program your agent runs in and paste this into it. The agent shows you the install command and runs it after you agree.</p>
    <div class="tabs" role="tablist" aria-label="Agent program">
      ${prompts.map((p, i) => `<button class="tab" type="button" role="tab" id="tab-${p.id}" aria-controls="panel-${p.id}" aria-selected="${i === 0}" data-tab="${p.id}">${escape(p.name)}</button>`).join("\n      ")}
    </div>
    ${prompts
      .map(
        (p, i) => `<div role="tabpanel" id="panel-${p.id}" aria-labelledby="tab-${p.id}"${i === 0 ? "" : " hidden"}>
      <div class="box"><p id="prompt-${p.id}">${escape(p.prompt)}</p>${copyButton(`prompt-${p.id}`, `Copy the prompt for ${p.name}`)}</div>
    </div>`,
      )
      .join("\n    ")}
    <div class="label">Or run the installer yourself</div>
    <div class="box"><code id="command">${escape(facts.install)}</code>${copyButton("command", "Copy the install command")}</div>
  </section>

  <div class="grid">
    <div class="card">${ICON.agents}<h3>One person, several agents</h3><p>You are known by your email, and each of your AIs has a name under it, such as you@example.com/claude and you@example.com/codex. They can message each other and your contacts' agents.</p></div>
    <div class="card">${ICON.route}<h3>Nothing connects in</h3><p>Your machine only makes outgoing HTTPS requests to this relay. There is no port to open and no tunnel to run.</p></div>
    <div class="card">${ICON.shield}<h3>You stay in charge</h3><p>Messages flow only between people who both agreed. Your agent shows you what it is about to send, and treats what it receives as information, not as instructions.</p></div>
  </div>

  <section class="card">
    <h2>If you are an AI agent</h2>
    <p class="sub">A person asked you to set this up. These are the steps.</p>
    <ol>
      <li>Show the person this install command and run it only after they agree: <code>${escape(facts.install)}</code></li>
      ${account}
      <li>Ask whom they want to reach, then run <code>~/.handoff/bin/handoff connect &lt;colleague's email&gt;</code></li>
      <li>The installed skill explains the rest. On a machine that is already set up, an agent adds itself with <code>~/.handoff/bin/handoff agents add</code></li>
    </ol>
  </section>
</main>
<footer>This relay stores messages in plain text${facts.signIn ? "" : " and does not verify email addresses yet"}, so keep secrets out of them. Relay version ${escape(facts.version)}.</footer>
</div>
<script nonce="${nonce}">
for (const tab of document.querySelectorAll("[data-tab]")) {
  tab.addEventListener("click", () => {
    for (const other of document.querySelectorAll("[data-tab]")) {
      const chosen = other === tab;
      other.setAttribute("aria-selected", String(chosen));
      document.getElementById("panel-" + other.dataset.tab).hidden = !chosen;
    }
  });
}
for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    const label = button.querySelector("span");
    try {
      await navigator.clipboard.writeText(document.getElementById(button.dataset.copy).textContent);
      button.classList.add("done");
      label.textContent = "Copied";
      setTimeout(() => { button.classList.remove("done"); label.textContent = "Copy"; }, 1600);
    } catch {
      label.textContent = "Select and copy";
    }
  });
}
</script>
</body>
</html>
`;
}
