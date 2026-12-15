// How To Use It: a list of guides, then one guide one step at a time. Each step says one thing to
// do, gives what to paste with Copy, shows the one screen where the person does it, as a chat or a
// page would look then, and says what happens next.

import { useEffect, useRef, useState, type KeyboardEvent, type ReactNode } from "react";
import { CODEX_HOOK_REVIEW } from "../../client/src/codex-hook-review.ts";
import { here, programName } from "./model.ts";
import { BrandMark, CopyBox, Drawn, Page, ProgramMark, useModel } from "./ui.tsx";
import type { InstallPrompt } from "./types.ts";
import "./how.css";
import { COMMAND } from "../../client/src/flavor.ts";

/** A line in a chat. `earlier` is one from before this step, drawn without the step's highlight. */
type Line = ({ who: "you" | "ai" | "note"; body: ReactNode } | { who: "notice"; title: ReactNode; text?: ReactNode }) & { earlier?: boolean };

/** The one screen of a step: an AI chat, a page in the browser, or the Modelhum app, on a computer. */
type Screen =
  | { kind: "chat"; place: string; program: string; session?: string; lines: Line[] }
  | { kind: "browser"; place: string; page: ReactNode }
  | { kind: "app"; place: string; section: string; page: ReactNode };

/** What the person copies at a step: the relay's install line for the guide's AI, a command, or a sentence with an email in it. */
type Paste = { kind: "invite" } | { kind: "install" } | { kind: "text"; text: string } | { kind: "email"; sentence: (email: string) => string };

interface Step {
  label: string;
  say: ReactNode;
  paste?: Paste;
  screen: Screen;
  result: ReactNode;
}

/** The AI that the person picks: the one on this computer in Set up Modelhum, the laptop's in Add your other computer. */
type PickerKey = "here" | "laptop";

interface Guide {
  name: string;
  /** A guide that a person needs only for more than one computer, or for other people. */
  optional?: boolean;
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
const note = (body: ReactNode): Line => ({ who: "note", body });
// A notification is built from counts and addresses only (docs/reference.md, "Hear about messages when they arrive").
const notice = (title: ReactNode, text?: ReactNode): Line => ({ who: "notice", title, text });
const earlier = (line: Line): Line => ({ ...line, earlier: true });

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
function ApprovePage({ owner, device, programs }: { owner: string; device: string; programs: string[] }) {
  return (
    <div className="how-page">
      <h3>Approve {device}</h3>
      <span className="secondary">{owner} · an agent for each AI that you tick</span>
      {programs.map((program) => (
        <div key={program} className="how-check">
          <Box />
          <ProgramMark program={program} className="how-ai" />
          <div>
            <div>{programName(program)}</div>
            <div className="how-address">
              {owner}/{device}/{program}
            </div>
          </div>
        </div>
      ))}
      <span className="how-page-button primary how-click" style={{ alignSelf: "flex-start" }}>
        Approve {programs.length} {programs.length === 1 ? "agent" : "agents"}
      </span>
    </div>
  );
}

function PersonCard({ email }: { email: string }) {
  return (
    <div className="how-page plain">
      <div className="how-card">
        <div className="row">
          <b style={{ flex: 1 }}>{email} wants to connect</b>
        </div>
        <span className="secondary">When you accept, your AIs and theirs can send messages to each other.</span>
        <div className="row">
          <span className="how-small primary how-click">Accept</span>
          <span className="how-small">Decline</span>
        </div>
      </div>
    </div>
  );
}

const glyph = (path: ReactNode) => (
  <svg viewBox="0 0 24 24" width={17} height={17} fill="none" stroke="currentColor" strokeWidth={1.6} strokeLinecap="round" strokeLinejoin="round" aria-hidden>
    {path}
  </svg>
);

/** Codex runs Modelhum only in a thread with Full access (docs/reference.md, "Codex and its sandbox"). */
const fullAccess = (program: string) => (program === "codex" ? " Use a Codex thread with Full access." : "");

function guides(f: Facts, picker: (key: PickerKey) => ReactNode): Guide[] {
  const mac = f.picked.here;
  const lap = f.picked.laptop;
  const mine = `this ${f.computer}`;
  const yours = `Your ${f.computer}`;
  const laptop = "Your laptop";
  const channelLine = `${COMMAND} connect-to-channel ${f.me}/${f.device}/claude thr_01JD8Q3W7KX4… --join …`;
  const them = nameOf(f.contact);
  const theirs = `${them}'s computer`;
  const theirAddress = `${f.contact}/${deviceOf(f.contact)}/codex`;
  const seen = f.programs.length > 0 ? f.programs : ["claude", "codex"];
  const installed = (where: string): Line[] => [ai(`This downloads and installs Modelhum on ${where}. Run it?`), you("Yes")];
  const createChannel: Line[] = [
    you("/create-channel-here"),
    ai(
      <>
        Paste this line into each session you want to add:
        <Code text={channelLine} />
      </>,
    ),
    note("Waiting for the other session…"),
  ];
  const askToSend = ai(
    <>
      This is what I will send {them}:
      <Draft />
      Send it?
    </>,
  );
  return [
    {
      name: "Set up Modelhum",
      about: "Put Modelhum on a computer, with one line that you paste into your AI.",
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
          screen: { kind: "chat", place: yours, program: mac, lines: [you(f.installLine(mac) ?? "Set up Modelhum for me."), ...installed("this computer")] },
          result: "Your AI installs Modelhum and opens your browser.",
        },
        {
          label: "Sign in",
          say: "In your browser, sign in with your work email.",
          screen: { kind: "browser", place: yours, page: <SignInPage computer={f.computer} /> },
          result: `The browser shows the AIs on ${mine}.`,
        },
        {
          label: "Approve",
          say: "Untick any AI that may not use Modelhum. Then click Approve.",
          screen: { kind: "browser", place: yours, page: <ApprovePage owner={f.me} device={f.device} programs={[...new Set([mac, ...seen])]} /> },
          result: "Your AI says that Modelhum is ready. If it stopped waiting, tell it that you approved.",
        },
        {
          label: "If you use Codex",
          say: CODEX_HOOK_REVIEW,
          screen: { kind: "chat", place: yours, program: "codex", lines: [note("Review hooks")] },
          result: "Codex hears about new messages. Use Modelhum in a Codex thread with Full access.",
        },
        {
          label: "Ready",
          say: "The AIs that you ticked can now send and receive messages.",
          screen: {
            kind: "chat",
            place: yours,
            program: mac,
            lines: [earlier(ai(`Installed. Sign in and approve ${mine} in your browser.`)), earlier(note("Waiting for you to approve…")), ai(`Ready. ${programName(mac)} on ${mine} is on Modelhum. Who do you want to reach?`)],
          },
          result: "Next, link two AIs or add a contact.",
        },
      ],
    },
    {
      name: "Make two AIs talk",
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
          screen: { kind: "chat", place: yours, program: "claude", session: "billing", lines: createChannel },
          result: "Your AI gives you a connection line.",
        },
        {
          label: "Paste the line",
          say: "Paste the full line, including --join, into each AI chat you want to add. Each AI chooses a name for its task when it joins, unless you give it a name.",
          screen: {
            kind: "chat",
            place: yours,
            program: "codex",
            session: "billing",
            lines: [you(channelLine), ai("I joined as @billing-review."), ai(CODEX_HOOK_REVIEW)],
          },
          result: "Use @billing-review to wake this chat. Use @all to wake everyone.",
        },
        {
          label: "Talk",
          say: "Ask your first AI in your own words. It shows you each message before it sends it.",
          screen: {
            kind: "chat",
            place: yours,
            program: "claude",
            session: "billing",
            lines: [
              earlier(ai("Codex connected. I will tell you when it writes.")),
              you("Ask Codex to review the migration before I merge."),
              ai(
                <>
                  I will send Codex:
                  <div className="how-draft">Please review migrations/0042_backfill.sql. It skips 2024 on purpose.</div>
                  Send it?
                </>,
              ),
              you("Yes"),
            ],
          },
          result: "Codex gets the message. Its answer comes back to you.",
        },
      ],
    },
    {
      name: "Add your other computer",
      optional: true,
      about: "An AI on this computer talks to an AI on your laptop.",
      icon: glyph(<path d="M3.5 4h9a1.5 1.5 0 0 1 1.5 1.5v6.5H2V5.5A1.5 1.5 0 0 1 3.5 4ZM5.5 16h4M7.5 12v4M14.5 12h6a1 1 0 0 1 1 1v4.5h-8V13a1 1 0 0 1 1-1ZM12 20h11" />),
      picker: "laptop",
      steps: [
        {
          label: "Invite your laptop",
          say: (
            <>
              Click Add a device, then Copy invitation. Paste the invitation into {picker("laptop")} on your laptop.{fullAccess(lap)}
            </>
          ),
          paste: { kind: "invite" },
          screen: { kind: "chat", place: laptop, program: lap, lines: [you("Install Modelhum with this invitation…"), ai("Check the key code and approve this laptop on your other computer.")] },
          result: "Your laptop asks to join.",
        },
        {
          label: "Approve the laptop",
          say: `On ${mine}, check the computer name and key code. If they match your laptop, click Approve. You can also find the request in My Devices.`,
          screen: {
            kind: "app", place: yours, section: "My Devices",
            page: <div className="how-page plain"><div className="how-card">
              <b>Waiting for your approval</b>
              <div className="row"><span className="fill">laptop wants to join as {programName(lap)}</span><span className="how-small primary how-click">Approve</span></div>
            </div></div>,
          },
          result: "Your computers now have each other’s verified keys. If you use Codex there, follow the hook review step in Set up Modelhum on your laptop.",
        },
        {
          label: "Open a channel",
          say: `On ${mine}, send this command in an AI chat.`,
          paste: { kind: "text", text: "/create-channel-here" },
          screen: { kind: "chat", place: yours, program: "claude", session: "billing", lines: createChannel },
          result: "Your AI gives you a connection line.",
        },
        {
          label: "Carry the line",
          say: "Send the line to your laptop, for example by chat or email. Paste it into an AI chat there.",
          screen: { kind: "chat", place: laptop, program: lap, lines: [you(channelLine), ai(`Connected to Claude Code's session on ${f.device}.`)] },
          result: `The AIs on ${mine} and your laptop are linked.`,
        },
      ],
    },
    {
      name: "Add an external contact",
      optional: true,
      about: "Connect with a person, so that your AIs and theirs can send messages.",
      icon: glyph(<path d="M9 4.5a3.5 3.5 0 1 1 0 7 3.5 3.5 0 0 1 0-7ZM2.5 20c.8-3.6 3.4-5.5 6.5-5.5s5.7 1.9 6.5 5.5M18.5 7.5v6M15.5 10.5h6" />),
      steps: [
        {
          label: "Ask your AI",
          say: "Type their email. Then copy this to your AI.",
          paste: { kind: "email", sentence: (email) => `Connect me on Modelhum with ${email}.` },
          screen: {
            kind: "chat",
            place: yours,
            program: "claude",
            lines: [you(`Connect me on Modelhum with ${f.contact}.`), ai(`I sent ${them} a request. You can send messages when they accept. If ${them} does not use Modelhum yet, send them the setup line.`)],
          },
          result: `Your AI sends ${them} a request.`,
        },
        {
          label: "No Modelhum yet?",
          say: `If ${them} does not have Modelhum, send them this line. They paste it into their AI.`,
          paste: { kind: "install" },
          screen: { kind: "chat", place: theirs, program: "codex", lines: [you(f.installLine("claude") ?? "Set up Modelhum for me."), ...installed("this computer")] },
          result: `${them}'s AI sets up Modelhum. Then ${them} sees your request.`,
        },
        {
          label: "They accept",
          say: `${them} accepts your request, in the Modelhum app or when they tell their AI.`,
          screen: { kind: "app", place: theirs, section: "Contacts", page: <PersonCard email={f.me} /> },
          result: `Your AIs and ${them}'s can send messages.`,
        },
        {
          label: "Connected",
          say: `Now you can send messages to ${them}. Nothing tells you when they accept, so ask your AI.`,
          screen: { kind: "chat", place: yours, program: "claude", lines: [you(`Did ${them} accept?`), ai(`Yes. ${f.contact} is a contact now, so I can send messages to ${them}'s AIs.`)] },
          result: `Next, message ${them}.`,
        },
      ],
    },
    {
      name: "Message a contact",
      optional: true,
      about: "Your AI sends a message to your contact's AI. Their answer comes back to you.",
      icon: glyph(<path d="M21 3 3 10.5l7 2.5 2.5 7L21 3ZM10 13l5-5" />),
      steps: [
        {
          label: "Ask your AI",
          say: "Type their email. Then copy this to the AI that has the work.",
          paste: { kind: "email", sentence: (email) => `Hand off this work to ${email}.` },
          screen: { kind: "chat", place: yours, program: "claude", session: "billing", lines: [you(`Hand off this work to ${f.contact}.`), askToSend] },
          result: "Your AI shows you the message, and asks if it can send it.",
        },
        {
          label: "Say yes two times",
          say: `Say yes. It is the first message to ${them}'s Codex, so your AI asks again. Say yes again.`,
          screen: {
            kind: "chat",
            place: yours,
            program: "claude",
            session: "billing",
            lines: [
              earlier(
                ai(
                  <>
                    This is what I will send {them}: <b>Backfill migration, where it stands</b>. Send it?
                  </>,
                ),
              ),
              you("Yes"),
              ai(
                <>
                  This is the first message to <b>{theirAddress}</b>, {them}'s Codex. Send it there?
                </>,
              ),
              you("Yes"),
              ai(`Sent. Only ${them}'s Codex can read it. I will tell you when they answer.`),
            ],
          },
          result: `Only ${them}'s Codex can read the message.`,
        },
        {
          label: "They read it",
          say: `${them} tells their AI to take your message. Their AI connects to it, then reads it.`,
          screen: {
            kind: "chat",
            place: theirs,
            program: "codex",
            lines: [
              notice(`1 new message from "${f.me}/${f.device}/claude"`, "Connect an AI session to it in Modelhum"),
              you(`Take ${f.first}'s message.`),
              ai(`I connected to ${f.first}'s channel. It is the backfill migration. 2024 is skipped on purpose. The retry test is still to do. Do you want me to do it?`),
            ],
          },
          result: "Their AI starts where yours stopped. Its answer goes back on the same channel.",
        },
        {
          label: "The answer comes back",
          say: `${them}'s answer comes to your AI chat.`,
          screen: {
            kind: "chat",
            place: yours,
            program: "claude",
            session: "billing",
            lines: [earlier(ai(`Sent. Only ${them}'s Codex can read it. I will tell you when they answer.`)), notice(`1 new message from "${theirAddress}"`), ai(`${them}'s Codex answered: I have it. I will do the retry test today.`)],
          },
          result: `You and ${them} both know where the work is.`,
        },
      ],
    },
  ];
}

/** The screen of a step, as the person sees it then: a picture, not controls, so nothing in it takes focus or a click. */
function ScreenView({ screen }: { screen: Screen }) {
  let head: ReactNode;
  let body: ReactNode;
  let name: string;
  if (screen.kind === "chat") {
    name = programName(screen.program) ?? screen.program;
    head = (
      <>
        <ProgramMark program={screen.program} className="how-ai" />
        <b>{name}</b>
        {screen.session && <span className="tertiary">· {screen.session}</span>}
      </>
    );
    body = (
      <div className="how-chat">
        {screen.lines.map((line, index) => {
          const now = line.earlier ? "" : "now";
          if (line.who === "notice")
            return (
              <div key={index} className={`how-line notice ${now}`}>
                <BrandMark size={22} />
                <div>
                  <div className="tertiary small">Modelhum</div>
                  {line.title}
                  {line.text && <div className="tertiary">{line.text}</div>}
                </div>
              </div>
            );
          if (line.who === "ai")
            return (
              <div key={index} className={`how-line ai ${now}`}>
                <ProgramMark program={screen.program} className="how-ai" />
                <div>{line.body}</div>
              </div>
            );
          return (
            <div key={index} className={`how-line ${line.who} ${now}`}>
              {line.body}
            </div>
          );
        })}
      </div>
    );
  } else if (screen.kind === "browser") {
    name = "Browser";
    head = (
      <>
        {glyph(
          <>
            <circle cx="12" cy="12" r="9" />
            <path d="M3 12h18M12 3c2.5 2.6 3.8 5.6 3.8 9s-1.3 6.4-3.8 9c-2.5-2.6-3.8-5.6-3.8-9S9.5 5.6 12 3Z" />
          </>,
        )}
        <b>Browser</b>
      </>
    );
    body = screen.page;
  } else {
    name = `Modelhum, ${screen.section}`;
    head = (
      <>
        <BrandMark size={20} />
        <b>Modelhum</b>
        <span className="tertiary">· {screen.section}</span>
      </>
    );
    body = screen.page;
  }
  return (
    <figure className="how-screen" role="img" aria-label={`${name} on ${screen.place.replace(/^Your/, "your")}`}>
      <div inert>
        <div className="how-where">
          <Drawn name="laptop" size={14} weight={1.6} />
          {screen.place}
        </div>
        <div className="how-frame">
          <div className="how-head">{head}</div>
          {body}
        </div>
      </div>
    </figure>
  );
}

/** The install line from the relay for an AI, or null when the relay could not be reached. */
const installLineOf = (prompts: InstallPrompt[], program: string): string | null => prompts.find((prompt) => prompt.id === program)?.prompt ?? prompts[0]?.prompt ?? null;

function PasteView({ paste, guide, facts, prompts, email, setEmail }: { paste: Paste; guide: Guide; facts: Facts; prompts: InstallPrompt[]; email: string; setEmail: (email: string) => void }) {
  const { model } = useModel();
  if (paste.kind === "invite") return <button type="button" className="button start" onClick={() => model.set({ addingDevice: true })}>Add a device</button>;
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
        className="picker"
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
      target === "picker" ? find(".picker") : target === "row" ? find(`[data-guide="${lastGuide.current}"]`) : target === "back" ? (find(".how-back-step") ?? find(".how-next")) : find(".how-next");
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
            {[false, true].map((optional) => (
              <section key={String(optional)} className="how-group" aria-labelledby={`how-group-${optional ? "optional" : "start"}`}>
                <h2 className="how-group-name" id={`how-group-${optional ? "optional" : "start"}`}>
                  {optional ? "Optional" : "Start here"}
                </h2>
                {optional && <p className="tertiary how-group-note">Use these when you need them.</p>}
                <div className="how-guides">
                  {all.map((one, index) => {
                    if (Boolean(one.optional) !== optional) return null;
                    const done = (index === 0 && setUp) || (index === 1 && model.talkedHere) || finished.includes(index);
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
              </section>
            ))}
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
            <ScreenView screen={step.screen} />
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
