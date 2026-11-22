// How To Use It: a list of guides, then one guide one step at a time. Each step says one thing to
// do, gives what to paste with Copy, shows one example of the screen where the person does it, and
// says what happens next.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { here, programName } from "./model.ts";
import { PROGRAM_ICONS } from "./program-icons.ts";
import { BrandMark, CopyBox, Drawn, Page, useModel } from "./ui.tsx";
import type { InstallPrompt } from "./types.ts";
import "./how.css";

type Line = { who: "you" | "ai"; body: ReactNode } | { who: "notice"; title: ReactNode; text?: ReactNode };

/** One example screen: an AI chat, a page in the browser, or the Handoff app. */
type Example =
  | { kind: "chat"; place?: ReactNode; program: string; session?: string; lines?: Line[]; typed?: ReactNode }
  | { kind: "browser"; place?: ReactNode; page: ReactNode }
  | { kind: "app"; place?: ReactNode; section: string; page: ReactNode };

/** What the person copies at a step: the relay's install line for the guide's AI, a command, or a sentence with an email in it. */
type Paste = { kind: "install" } | { kind: "text"; text: string } | { kind: "email"; sentence: (email: string) => string };

interface Step {
  label: string;
  say: ReactNode;
  paste?: Paste;
  example: Example;
  result: ReactNode;
}

/** The AI that the person picks: the one on this computer in Set up Handoff, the laptop's in Add your other computer. */
type PickerKey = "here" | "laptop";

interface Guide {
  name: string;
  about: string;
  icon: ReactNode;
  picker?: PickerKey;
  steps: Step[];
}

/** What the guides show of the person's own setup. */
interface Facts {
  me: string;
  first: string;
  device: string;
  /** "Mac", "PC" or "computer". */
  computer: string;
  programs: string[];
  picked: Record<PickerKey, string>;
  installLine: (program: string) => string | null;
  contact: string;
}

const CONTACT = "bob@example.com";
const validEmail = (text: string) => /^[^\s@]+@[^\s@.]+(\.[^\s@.]+)+$/.test(text);
const firstWord = (mail: string) => mail.split("@")[0]!.split(/[._+-]/)[0] || "them";
const nameOf = (mail: string) => firstWord(mail)[0]!.toUpperCase() + firstWord(mail).slice(1);
const deviceOf = (mail: string) => `${firstWord(mail).toLowerCase()}-mbp`;

const you = (body: ReactNode): Line => ({ who: "you", body });
const ai = (body: ReactNode): Line => ({ who: "ai", body });
// A notification is built from counts and addresses only (README, Notices).
const notice = (title: ReactNode, text?: ReactNode): Line => ({ who: "notice", title, text });

function ProgramMark({ program }: { program: string }) {
  // The marks are this app's own files.
  return <span className="how-ai" aria-hidden dangerouslySetInnerHTML={{ __html: PROGRAM_ICONS[program] ?? "" }} />;
}

function Box() {
  return (
    <span className="how-box">
      <Drawn name="tick" size={11} weight={3} />
    </span>
  );
}

function SignInPage({ computer }: { computer: string }) {
  return (
    <div className="how-page center">
      <BrandMark size={26} />
      <h3>Sign in to approve this {computer}</h3>
      <span className="how-page-button how-click">Continue with Google</span>
      <span className="how-page-button">Continue with GitHub</span>
      <span className="how-page-button">Email me a code</span>
    </div>
  );
}

/** The relay's approve page: an agent for each AI on the computer, all ticked, and a button that counts them. */
function ApprovePage({ owner, device, programs, extra }: { owner: ReactNode; device: ReactNode; programs: string[]; extra?: ReactNode }) {
  return (
    <div className="how-page">
      <h3>Approve {device}</h3>
      <span className="secondary">{owner} · an agent for each AI that you tick</span>
      {programs.map((program) => (
        <div key={program} className="how-check">
          <Box />
          <ProgramMark program={program} />
          <div>
            <div>{programName(program)}</div>
            <div className="how-address">
              {owner}/{device}/{program}
            </div>
          </div>
        </div>
      ))}
      {extra}
      <span className="how-page-button primary how-click" style={{ alignSelf: "flex-start" }}>
        Approve {programs.length} {programs.length === 1 ? "agent" : "agents"}
      </span>
    </div>
  );
}

function PersonCard({ email, asks }: { email: string; asks: boolean }) {
  return (
    <div className="how-page plain">
      <div className="how-card">
        <div className="row">
          <b style={{ flex: 1 }}>{asks ? `${email} wants to connect` : email}</b>
          {!asks && <span className="pill good">connected</span>}
        </div>
        {asks && (
          <>
            <span className="secondary">When you accept, your AIs and theirs can send messages to each other.</span>
            <div className="row">
              <span className="how-small primary how-click">Accept</span>
              <span className="how-small">Decline</span>
            </div>
          </>
        )}
      </div>
    </div>
  );
}

const glyph = (path: ReactNode) => (
  <svg viewBox="0 0 24 24" width={17} height={17} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {path}
  </svg>
);

/** Codex runs Handoff only in a thread with Full access (README, "Codex and its sandbox"). */
const fullAccess = (program: string) => (program === "codex" ? " Use a Codex thread with Full access." : "");

function guides(f: Facts, picker: (key: PickerKey) => ReactNode): Guide[] {
  const mac = f.picked.here;
  const lap = f.picked.laptop;
  const mine = `this ${f.computer}`;
  const laptop = "your laptop";
  const channelLine = `handoff connect-to-channel ${f.me}/${f.device}/claude thr_01JD8Q3W7KX4…`;
  const them = nameOf(f.contact);
  const theirs = `${them}'s computer`;
  const theirAddress = `${f.contact}/${deviceOf(f.contact)}/codex`;
  const draft = <b>Backfill migration, where it stands</b>;
  const seen = f.programs.length > 0 ? f.programs : ["claude", "codex"];
  return [
    {
      name: "Set up Handoff",
      about: "Put Handoff on a computer, with one line that you paste into your AI.",
      icon: glyph(<path d="M12 3.5v11m-4.5-4.5 4.5 4.5 4.5-4.5M4.5 19.5h15" />),
      picker: "here",
      steps: [
        {
          label: "Paste the line",
          say: (
            <>
              Copy this line. Paste it into {picker("here")} on your {f.computer}.{fullAccess(mac)}
            </>
          ),
          paste: { kind: "install" },
          example: { kind: "chat", program: mac, typed: f.installLine(mac) ?? "Set up Handoff for me." },
          result: "Your AI installs Handoff and opens your browser.",
        },
        {
          label: "Sign in",
          say: "In your browser, sign in with your work email.",
          example: { kind: "browser", page: <SignInPage computer={f.computer} /> },
          result: `The browser shows the AIs on ${mine}.`,
        },
        {
          label: "Approve",
          say: "Untick any AI that may not use Handoff. Then click Approve.",
          example: { kind: "browser", page: <ApprovePage owner={f.me} device={f.device} programs={[...new Set([mac, ...seen])]} /> },
          result: "Your AI says that Handoff is ready. If it stopped waiting, tell it that you approved.",
        },
        {
          label: "If you use Codex",
          say: `If Codex is on ${mine}, type this in Codex. Then trust the two Handoff hooks. Skip this step if you do not use Codex.`,
          paste: { kind: "text", text: "/hooks" },
          example: { kind: "chat", program: "codex", typed: "/hooks" },
          result: "Codex hears about new messages. Use Handoff in a Codex thread with Full access.",
        },
        {
          label: "Ready",
          say: "The AIs that you ticked can now send and receive messages.",
          example: { kind: "chat", program: mac, lines: [ai(`Ready. ${programName(mac)} on ${mine} is on Handoff. Who do you want to reach?`)] },
          result: "Next, link two AIs or add a contact.",
        },
      ],
    },
    {
      name: "Link two AIs",
      about: "Two AI chats on this computer talk, such as Claude Code and Codex.",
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
          say: "Send this command in your first AI chat.",
          paste: { kind: "text", text: "/create-channel-here" },
          example: { kind: "chat", program: "claude", typed: "/create-channel-here" },
          result: "Your AI gives you a connection line.",
        },
        {
          label: "Paste the line",
          say: "Copy the line that your first AI gave you. Paste it into your second AI chat.",
          example: { kind: "chat", program: "codex", typed: channelLine },
          result: "Codex connects, and both AIs tell you. Codex also tells you to trust its hooks in /hooks.",
        },
        {
          label: "Talk",
          say: "Ask your first AI in your own words. It shows you each message before it sends it.",
          example: {
            kind: "chat",
            program: "claude",
            lines: [
              you("Ask Codex to review the migration before I merge."),
              ai(
                <>
                  I will send Codex: <i>Please review migrations/0042_backfill.sql. It skips 2024 on purpose.</i> Send it?
                </>,
              ),
            ],
            typed: "Yes",
          },
          result: "Codex gets the message. Its answer comes back to you.",
        },
      ],
    },
    {
      name: "Add your other computer",
      about: "An AI on this computer talks to an AI on your laptop.",
      icon: glyph(<path d="M3.5 4h9a1.5 1.5 0 0 1 1.5 1.5v6.5H2V5.5A1.5 1.5 0 0 1 3.5 4ZM5.5 16h4M7.5 12v4M14.5 12h6a1 1 0 0 1 1 1v4.5h-8V13a1 1 0 0 1 1-1ZM12 20h11" />),
      picker: "laptop",
      steps: [
        {
          label: "Set up your laptop",
          say: (
            <>
              On your laptop, paste this line into {picker("laptop")}. It is the same line as on {mine}.{fullAccess(lap)}
            </>
          ),
          paste: { kind: "install" },
          example: { kind: "chat", place: laptop, program: lap, typed: f.installLine(lap) ?? "Set up Handoff for me." },
          result: "Your laptop's browser opens.",
        },
        {
          label: "Approve the laptop",
          say: "In the laptop's browser, sign in. Then click Approve.",
          example: { kind: "browser", place: laptop, page: <ApprovePage owner={f.me} device="laptop" programs={[lap]} /> },
          result: `Your laptop is on Handoff. If it has Codex, type /hooks in Codex there, as on ${mine}.`,
        },
        {
          label: "Open a channel",
          say: `On ${mine}, send this command in an AI chat.`,
          paste: { kind: "text", text: "/create-channel-here" },
          example: { kind: "chat", program: "claude", typed: "/create-channel-here" },
          result: "Your AI gives you a connection line.",
        },
        {
          label: "Carry the line",
          say: "Send the line to your laptop, for example by chat or email. Paste it into an AI chat there.",
          example: { kind: "chat", place: laptop, program: lap, typed: channelLine },
          result: `The AIs on ${mine} and your laptop are linked.`,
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
          say: "Type their email. Then copy this to your AI.",
          paste: { kind: "email", sentence: (email) => `Connect me on Handoff with ${email}.` },
          example: { kind: "chat", program: "claude", typed: `Connect me on Handoff with ${f.contact}.` },
          result: `Your AI sends ${them} a request.`,
        },
        {
          label: "No Handoff yet?",
          say: `If ${them} does not have Handoff, send them this line. They paste it into their AI.`,
          paste: { kind: "install" },
          example: { kind: "chat", place: theirs, program: "codex", typed: f.installLine("claude") ?? "Set up Handoff for me." },
          result: `${them}'s AI sets up Handoff. Then ${them} sees your request.`,
        },
        {
          label: "They accept",
          say: `${them} accepts your request, in the Handoff app or when they tell their AI.`,
          example: { kind: "app", place: theirs, section: "People", page: <PersonCard email={f.me} asks /> },
          result: `Your AIs and ${them}'s can send messages.`,
        },
        {
          label: "Connected",
          say: `Now you can send messages to ${them}.`,
          example: { kind: "app", place: theirs, section: "People", page: <PersonCard email={f.me} asks={false} /> },
          result: "Nothing tells you that they accepted. Ask your AI.",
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
          say: "Type their email. Then copy this to the AI that has the work.",
          paste: { kind: "email", sentence: (email) => `Hand off this work to ${email}.` },
          example: { kind: "chat", program: "claude", session: "billing", typed: `Hand off this work to ${f.contact}.` },
          result: "Your AI shows you the message, and asks if it can send it.",
        },
        {
          label: "Say yes two times",
          say: `Say yes. It is the first message to ${them}'s Codex, so your AI asks again. Say yes again.`,
          example: {
            kind: "chat",
            program: "claude",
            session: "billing",
            lines: [
              ai(
                <>
                  I will send {them}: {draft}. Send it?
                </>,
              ),
              you("Yes"),
              ai(
                <>
                  This is the first message to <b>{theirAddress}</b>, {them}'s Codex. Send it there?
                </>,
              ),
            ],
            typed: "Yes",
          },
          result: `Only ${them}'s Codex can read the message.`,
        },
        {
          label: "They read it",
          say: `${them} tells their AI to take your message. Their AI connects to it, then reads it.`,
          example: {
            kind: "chat",
            place: theirs,
            program: "codex",
            lines: [
              notice(`1 new message from "${f.me}/${f.device}/claude"`, "Connect an AI session to it in Handoff"),
              you(`Take ${f.first}'s message.`),
              ai(`I connected to ${f.first}'s channel. It is the backfill migration. 2024 is skipped on purpose. The retry test is still to do. Do you want me to do it?`),
            ],
          },
          result: "Their AI starts where yours stopped. Its answer goes back on the same channel.",
        },
        {
          label: "The answer comes back",
          say: `${them}'s answer comes to your AI chat.`,
          example: {
            kind: "chat",
            program: "claude",
            session: "billing",
            lines: [notice(`1 new message from "${theirAddress}"`), ai(`${them}'s Codex answered: I have it. I will do the retry test today.`)],
          },
          result: `You and ${them} both know where the work is.`,
        },
      ],
    },
  ];
}

/** A picture of a screen, not controls: nothing in it takes focus or a click. */
function ExampleView({ example }: { example: Example }) {
  const label = example.kind === "chat" ? "Example chat" : example.kind === "browser" ? "Example page" : "Example";
  const place = example.place && <span className="how-place">· {example.place}</span>;
  let head: ReactNode;
  let body: ReactNode;
  if (example.kind === "chat") {
    head = (
      <>
        <ProgramMark program={example.program} />
        <b>{programName(example.program)}</b>
        {example.session && <span className="how-place">· {example.session}</span>}
        {place}
      </>
    );
    body = (
      <div className="how-chat">
        {(example.lines ?? []).map((line, index) =>
          line.who === "notice" ? (
            <div key={index} className="how-line notice">
              <BrandMark size={22} />
              <div>
                <div className="tertiary small">Handoff</div>
                {line.title}
                {line.text && <div className="tertiary">{line.text}</div>}
              </div>
            </div>
          ) : line.who === "ai" ? (
            <div key={index} className="how-line ai">
              <ProgramMark program={example.program} />
              <div>{line.body}</div>
            </div>
          ) : (
            <div key={index} className="how-line you">
              {line.body}
            </div>
          ),
        )}
        {example.typed && (
          <div className="how-typed">
            <span className="how-prompt">&gt;</span>
            <span className="how-typed-text">{example.typed}</span>
            <span className="how-enter">
              <svg viewBox="0 0 24 24" width={12} height={12} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                <path d="M19 6v5a3 3 0 0 1-3 3H6m4-4-4 4 4 4" />
              </svg>
            </span>
          </div>
        )}
      </div>
    );
  } else if (example.kind === "browser") {
    head = (
      <>
        {glyph(
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z" />
          </>,
        )}
        <b>Browser</b>
        {place}
      </>
    );
    body = example.page;
  } else {
    head = (
      <>
        <BrandMark size={20} />
        <b>Handoff</b>
        <span className="how-place">· {example.section}</span>
        {place}
      </>
    );
    body = example.page;
  }
  return (
    <figure className="how-example" role="img" aria-label={label}>
      <div inert>
        <div className="how-head">
          {head}
          <span className="how-label">{label}</span>
        </div>
        {body}
      </div>
    </figure>
  );
}

/** The install line from the relay for an AI, or null when the relay could not be reached. */
const installLineOf = (prompts: InstallPrompt[], program: string): string | null => prompts.find((prompt) => prompt.id === program)?.prompt ?? prompts[0]?.prompt ?? null;

function PasteView({ paste, guide, facts, prompts, email, setEmail }: { paste: Paste; guide: Guide; facts: Facts; prompts: InstallPrompt[]; email: string; setEmail: (email: string) => void }) {
  if (paste.kind === "text") return <CopyBox text={paste.text} />;
  if (paste.kind === "install") {
    const line = installLineOf(prompts, guide.picker ? facts.picked[guide.picker] : "claude");
    return line ? <CopyBox text={line} /> : <p className="tertiary">The relay could not be reached, so the line is not shown.</p>;
  }
  const ok = validEmail(email.trim());
  return (
    <div className="how-email">
      <input className={`field ${ok ? "" : "bad-field"}`} type="email" placeholder="Their email" aria-label="Their email" spellCheck={false} value={email} onChange={(event) => setEmail(event.target.value)} />
      {ok ? <CopyBox text={paste.sentence(email.trim())} /> : <p className="how-hint">Type their email first.</p>}
    </div>
  );
}

export function HowToUseIt() {
  const { model, state } = useModel();
  const [guideAt, setGuideAt] = useState<number | null>(null);
  const [stepAt, setStepAt] = useState(0);
  const [email, setEmail] = useState(CONTACT);
  const [contact, setContact] = useState(CONTACT);
  const [picked, setPicked] = useState<Record<PickerKey, string>>({ here: "claude", laptop: "claude" });
  const [finished, setFinished] = useState<number[]>([]);
  const [said, setSaid] = useState("");
  const focusAfter = useRef<"next" | "back" | "row" | "picker" | null>(null);
  const root = useRef<HTMLDivElement>(null);
  const lastGuide = useRef(0);

  const prompts = state.config?.install?.prompts ?? [];
  const facts: Facts = {
    me: state.email ?? "you@example.com",
    first: state.status?.name?.split(" ")[0] || (state.email ?? "your contact").split("@")[0]!,
    device: state.status?.device ?? "studio",
    computer: here(model.platform).slice("this ".length),
    programs: state.status?.programs ?? [],
    picked,
    installLine: (program) => installLineOf(prompts, program),
    contact,
  };
  const picker = (key: PickerKey) =>
    prompts.length === 0 ? (
      (programName(picked[key]) ?? "your AI")
    ) : (
      <select
        className="how-pick"
        aria-label="Your AI"
        value={picked[key]}
        onChange={(event) => {
          focusAfter.current = "picker";
          setPicked({ ...picked, [key]: event.target.value });
        }}
      >
        {prompts.map((prompt) => (
          <option key={prompt.id} value={prompt.id}>
            {prompt.name}
          </option>
        ))}
      </select>
    );
  const all = guides(facts, picker);
  const guide = guideAt === null ? null : all[guideAt]!;
  const steps = guide?.steps ?? [];
  const at = Math.min(stepAt, Math.max(0, steps.length - 1));
  const step = guide ? steps[at]! : null;

  useEffect(() => {
    const target = focusAfter.current;
    focusAfter.current = null;
    if (!target) return;
    const find = (selector: string) => root.current?.querySelector<HTMLElement>(selector) ?? null;
    if (target !== "picker") root.current?.closest(".scroll")?.scrollTo({ top: 0 });
    const element =
      target === "picker" ? find(".how-pick") : target === "row" ? find(`[data-guide="${lastGuide.current}"]`) : target === "back" ? (find(".how-back-step") ?? find(".how-next")) : find(".how-next");
    element?.focus({ preventScroll: true });
  });

  const open = (index: number) => {
    lastGuide.current = index;
    setGuideAt(index);
    setStepAt(0);
    focusAfter.current = "next";
    setSaid(`${all[index]!.name}. Step 1 of ${all[index]!.steps.length}: ${all[index]!.steps[0]!.label}.`);
  };
  const toList = (done: boolean) => {
    if (guideAt === null) return;
    if (done && !finished.includes(guideAt)) setFinished([...finished, guideAt]);
    lastGuide.current = guideAt;
    setGuideAt(null);
    focusAfter.current = "row";
    setSaid("All guides.");
  };
  const move = (to: number) => {
    if (!guide || to < 0 || to >= steps.length) return;
    setStepAt(to);
    focusAfter.current = to < at ? "back" : "next";
    setSaid(`Step ${to + 1} of ${steps.length}: ${steps[to]!.label}.`);
  };
  const keys = (event: KeyboardEvent) => {
    if (!guide || event.metaKey || event.ctrlKey || event.altKey) return;
    if ((event.target as HTMLElement).closest("input, select, textarea")) return;
    if (event.key === "ArrowRight") move(at + 1);
    else if (event.key === "ArrowLeft") move(at - 1);
    else if (event.key === "Escape") toList(false);
    else return;
    event.preventDefault();
  };
  const typeEmail = (typed: string) => {
    setEmail(typed);
    if (validEmail(typed.trim())) setContact(typed.trim());
  };

  const live = (
    <p className="how-sr" aria-live="polite">
      {said}
    </p>
  );

  if (!guide || !step) {
    const setUp = state.status?.setUp === true;
    return (
      <>
      <Page title="How To Use It">
        <div ref={root} className="how-list-page">
          <p className="secondary how-lead">What do you want to do? Each guide takes a few short steps.</p>
          <div className="how-guides">
            {all.map((one, index) => {
              const done = (index === 0 && setUp) || finished.includes(index);
              return (
                <button key={one.name} type="button" className="how-guide" data-guide={index} onClick={() => open(index)}>
                  <span className="how-guide-icon">{one.icon}</span>
                  <span className="how-guide-text">
                    <b>{one.name}</b>
                    <span>{one.about}</span>
                  </span>
                  <span className={`how-guide-meta ${done ? "done" : ""}`}>
                    {done ? (
                      <>
                        <Drawn name="tick" size={13} weight={2.6} />
                        {index === 0 && setUp ? `Done on ${here(model.platform)}` : "Done"}
                      </>
                    ) : (
                      `${one.steps.length} steps`
                    )}
                    <Drawn name="chevron" size={13} />
                  </span>
                </button>
              );
            })}
          </div>
        </div>
      </Page>
      {live}
      </>
    );
  }

  const last = at === steps.length - 1;
  return (
    <>
    <div className="page scroll">
      <div ref={root} className="how-guide-page" onKeyDown={keys}>
        <div className="how-top">
          <button type="button" className="how-all" onClick={() => toList(false)}>
            <svg viewBox="0 0 24 24" width={14} height={14} fill="none" stroke="currentColor" strokeWidth={1.8} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
              <path d="M19 12H5m6-6-6 6 6 6" />
            </svg>
            All guides
          </button>
          <span className="spacer" />
          <span className="how-count">
            Step {at + 1} of {steps.length}
          </span>
          <span className="how-bars" aria-hidden>
            {steps.map((one, index) => (
              <button key={one.label} type="button" tabIndex={-1} title={one.label} className={`how-bar ${index < at ? "past" : index === at ? "now" : ""}`} onClick={() => move(index)} />
            ))}
          </span>
        </div>
        <div className="how-column">
          <h1 className="display how-title">{guide.name}</h1>
          <div className="how-rule" />
          <h2 className="how-step-name">{step.label}</h2>
          <p className="how-say">{step.say}</p>
          {step.paste && <PasteView paste={step.paste} guide={guide} facts={facts} prompts={prompts} email={email} setEmail={typeEmail} />}
          <ExampleView example={step.example} />
          <div className="how-foot">
            <p className="how-result">{step.result}</p>
            {at > 0 && (
              <button type="button" className="button quiet how-back-step" onClick={() => move(at - 1)}>
                Back
              </button>
            )}
            {last ? (
              <button type="button" className="how-next" onClick={() => toList(true)}>
                Done
                <Drawn name="tick" size={14} weight={2.2} />
              </button>
            ) : (
              <button type="button" className="how-next" onClick={() => move(at + 1)}>
                Next
                <svg viewBox="0 0 24 24" width={15} height={15} fill="none" stroke="currentColor" strokeWidth={2} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
                  <path d="M5 12h14m-6-6 6 6-6 6" />
                </svg>
              </button>
            )}
          </div>
        </div>
      </div>
    </div>
    {live}
    </>
  );
}
