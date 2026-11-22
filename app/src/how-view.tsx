// How To Use It: each thing Handoff is for, step by step, on the two screens that the person
// sees at that step. A step that needs something typed or pasted gives it here, with Copy.

import { useState, type ReactNode } from "react";
import { here, programName } from "./model.ts";
import { PROGRAM_ICONS } from "./program-icons.ts";
import { BrandMark, CopyBox, Drawn, Page, StepNumber, useModel } from "./ui.tsx";
import "./how.css";

type Who = "you" | "ai" | "note" | "notice";

interface Line {
  who: Who;
  body: ReactNode;
}

type Screen =
  | { kind: "chat"; place: string; program: string; session?: string }
  | { kind: "browser"; place: string; url: string; page: ReactNode }
  | { kind: "app"; place: string; section: string; page: ReactNode };

/** What a step does to one of the two screens: shows another one, and adds lines to a chat. */
interface Change {
  show?: Screen;
  add?: Line[];
}

/** What the person pastes at a step: the install line, a command, or a sentence with an email in it. */
type Paste = { kind: "install" } | { kind: "text"; text: string } | { kind: "email"; sentence: (email: string) => string };

interface Step {
  label: string;
  caption: string;
  paste?: Paste;
  left?: Change;
  right?: Change;
}

interface Action {
  name: string;
  about: string;
  icon: ReactNode;
  steps: Step[];
}

/** What the screens show of the person's own setup. */
interface Facts {
  me: string;
  device: string;
  /** "Mac", "PC" or "computer". */
  computer: string;
  relayHost: string;
  installLine: string;
}

const CONTACT = "bob@example.com";
const CONTACT_DEVICE = "bob-mbp";

const you = (body: ReactNode): Line => ({ who: "you", body });
const ai = (body: ReactNode): Line => ({ who: "ai", body });
const note = (body: ReactNode): Line => ({ who: "note", body });
const notice = (title: string, text?: string): Line => ({
  who: "notice",
  body: (
    <>
      <BrandMark size={22} />
      <div>
        <div className="tertiary small">Handoff</div>
        {title}
        {text && <div className="tertiary">{text}</div>}
      </div>
    </>
  ),
});

const chat = (place: string, program: string, session?: string): Screen => ({ kind: "chat", place, program, session });
const Code = ({ text }: { text: string }) => <div className="how-code">{text}</div>;

function Draft() {
  return (
    <div className="how-draft">
      <b>Backfill migration, where it stands</b>
      <div className="how-draft-label">Goal</div>
      Backfill 2019 to 2023 without locking orders.
      <div className="how-draft-label">Next steps</div>
      The retry test, then merge.
    </div>
  );
}

function Tick() {
  return (
    <span className="how-tick">
      <Drawn name="tick" size={11} weight={3} />
    </span>
  );
}

function SignInPage({ computer }: { computer: string }) {
  return (
    <div className="how-page center">
      <BrandMark size={28} />
      <h3>Sign in to approve this {computer}</h3>
      <span className="how-button how-press">Continue with Google</span>
      <span className="how-button">Continue with GitHub</span>
      <span className="how-button">Email me a code</span>
    </div>
  );
}

function ApprovePage({ me, device, programs }: { me: string; device: string; programs: string[] }) {
  return (
    <div className="how-page">
      <h3>Approve {device}</h3>
      <span className="secondary">{me} · tick the AIs that may use Handoff</span>
      {programs.map((program) => (
        <div key={program} className="how-check">
          <Tick />
          <ProgramMark program={program} />
          <div>
            <div>{programName(program) ?? program}</div>
            <div className="how-address">
              {me}/{device}/{program}
            </div>
          </div>
        </div>
      ))}
      <span className="how-button primary how-press" style={{ alignSelf: "flex-start" }}>
        Approve {programs.length === 1 ? "1 AI" : `${programs.length} AIs`}
      </span>
    </div>
  );
}

function DonePage({ device }: { device: string }) {
  return (
    <div className="how-page center">
      <span className="how-done">
        <Drawn name="tick" size={22} weight={3} />
      </span>
      <h3>{device} is on Handoff</h3>
    </div>
  );
}

function PersonCard({ email, state }: { email: string; state: "asks" | "connected" }) {
  return (
    <div className="how-page">
      <div className="how-card">
        <div className="row">
          <b style={{ flex: 1 }}>{state === "asks" ? `${email} wants to connect` : email}</b>
          {state === "connected" && <span className="pill good">connected</span>}
        </div>
        {state === "asks" && (
          <>
            <span className="secondary">Once you accept, your AIs and theirs can send messages to each other.</span>
            <div className="row">
              <span className="how-small-button primary how-press">Accept</span>
              <span className="how-small-button">Decline</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const glyph = (path: ReactNode) => (
  <span className="icon" style={{ width: 20, height: 20 }} aria-hidden>
    <svg viewBox="0 0 24 24" fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round">
      {path}
    </svg>
  </span>
);

function actions(f: Facts): Action[] {
  const mine = `Your ${f.computer}`;
  const laptop = "Your laptop";
  const theirs = "Your contact's computer";
  const channelLine = `handoff connect-to-channel ${f.me}/${f.device}/claude thr_01JD8Q3W7KX4…`;
  const openChannel = (session: string): Change => ({
    show: chat(mine, "claude", session),
    add: [
      you("/create-channel-here"),
      ai(
        <>
          Paste this into the other session:
          <Code text={channelLine} />
        </>,
      ),
      note("Listening for the other session…"),
    ],
  });
  return [
    {
      name: "Set up Handoff",
      about: "Put it on a computer, with one line that you paste into your AI.",
      icon: glyph(<path d="M12 3.5v11m-4.5-4.5 4.5 4.5 4.5-4.5M4.5 19.5h15" />),
      steps: [
        {
          label: "Paste the line",
          caption: `Copy this line, and paste it into an AI on your ${f.computer}. It asks before it installs.`,
          paste: { kind: "install" },
          left: { show: chat(mine, "claude"), add: [you(f.installLine), ai("This downloads and installs Handoff on this computer. Run it?"), you("Yes")] },
          right: { show: { kind: "browser", place: mine, url: "", page: <div className="how-idle">Your browser</div> } },
        },
        {
          label: "Sign in",
          caption: "Your browser opens Handoff's page. Sign in with your work email.",
          left: { add: [ai("Installed. Look at your browser, sign in, and approve this computer."), note("Waiting for you to approve…")] },
          right: { show: { kind: "browser", place: mine, url: `${f.relayHost}/link`, page: <SignInPage computer={f.computer} /> } },
        },
        {
          label: "Approve",
          caption: "Tick the AIs that may use Handoff, and approve.",
          right: { show: { kind: "browser", place: mine, url: `${f.relayHost}/link`, page: <ApprovePage me={f.me} device={f.device} programs={["claude", "codex"]} /> } },
        },
        {
          label: "Ready",
          caption: "Each AI that you ticked can now send and receive messages.",
          left: { add: [ai("Ready. Claude Code and Codex on this computer are on Handoff. Whom do you want to reach?")] },
          right: { show: { kind: "browser", place: mine, url: `${f.relayHost}/link`, page: <DonePage device={f.device} /> } },
        },
        {
          label: "Trust in Codex",
          caption: "In Codex, type this and trust Handoff's two hooks. Until you do, Codex does not hear about new messages.",
          paste: { kind: "text", text: "/hooks" },
          left: { show: chat(mine, "codex"), add: [you("/hooks"), note("Codex lists Handoff's two hooks. Trust both.")] },
        },
      ],
    },
    {
      name: "Link two AIs",
      about: "Two AI sessions on this computer talk, such as Claude Code and Codex.",
      icon: glyph(
        <>
          <rect x="2.5" y="6" width="7.5" height="12" rx="2" />
          <rect x="14" y="6" width="7.5" height="12" rx="2" />
          <path d="M10 12h4" />
        </>,
      ),
      steps: [
        {
          label: "Open a channel",
          caption: "Type this in one AI session. It gives you a line.",
          paste: { kind: "text", text: "/create-channel-here" },
          left: openChannel("billing"),
          right: { show: chat(mine, "codex", "billing") },
        },
        {
          label: "Paste the line",
          caption: "Copy the line from the first session, and paste it into the other one. The two are linked.",
          right: { add: [you(channelLine), ai("Connected to Claude Code's session in billing.")] },
          left: { add: [ai("Codex connected. I'll tell you when it writes.")] },
        },
        {
          label: "Talk",
          caption: "Ask in your own words. You see each message before it goes.",
          left: {
            add: [
              you("Ask Codex to review the migration before I merge."),
              ai(
                <>
                  I'll send Codex:
                  <div className="how-draft">Please review migrations/0042_backfill.sql. It skips 2024 on purpose.</div>
                  Send it?
                </>,
              ),
              you("Yes"),
            ],
          },
          right: { add: [ai("Claude Code asks for a review of migrations/0042_backfill.sql. Do you want me to do it?")] },
        },
      ],
    },
    {
      name: "Add your other computer",
      about: "An AI on this computer talks to an AI on your laptop.",
      icon: glyph(<path d="M3.5 4h9a1.5 1.5 0 0 1 1.5 1.5v6.5H2V5.5A1.5 1.5 0 0 1 3.5 4ZM5.5 16h4M7.5 12v4M14.5 12h6a1 1 0 0 1 1 1v4.5h-8V13a1 1 0 0 1 1-1ZM12 20h11" />),
      steps: [
        {
          label: "Paste the line",
          caption: `Copy this line, and paste it into an AI on your laptop. It is the same line as on this ${f.computer}.`,
          paste: { kind: "install" },
          left: { show: { kind: "browser", place: laptop, url: "", page: <div className="how-idle">The laptop's browser</div> } },
          right: { show: chat(laptop, "claude"), add: [you(f.installLine), ai("This downloads and installs Handoff on this laptop. Run it?"), you("Yes"), ai("Installed. Look at your browser, sign in, and approve this laptop.")] },
        },
        {
          label: "Approve",
          caption: "In the laptop's browser, sign in and approve the laptop.",
          left: { show: { kind: "browser", place: laptop, url: `${f.relayHost}/link`, page: <ApprovePage me={f.me} device="laptop" programs={["claude"]} /> } },
          right: { add: [note("Waiting for you to approve…")] },
        },
        {
          label: "Open a channel",
          caption: `Type this in a session on your ${f.computer}. It gives you a line.`,
          paste: { kind: "text", text: "/create-channel-here" },
          right: { add: [ai("Ready. This laptop is on Handoff.")] },
          left: openChannel("billing"),
        },
        {
          label: "Paste it on the laptop",
          caption: "Get the line to your laptop, and paste it into an AI session there. The two are linked.",
          right: { add: [you(channelLine), ai(`Connected to Claude Code's session on ${f.device}.`)] },
          left: { add: [ai("Claude Code on laptop connected. I'll tell you when it writes.")] },
        },
      ],
    },
    {
      name: "Add an external contact",
      about: "Connect with a person, so that your AIs and theirs can send messages.",
      icon: glyph(<path d="M9 4.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7ZM2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5M18.5 7.5v6M15.5 10.5h6" />),
      steps: [
        {
          label: "Ask your AI",
          caption: "Type their email, and copy this to your AI. They get a request.",
          paste: { kind: "email", sentence: (email) => `Connect me on Handoff with ${email}.` },
          left: { show: chat(mine, "claude"), add: [you(`Connect me on Handoff with ${CONTACT}.`), ai("I sent Bob a request. Either of you can send once he accepts.")] },
          right: { show: chat(theirs, "codex") },
        },
        {
          label: "No Handoff yet?",
          caption: "If they don't have Handoff yet, send them this line. They paste it into their AI, and it sets up Handoff.",
          paste: { kind: "install" },
          right: { add: [you(f.installLine), ai("This downloads and installs Handoff on this computer. Run it?"), you("Yes")] },
        },
        {
          label: "They accept",
          caption: "They accept your request, in their Handoff app or by telling their AI.",
          right: { show: { kind: "app", place: theirs, section: "People", page: <PersonCard email={f.me} state="asks" /> } },
        },
        {
          label: "Connected",
          caption: "They show in People. Your AIs and theirs can now send messages to each other.",
          left: { show: { kind: "app", place: mine, section: "People", page: <PersonCard email={CONTACT} state="connected" /> } },
          right: { show: { kind: "app", place: theirs, section: "People", page: <PersonCard email={f.me} state="connected" /> } },
        },
      ],
    },
    {
      name: "Message a contact",
      about: "Your AI sends a message to your contact's AI. Their answer comes back to you.",
      icon: glyph(<path d="M21 3 3 10.5l7 2.5 2.5 7L21 3ZM10 13l5-5" />),
      steps: [
        {
          label: "Ask your AI",
          caption: "Type their email, and copy this to the AI that has the work. It writes the message and shows it to you.",
          paste: { kind: "email", sentence: (email) => `Hand off this work to ${email}.` },
          left: {
            show: chat(mine, "claude", "billing"),
            add: [
              you(`Hand off this work to ${CONTACT}.`),
              ai(
                <>
                  Here is what I'll send Bob:
                  <Draft />
                  Send it?
                </>,
              ),
              you("Yes"),
            ],
          },
          right: { show: chat(theirs, "codex") },
        },
        {
          label: "Confirm their AI",
          caption: "The first time, your AI asks once more which of their AIs gets the message.",
          left: {
            add: [
              ai(
                <>
                  This is the first message to{" "}
                  <b>
                    {CONTACT}/{CONTACT_DEVICE}/codex
                  </b>
                  , Bob's Codex. Send it there?
                </>,
              ),
              you("Yes"),
              ai("Sent. Only Bob's Codex can read it. I'll tell you when he answers."),
            ],
          },
          right: { add: [notice(`Handoff from ${f.me}`, "Backfill migration, where it stands")] },
        },
        {
          label: "They read it",
          caption: "Your contact asks their AI. It starts where yours stopped.",
          right: {
            add: [
              you(`Read the handoff from ${f.me}.`),
              ai("It is the backfill migration. 2024 is skipped on purpose. What is left is the retry test. Do you want me to pick it up?"),
              you("Yes, and tell them I've got it."),
            ],
          },
        },
        {
          label: "The answer comes back",
          caption: "Their answer comes back to your session.",
          right: {
            add: [
              ai(
                <>
                  I'll send: <i>Got it, I'll take the retry test today.</i> Send it?
                </>,
              ),
              you("Yes"),
            ],
          },
          left: { add: [notice(`Answer from ${CONTACT}`), ai("Bob's Codex answered: Got it, I'll take the retry test today.")] },
        },
      ],
    },
  ];
}

interface Shown {
  screen: Screen;
  lines: { line: Line; step: number }[];
}

/** The two screens after the steps up to `upTo`, each chat line with the step that added it. */
function screensAt(steps: Step[], upTo: number): [Shown | null, Shown | null] {
  const sides: [Shown | null, Shown | null] = [null, null];
  steps.slice(0, upTo + 1).forEach((step, index) => {
    [step.left, step.right].forEach((change, side) => {
      if (!change) return;
      if (change.show) sides[side] = { screen: change.show, lines: [] };
      for (const line of change.add ?? []) sides[side]?.lines.push({ line, step: index });
    });
  });
  return sides;
}

function ProgramMark({ program }: { program: string }) {
  // The marks are this app's own files.
  return <span className="how-ai" aria-hidden dangerouslySetInnerHTML={{ __html: PROGRAM_ICONS[program] ?? "" }} />;
}

function ScreenView({ shown, now }: { shown: Shown | null; now: number }) {
  if (!shown) return <div className="how-screen" />;
  const { screen } = shown;
  let head: ReactNode;
  let body: ReactNode;
  if (screen.kind === "chat") {
    const name = programName(screen.program) ?? screen.program;
    head = (
      <>
        <ProgramMark program={screen.program} />
        <b>{name}</b>
        {screen.session && <span>· {screen.session}</span>}
      </>
    );
    body =
      shown.lines.length === 0 ? (
        <div className="how-idle">A {name} session</div>
      ) : (
        <div className="how-chat">
          {shown.lines.map(({ line, step }, index) => (
            <div key={index} className={`how-line ${line.who} ${step === now ? "new" : ""}`}>
              {line.who === "ai" ? (
                <>
                  <ProgramMark program={screen.program} />
                  <div>{line.body}</div>
                </>
              ) : (
                line.body
              )}
            </div>
          ))}
        </div>
      );
  } else if (screen.kind === "browser") {
    head = <span className="how-url">{screen.url || "about:blank"}</span>;
    body = screen.page;
  } else {
    head = (
      <>
        <BrandMark size={20} />
        <b>Handoff</b>
        <span>· {screen.section}</span>
      </>
    );
    body = screen.page;
  }
  return (
    <div className="how-screen">
      <div className="how-place">
        <Drawn name="laptop" size={14} weight={1.6} />
        <b>{screen.place}</b>
      </div>
      <div className="how-frame">
        <div className="how-head">{head}</div>
        {body}
      </div>
    </div>
  );
}

/** The install line from the relay, for the program the person picks. */
function InstallLine() {
  const { state } = useModel();
  const [program, setProgram] = useState("claude");
  const prompts = state.config?.install?.prompts ?? [];
  if (prompts.length === 0) return <span className="tertiary">The relay could not be reached, so the line is not shown.</span>;
  const chosen = prompts.find((prompt) => prompt.id === program) ?? prompts[0]!;
  return (
    <>
      <div className="choices" role="group" aria-label="The AI you paste it into">
        {prompts.map((prompt) => (
          <button key={prompt.id} type="button" className={`choice ${prompt.id === chosen.id ? "on" : ""}`} aria-pressed={prompt.id === chosen.id} onClick={() => setProgram(prompt.id)}>
            {prompt.name}
          </button>
        ))}
      </div>
      <CopyBox text={chosen.prompt} />
    </>
  );
}

function PasteView({ paste, email, setEmail }: { paste: Paste; email: string; setEmail: (email: string) => void }) {
  if (paste.kind === "install") return <InstallLine />;
  if (paste.kind === "text") return <CopyBox text={paste.text} />;
  return (
    <>
      <input className="field how-email" type="email" placeholder="Their email" aria-label="Their email" spellCheck={false} value={email} onChange={(event) => setEmail(event.target.value)} />
      <CopyBox text={paste.sentence(email.trim() || "their email")} />
    </>
  );
}

export function HowToUseIt() {
  const { model, state } = useModel();
  const [actionAt, setActionAt] = useState(0);
  const [stepAt, setStepAt] = useState(0);
  const [email, setEmail] = useState(CONTACT);
  let relayHost = state.relay;
  try {
    relayHost = new URL(state.relay).host;
  } catch {
    // An address that is not a URL is shown as it is.
  }
  const all = actions({
    me: state.email ?? "you@example.com",
    device: state.status?.device ?? "studio",
    computer: here(model.platform).slice("this ".length),
    relayHost,
    installLine: state.config?.install?.prompts[0]?.prompt ?? "Set up Handoff for me.",
  });
  const action = all[actionAt]!;
  const step = action.steps[stepAt]!;
  const [left, right] = screensAt(action.steps, stepAt);
  const choose = (index: number) => {
    setActionAt(index);
    setStepAt(0);
  };
  return (
    <Page title="How To Use It">
      <p className="secondary how-ask">What do you want to do?</p>
      <div className="how-actions" role="group" aria-label="What do you want to do?">
        {all.map((one, index) => (
          <button key={one.name} type="button" className={`how-action ${index === actionAt ? "on" : ""}`} aria-pressed={index === actionAt} onClick={() => choose(index)}>
            {one.icon}
            <b>{one.name}</b>
            <span className="how-about">{one.about}</span>
          </button>
        ))}
      </div>
      <div className="how-steps">
        {action.steps.map((one, index) => (
          <button key={one.label} type="button" className={`how-step ${index === stepAt ? "on" : index < stepAt ? "done" : ""}`} aria-current={index === stepAt ? "step" : undefined} onClick={() => setStepAt(index)}>
            <StepNumber number={index + 1} current={index === stepAt} />
            {one.label}
          </button>
        ))}
        <span className="spacer" />
        <button type="button" className="how-move back" aria-label="Step before" disabled={stepAt === 0} onClick={() => setStepAt(stepAt - 1)}>
          <Drawn name="chevron" size={14} />
        </button>
        <button type="button" className="how-move" aria-label="Next step" disabled={stepAt === action.steps.length - 1} onClick={() => setStepAt(stepAt + 1)}>
          <Drawn name="chevron" size={14} />
        </button>
      </div>
      <div className="how-caption">
        <StepNumber number={stepAt + 1} current />
        <div className="how-say">
          <p>{step.caption}</p>
          {step.paste && <PasteView paste={step.paste} email={email} setEmail={setEmail} />}
        </div>
      </div>
      <div className="how-screens">
        <ScreenView shown={left} now={stepAt} />
        <ScreenView shown={right} now={stepAt} />
      </div>
    </Page>
  );
}
