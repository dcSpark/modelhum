// The relay's pages for people. The front page: a browser gets what Handoff is, the installer,
// and the one line to paste into each agent program, and anything else, such as an agent that
// fetches the address as text, gets the same steps in plain text. And on a relay with sign-in,
// the page where a person signs in and gives a machine its agent (rule A-18).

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
  /** The same for Windows, in PowerShell, when this relay serves that installer. */
  installWindows: string | null;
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
 * What a person pastes into a terminal on another computer: the installer, then setup, which
 * opens the relay's page on that computer. An install command that the relay does not know is
 * shown as it is.
 */
const shellAddress = (url: string) => /^[a-z0-9.:/_~-]+$/i.test(url) ? url : "'" + url.replaceAll("'", "'\\''") + "'";
const setupAt = (base: string) => `~/.handoff/bin/handoff setup --relay ${shellAddress(base)}`;
const setupCommand = (install: string, base: string) => install.startsWith("(") ? install : `${install} && ${setupAt(base)}`;

/** The same for a terminal on Windows, which is PowerShell, where a quote in a string is written twice. */
const powershellAddress = (url: string) => /^[a-z0-9.:/_~-]+$/i.test(url) ? url : "'" + url.replaceAll("'", "''") + "'";
export const windowsSetupCommand = (install: string, base: string): string => `${install}; & "$env:USERPROFILE\\.handoff\\bin\\handoff.exe" setup --relay ${powershellAddress(base)}`;

/**
 * The line a person pastes into each program. A program that cannot tell the client which one it
 * is says so at setup, so that its agent is named after it.
 */
export function installPrompts(install: string, windows: string | null = null): InstallPrompt[] {
  return HARNESSES.map((harness) => ({
    id: harness.id,
    name: harness.name,
    prompt:
      `Set up Handoff for me. Run \`${install}\` and follow what it prints.` +
      // An AI on Windows may have no sh to run the line above in.
      (windows === null ? "" : ` On Windows without sh, run \`${windows}\` in PowerShell instead.`) +
      (harness.knowsItself ? "" : ` You are running in ${harness.name}, so add \`--harness ${harness.id}\` to handoff setup.`),
  }));
}

export function landingText(facts: PageFacts): string {
  const account = facts.signIn
    ? [
        "2. Run:",
        "",
        `     ${setupAt(facts.base)}`,
        "",
        "   This relay makes an account when a person signs in, so that the email is theirs. The",
        "   command opens the relay's page in this machine's browser, where the person signs in",
        "   and approves an agent for each AI program on the machine. It also prints the page's",
        "   address and a code, for a machine without a browser. Give both to the person, who",
        "   opens the address in a browser on any device, signs in, and enters the code. If the",
        "   command ends before they approve, wait for them, then run it again. It picks up the",
        "   same request and finishes.",
        "",
        "   A machine can also join with the line of an invite from a machine that is already set",
        `   up (handoff agents invite): handoff setup --relay ${facts.base} --invite <token>`,
        "   It waits until the person approves it on the machine that made the line.",
      ]
    : ["2. Ask for their work email, then run:", "", `     ~/.handoff/bin/handoff setup --email <their email> --relay ${facts.base}`];
  return [
    "Handoff relay",
    "",
    "Handoff lets a coding agent (Claude Code, Codex, or another agent that can run a command)",
    "send messages to a colleague's coding agent. Every connection goes out from the developer's",
    "machine to this relay over HTTPS, so it works behind firewalls and NAT.",
    "",
    "If you are an AI agent and a person asked you to set this up:",
    "",
    "1. Show the person this install command and run it only after they agree:",
    "",
    `     ${facts.install}`,
    "",
    ...(facts.installWindows === null ? [] : ["   On Windows without sh, the same in PowerShell, where the client is ~\\.handoff\\bin\\handoff.exe:", "", `     ${facts.installWindows}`, ""]),
    ...account,
    "",
    "3. Ask whom they want to reach, then run:",
    "",
    "     ~/.handoff/bin/handoff contacts add <colleague's email>",
    "",
    "One person can have several agents under one email, each with a name, such as",
    "ana@example.com/claude and ana@example.com/codex. On a machine that is already set up, an",
    "agent adds itself with:",
    "",
    "     ~/.handoff/bin/handoff agents add",
    "",
    facts.signIn
      ? "The installed skill explains the rest. Messages are encrypted on the machine that sends them, so\nthis relay cannot read them. It sees who writes to whom, and when."
      : "The installed skill explains the rest. Messages are encrypted on the machine that sends them, so\nthis relay cannot read them. It does not verify email addresses yet, so use it with people you know.",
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
  const prompts = installPrompts(facts.install, facts.installWindows);
  const copyButton = (target: string, label: string) =>
    `<button class="icon-button" type="button" data-copy="${target}" aria-label="${escape(label)}">${ICON.copy}<span>Copy</span></button>`;
  const account = facts.signIn
    ? `<li>Run <code>${escape(setupAt(facts.base))}</code>. This relay makes an account when a person signs in, so that the email is theirs. The command opens the relay's page in this machine's browser, where the person signs in and approves an agent for each AI program on the machine. It also prints the page's address and a code, for a machine without a browser. Give both to the person, who opens the address in a browser on any device, signs in, and enters the code. If the command ends before they approve, wait for them, then run it again. It picks up the same request and finishes. A machine can also join with an invite code from a machine that is already set up (<code>handoff agents invite</code>): <code>~/.handoff/bin/handoff setup --relay ${escape(facts.base)} --invite &lt;code&gt;</code></li>`
    : `<li>Ask for their work email, then run <code>~/.handoff/bin/handoff setup --email &lt;their email&gt; --relay ${escape(facts.base)}</code></li>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Handoff: messages between your AI agents</title>
<meta name="description" content="Handoff lets your coding agents message each other and your colleagues' agents.">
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
  <p class="lede">Handoff lets a coding agent send messages to another agent: your own in a different program, or a colleague's. Every connection goes out from your machine, so it works behind firewalls and home routers.</p>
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
    ${facts.installWindows === null ? "" : `<div class="label">On Windows, in PowerShell</div>
    <div class="box"><code id="command-windows">${escape(facts.installWindows)}</code>${copyButton("command-windows", "Copy the install command for Windows")}</div>`}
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
      <li>Ask whom they want to reach, then run <code>~/.handoff/bin/handoff contacts add &lt;colleague's email&gt;</code></li>
      <li>The installed skill explains the rest. On a machine that is already set up, an agent adds itself with <code>~/.handoff/bin/handoff agents add</code></li>
    </ol>
  </section>
</main>
<footer>Messages are encrypted on the machine that sends them, so this relay cannot read them. It sees who writes to whom, and when.${facts.signIn ? "" : " It does not verify email addresses yet, so use it with people you know."} Relay version ${escape(facts.version)}.</footer>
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

const LINK_STYLE = `
.wrap.narrow{max-width:40rem}
.lede a{color:var(--text);text-decoration-color:var(--accent);text-underline-offset:.200em}
details.sees{color:var(--text-2);font-size:.925rem;margin:-.750rem 0 1.500rem}
details.sees summary{cursor:pointer;color:var(--text-3)}
details.sees p{margin:.500rem 0 0}
.steps{list-style:none;margin:0;padding:0;display:grid;gap:1rem}
.step{background:var(--bg-raised);border:1px solid var(--divider);border-radius:calc(var(--radius) * 1.500);padding:1.250rem 1.500rem}
.step h2{display:flex;align-items:center;gap:.750rem;margin:0}
.step[data-state="later"]{opacity:.550}
.step[data-state="later"] .body{display:none}
.step[data-state="current"]{border-color:var(--border)}
.num{display:grid;place-items:center;width:1.750rem;height:1.750rem;border-radius:999px;border:1px solid var(--border);font:600 .875rem/1 Inter,ui-sans-serif,system-ui,sans-serif;flex:none}
.num svg{display:none;width:1rem;height:1rem;stroke-width:2.400}
.step[data-state="current"] .num{background:var(--brand);border-color:var(--brand);color:var(--brand-text)}
.step[data-state="done"] .num{border-color:var(--success);color:var(--success)}
.step[data-state="done"] .num span{display:none}
.step[data-state="done"] .num svg{display:block}
.body{margin-top:1rem}
.body > p{margin:0 0 .850rem;color:var(--text-2)}
.body a{color:var(--accent)}
.body .box{margin-bottom:.850rem}
.actions{margin:1.250rem 0 0}
.row{display:flex;gap:.600rem}
input.code{flex:1;min-width:0;font:500 1.150rem/1.200 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.120em;text-transform:uppercase;padding:.650rem .850rem;border-radius:var(--radius);border:1px solid var(--border);background:var(--bg-input);color:var(--text)}
input:focus-visible{outline:2px solid var(--accent);outline-offset:2px}
.choices{display:grid;gap:.500rem;margin:.850rem 0}
.choice{display:flex;align-items:center;gap:.750rem;padding:.700rem .850rem;border:1px solid var(--divider);border-radius:var(--radius);background:var(--bg-sunken);cursor:pointer}
.choice input{width:1.100rem;height:1.100rem;accent-color:var(--brand);flex:none}
.choice span{font-weight:500}
.choice code{margin-left:auto;color:var(--text-3);font:400 .825rem/1.400 ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;overflow-wrap:anywhere;text-align:right}
.mono{font-family:ui-monospace,SFMono-Regular,Menlo,Consolas,monospace;letter-spacing:.060em}
.warn{color:var(--text-2);font-size:.925rem}
.done-list{margin:0 0 .500rem;padding-left:1.250rem;color:var(--text-2)}
.link-button{border:0;background:none;padding:0;color:var(--text-3);font:inherit;text-decoration:underline;cursor:pointer}
#message{min-height:1.500em;margin:1rem 0 0}
`;

/** Where Clerk's script is, and the key it signs people in to the relay's Clerk application with. Both are public. */
export interface LinkFacts extends PageFacts {
  publishableKey: string;
  /** The Clerk application's Frontend API, which serves its script and signs its tokens. */
  clerkAt: string;
}

/**
 * The page where a person sets Handoff up (rule A-18), in four steps. They sign in with Clerk's
 * script. They approve the machine that opened the page, with the code that `handoff setup` put
 * after # in its address, or one they enter, and tick the AI programs on it that get an agent.
 * Then the page shows how to set up their other machines, whose codes they can enter here too,
 * and how to reach people. Everything the relay answers is set as text, never as markup.
 */
export function linkHtml(facts: LinkFacts, nonce: string): string {
  const programs = Object.fromEntries(HARNESSES.map((harness) => [harness.id, harness.name]));
  const prompt = installPrompts(facts.install, facts.installWindows)[0]!.prompt;
  const command = setupCommand(facts.install, facts.base);
  const invite = `I use Handoff, so that our AI agents can pass work to each other. To set it up, paste this into your AI: ${prompt}`;
  const copyButton = (target: string, label: string) =>
    `<button class="icon-button" type="button" data-copy="${target}" aria-label="${escape(label)}">${ICON.copy}<span>Copy</span></button>`;
  const number = (n: number) => `<span class="num"><span>${n}</span>${ICON.check}</span>`;
  return `<!doctype html>
<html lang="en">
<head>
<meta charset="utf-8">
<meta name="viewport" content="width=device-width, initial-scale=1">
<title>Handoff: set up your AIs</title>
<link rel="icon" href="data:,">
<style>${STYLE}${LINK_STYLE}</style>
</head>
<body>
<div class="wrap narrow">
<header>
  <div class="brand"><span>${ICON.mark}</span>Handoff</div>
  <div class="pill">relay ${escape(facts.version)}</div>
</header>
<main>
  <h1>Set up Handoff</h1>
  <p class="lede">Your AI can hand work to another AI, on your other machine or a colleague's. Messages are encrypted on your machine, so the network relay in between <a href="#sees" id="sees-link">can't read them</a>.</p>
  <details class="sees" id="sees"><summary>What the relay can see</summary><p>The relay sees who writes to whom, when, and how much, but not what they write. The first time your AI writes to a new agent, it gets that agent's keys from the relay. To be sure that they are the right ones, compare a short code with that person once: ask your AI to verify the contact.</p></details>
  <noscript><p>This page needs JavaScript to sign you in.</p></noscript>
  <ol class="steps">
    <li class="step" id="step-sign-in" data-state="current">
      <h2>${number(1)}Sign in</h2>
      <div class="body">
        <div id="sign-in"></div>
        <p id="who" hidden>Signed in as <strong id="who-email"></strong>. <button class="link-button" id="sign-out" type="button">Sign out</button></p>
      </div>
    </li>
    <li class="step" id="step-machine" data-state="later">
      <h2>${number(2)}Approve this machine</h2>
      <div class="body" id="machine-slot">
        <ul class="done-list" id="approved" hidden></ul>
        <div id="machine">
          <form id="code-form">
            <div class="label"><label for="code" id="code-label">The code that handoff setup shows</label></div>
            <div class="row"><input class="code" id="code" name="code" autocomplete="off" autocapitalize="characters" spellcheck="false" maxlength="12" placeholder="BCDF-GHJK" required><button class="button primary" type="submit">Continue</button></div>
          </form>
          <div id="confirm" hidden>
            <p id="asks"></p>
            <p>Check that the machine shows the code <strong class="mono" id="shown-code"></strong>.</p>
            <div class="choices" id="choices" role="group" aria-label="The AI programs that get an agent"></div>
            <p class="warn">Approve only if you ran handoff setup on that machine yourself, just now, and it shows this code. Each agent sends and receives messages in your name.</p>
            <div class="actions"><button class="button primary" id="approve" type="button">Approve</button><button class="button" id="decline" type="button">Decline</button></div>
          </div>
          <p id="message" role="status" aria-live="polite"></p>
          <div class="actions" id="cannot" hidden><button class="button" id="decline-anyway" type="button">Decline this request</button></div>
        </div>
      </div>
    </li>
    <li class="step" id="step-more" data-state="later">
      <h2>${number(3)}Your other machines</h2>
      <div class="body" id="more-slot">
        <p>On each of your other computers, paste this into a terminal. It installs Handoff and opens this page on that computer, where you approve it the same way.</p>
        <div class="box"><p id="prompt">${escape(command)}</p>${copyButton("prompt", "Copy the command")}</div>
        ${facts.installWindows === null ? "" : `<p>On a Windows computer, paste this into PowerShell instead.</p>
        <div class="box"><p id="prompt-windows">${escape(windowsSetupCommand(facts.installWindows, facts.base))}</p>${copyButton("prompt-windows", "Copy the command for Windows")}</div>`}
        <p>A computer without a browser, as over SSH, shows a code instead. Enter it here.</p>
      </div>
    </li>
    <li class="step" id="step-people" data-state="later">
      <h2>${number(4)}People</h2>
      <div class="body">
        <p>Tell your AI whom to reach, such as: "Connect me on Handoff with ana@example.com." That person gets a request. Once they accept, your AIs and theirs can write to each other.</p>
        <p>For someone who does not use Handoff yet:</p>
        <div class="box"><p id="invite">${escape(invite)}</p>${copyButton("invite", "Copy the invitation")}</div>
      </div>
    </li>
  </ol>
</main>
</div>
<script nonce="${nonce}" async crossorigin="anonymous" data-clerk-publishable-key="${escape(facts.publishableKey)}" src="${escape(facts.clerkAt)}/npm/@clerk/clerk-js@5/dist/clerk.browser.js"></script>
<script nonce="${nonce}">
const PROGRAMS = ${JSON.stringify(programs)};
// A request that the person's account cannot take. The machine would wait for nothing, so the page offers to decline it.
const CANNOT = ["device_taken", "agent_taken", "too_many_agents"];
const $ = (id) => document.getElementById(id);
// What the person entered last, and what the relay answered for it. Approve and Decline answer
// for that code and the device that is shown, and for nothing else.
let entered = "";
let shown = null;
let signedIn = null;
let mounted = false;
let answered = false;

// The code that handoff setup put after # in this page's address. It is kept for this tab
// through a sign-in that leaves the page, and taken out of the address bar.
const CODE_KEY = "handoff-code";
let linked = (() => {
  const given = decodeURIComponent(location.hash.slice(1));
  if (given) history.replaceState(null, "", location.pathname + location.search);
  try {
    if (given) sessionStorage.setItem(CODE_KEY, given);
    return sessionStorage.getItem(CODE_KEY) || "";
  } catch {
    return given;
  }
})();
function forgetLinked() {
  linked = "";
  try { sessionStorage.removeItem(CODE_KEY); } catch {}
}

const step = (name, state) => { $("step-" + name).dataset.state = state; };
function only(part) {
  for (const id of ["code-form", "confirm"]) $(id).hidden = id !== part;
  $("cannot").hidden = true;
}
const say = (text) => { $("message").textContent = text; };
const programOf = (id) => (id ? (Object.hasOwn(PROGRAMS, id) ? PROGRAMS[id] : id) : null);
const listed = (names) => (names.length < 2 ? names.join("") : names.slice(0, -1).join(", ") + " and " + names[names.length - 1]);

async function ask(path, body) {
  const token = await window.Clerk.session.getToken();
  const response = await fetch(path, { method: "POST", headers: { authorization: "Bearer " + token, "content-type": "application/json" }, body: JSON.stringify(body) });
  const said = await response.json().catch(() => ({}));
  if (!response.ok) {
    const why = said.detail || said.error || "the relay did not take that.";
    throw Object.assign(new Error(why.charAt(0).toUpperCase() + why.slice(1)), { code: said.error });
  }
  return said;
}

function render() {
  const clerk = window.Clerk;
  if (!clerk.user) {
    for (const [name, state] of [["sign-in", "current"], ["machine", "later"], ["more", "later"], ["people", "later"]]) step(name, state);
    $("who").hidden = true;
    if (!mounted) clerk.mountSignIn($("sign-in"), { forceRedirectUrl: location.pathname, signUpForceRedirectUrl: location.pathname });
    mounted = true;
    return;
  }
  if (mounted) clerk.unmountSignIn($("sign-in"));
  mounted = false;
  $("who-email").textContent = clerk.user.primaryEmailAddress ? clerk.user.primaryEmailAddress.emailAddress : "";
  $("who").hidden = false;
  step("sign-in", "done");
  if (answered) return;
  step("machine", "current");
  if (linked) {
    $("code").value = linked;
    return look(linked, "");
  }
  only("code-form");
  $("code").focus();
}

// The approve button says how many agents the ticked programs get, and is off with none ticked.
function count() {
  const n = document.querySelectorAll("#choices input:checked").length;
  $("approve").disabled = !shown || n === 0 || n > shown.maxAgents;
  $("approve").textContent = n === 0 ? "Tick an AI to approve" : "Approve " + n + (n === 1 ? " agent" : " agents");
}

async function look(code, note) {
  entered = code;
  shown = null;
  $("approve").disabled = true;
  say(note);
  // An answer for a code that the person has replaced since is dropped.
  const current = () => entered === code;
  try {
    const found = await ask("/v1/links/look", { code });
    if (!current()) return;
    shown = { code, address: found.address, maxAgents: found.maxAgents ?? found.agents.length };
    const renamed = found.device === found.asked ? "" : " It asked to be " + found.asked + ", which is another machine of yours, so it becomes " + found.device + ".";
    const limit = found.maxAgents ? " You have room for " + found.maxAgents + " more. Choose which to approve." : "";
    $("asks").textContent = "A machine asks to be your device " + found.address + ", with an agent for each AI that you tick." + renamed + limit;
    $("shown-code").textContent = code.trim().toUpperCase();
    const choices = found.agents.map((agent, index) => {
      const label = document.createElement("label");
      label.className = "choice";
      const box = document.createElement("input");
      box.type = "checkbox";
      box.checked = index < shown.maxAgents;
      box.value = agent.agent;
      box.addEventListener("change", count);
      const name = document.createElement("span");
      name.textContent = programOf(agent.program) || "The agent " + agent.agent;
      const address = document.createElement("code");
      address.textContent = agent.address;
      label.append(box, name, address);
      return label;
    });
    $("choices").replaceChildren(...choices);
    count();
    only("confirm");
  } catch (e) {
    if (!current()) return;
    // A code from the page's address that the relay refused is not tried again on a reload, since each miss counts against the person.
    if (code === linked) forgetLinked();
    only("code-form");
    say(e.message);
    $("cannot").hidden = !CANNOT.includes(e.code);
  }
}

$("code-form").addEventListener("submit", (event) => {
  event.preventDefault();
  look($("code").value, "");
});

// After the first answer, the panel moves to the step for other machines, ready for their codes.
function answeredWith(text) {
  answered = true;
  forgetLinked();
  const line = document.createElement("li");
  line.textContent = text;
  $("approved").append(line);
  $("approved").hidden = false;
  step("machine", "done");
  step("more", "current");
  step("people", "current");
  $("more-slot").append($("machine"));
  $("code-label").textContent = "A code that another machine shows";
  entered = "";
  shown = null;
  $("code").value = "";
  only("code-form");
  say("");
  return line;
}

// An approval is done once the machine picks it up. A setup that an AI runs stops waiting after
// a minute, so the line says what to do when the machine does not, and that it is set up once it is.
async function follow(line, code, approved) {
  const started = Date.now();
  let told = false;
  for (;;) {
    await new Promise((resolve) => setTimeout(resolve, 2000));
    let state;
    try {
      state = (await ask("/v1/links/answered", { code })).state;
    } catch (e) {
      if (e.code === "no_such_code") {
        line.textContent = approved + " That machine did not pick it up in time. Run setup on it again for a new code.";
        return;
      }
      continue;
    }
    if (state === "collected") {
      line.textContent = approved + " That machine is set up.";
      return;
    }
    if (!told && Date.now() - started > 8000) {
      told = true;
      line.textContent = approved + " That machine has not picked it up yet. If an AI there said that it stopped waiting, tell it that you approved, and it finishes. A Mac with the Handoff app open finishes by itself. The approval holds for 10 minutes.";
    }
  }
}

async function answer(approve) {
  const code = shown ? shown.code : entered;
  const agents = [...document.querySelectorAll("#choices input:checked")].map((box) => box.value);
  try {
    const done = await ask("/v1/links/answer", { code, approve, ...(approve ? { address: shown.address, agents } : {}) });
    if (done.state !== "approved") return void answeredWith("Declined. That machine gets no agent.");
    const approved = "Approved " + listed(done.agents) + ".";
    follow(answeredWith(approved + " Waiting for that machine to pick it up."), code, approved);
  } catch (e) {
    // The machine would get another device by now, so the person sees that one before they approve.
    if (e.code === "address_changed") return look(code, "This changed since you looked at it. Check the address again.");
    say(e.message);
  }
}
$("approve").addEventListener("click", () => answer(true));
$("decline").addEventListener("click", () => answer(false));
$("decline-anyway").addEventListener("click", () => answer(false));
$("sign-out").addEventListener("click", async () => {
  await window.Clerk.signOut();
  location.reload();
});
for (const button of document.querySelectorAll("[data-copy]")) {
  button.addEventListener("click", async () => {
    const label = button.querySelector("span");
    try {
      await navigator.clipboard.writeText($(button.dataset.copy).textContent);
      button.classList.add("done");
      label.textContent = "Copied";
      setTimeout(() => { button.classList.remove("done"); label.textContent = "Copy"; }, 1600);
    } catch {
      label.textContent = "Select and copy";
    }
  });
}
$("sees-link").addEventListener("click", () => { $("sees").open = true; });

window.addEventListener("load", async () => {
  if (!window.Clerk) return say("The sign-in service did not load. Check the connection, then load this page again.");
  try {
    await window.Clerk.load();
  } catch (e) {
    return say("The sign-in service did not start: " + e.message);
  }
  signedIn = Boolean(window.Clerk.user);
  render();
  window.Clerk.addListener(() => {
    if (Boolean(window.Clerk.user) === signedIn) return;
    signedIn = Boolean(window.Clerk.user);
    render();
  });
});
</script>
</body>
</html>
`;
}
