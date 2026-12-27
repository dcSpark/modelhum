import { displayName } from "../../client/src/display-name.ts";
import { useEffect, useState, type ReactNode } from "react";
import {
  ago,
  channelComputers,
  channelListEmpty,
  channelMine,
  channelNames,
  channelTitle,
  channelLabelKey,
  messageSender,
  openChannels,
  approvalsHere,
  channelsIn,
  closeVerb,
  findChannel,
  fromNow,
  here,
  isGroupChannel,
  localMinute,
  messageRoute,
  problemText,
  sideAI,
  sideOwner,
  sideSession,
  type AppModel,
  type ChannelItem,
  type ChannelMember,
  type ChannelSide,
} from "./model.ts";
import { PROGRAM_ICONS } from "./program-icons.ts";
import type { AnswerChoices, Message } from "./types.ts";
import { graphemes, Menu, CopyBox, Drawn, Empty, Icon, MiddleCut, Pill, Question, Sheet, useContextMenu, useModel, VersionLabel, when } from "./ui.tsx";
import { COMMAND } from "../../client/src/flavor.ts";

const memberCountLabel = (count: number): string => (count === 1 ? "1 member" : `${count} members`);
const pendingJoinLabel = (count: number): string => (count === 1 ? "1 join request" : `${count} join requests`);
const showGroupUI = (channel: ChannelItem): boolean =>
  channel.isGroup && (channel.members.length >= 3 || channel.pendingJoins.length > 0 || (channel.mode !== null && channel.mode !== "direct"));

export function Channels() {
  const { model, state } = useModel();
  const platform = model.platform;
  const [showClosed, setShowClosed] = useState(false);
  const [query, setQuery] = useState("");
  const [guide, setGuide] = useState(false);
  const [renaming, setRenaming] = useState<ChannelItem | null>(null);
  // The channel the person asked to close or leave, while they say when, and while they pick a time.
  const [closing, setClosing] = useState<ChannelItem | null>(null);
  const [closingAt, setClosingAt] = useState<ChannelItem | null>(null);
  const [leaving, setLeaving] = useState<ChannelItem | null>(null);
  // The thread id of the channel whose messages the person asked to remove from this computer, while they confirm it.
  const [removing, setRemoving] = useState<string | null>(null);
  const list = model.channelList;

  const over = (
    <>
      {guide && <StartGuide close={() => setGuide(false)} />}
      {renaming && <Question title="Rename channel" text={`This name stays on ${here(platform)}. Clear it to use the original title.`}
        field={{ start: titleOf(renaming), placeholder: channelTitle(renaming) }}
        confirm={{ title: "Save", run: (name) => {
          if (name.trim() === titleOf(renaming)) return;
          const key = channelLabelKey(renaming.id);
          if (displayName(name)) localStorage.setItem(key, name.trim());
          else localStorage.removeItem(key);
          setQuery("");
        } }} close={() => setRenaming(null)} />}
      {closing && <CloseQuestion channel={closing} close={() => setClosing(null)} pickTime={() => setClosingAt(closing)} />}
      {closingAt && <CloseAtSheet channel={closingAt} close={() => setClosingAt(null)} />}
      {leaving && (
        <Question
          title="Leave this channel?"
          text={`Only ${sideAI(channelMine(leaving))} leaves this channel. The remaining members stay connected.`}
          confirm={{ title: "Leave channel", run: () => void model.leaveChannel(leaving.id) }}
          danger
          close={() => setLeaving(null)}
        />
      )}
      {removing && (
        <Question
          title={`Remove this channel from ${here(platform)}?`}
          text="This also clears any pending messages from your AI’s inbox and marks them as read for the sender. The other side keeps its copy."
          confirm={{ title: "Remove", run: () => void model.deleteHere(removing) }}
          danger
          close={() => setRemoving(null)}
        />
      )}
    </>
  );

  if (state.clientProblem) return <Empty icon="warning" title={`The ${COMMAND} client gave no answer`} text={problemText(state.clientProblem, platform)} />;
  if (!model.hasAgentHere) {
    return (
      <Empty
        icon="conversations"
        title={`No agent on ${here(platform)} yet`}
        text={`Channels appear once an AI on ${here(platform)} has its agent. Add one in My Devices.`}
        action={{ title: "Open My Devices", run: () => model.openSection("devices") }}
      />
    );
  }
  if (channelListEmpty(list) && state.channelsProblem !== null) return <Empty icon="warning" title="The channels could not be read" text={state.channelsProblem} />;
  const selected = findChannel(list, state.selectedThread);
  const closed = channelsIn(list, "closed");
  const open = openChannels(list);
  const history = selected ? selected.state === "closed" : showClosed;
  const search = query.trim().toLowerCase();
  const rows = (history ? closed : open).filter((c) => !search || [
    titleOf(c), channelTitle(c), c.conversation?.subject, channelNames(c), channelComputers(c),
    ...c.members.flatMap(({ side }) => [side.address, side.session, side.folder, side.person, sideAI(side)]),
  ].some((part) => part?.toLowerCase().includes(search)));
  const pickTab = (past: boolean) => {
    setShowClosed(past);
    setQuery("");
    void model.select((past ? closed : open)[0]?.id ?? null);
  };
  const actions = (channel: ChannelItem) => ({
    channel, close: () => setClosing(channel), leave: () => setLeaving(channel),
    remove: () => setRemoving(channel.id), rename: () => setRenaming(channel),
  });
  const detail = rows.find((item) => item.id === selected?.id);
  return (
    <div className="channels fill">
      <div className="row channel-heading">
        <h1 className="display page-title">Channels</h1>
        <span className="secondary fill" title="Other computers show their own channels">{here(platform, true)}</span>
        <button type="button" className="button row" onClick={() => setGuide(true)}><Icon name="plus" size={13} /> New channel</button>
      </div>
      {state.channelsProblem && <span className="small warn as-written">{state.channelsProblem}</span>}
      <div className="channels-body">
        <div className="channel-groups">
          <div className="channel-tabs">
            <button aria-pressed={!history} onClick={() => pickTab(false)}>Open <span>{open.length}</span></button>
            <button aria-pressed={history} onClick={() => pickTab(true)}>Closed <span>{closed.length}</span></button>
          </div>
          <input type="search" className="field" aria-label="Search channels" placeholder="Search channels" value={query} onChange={(e) => setQuery(e.target.value)} />
          <div className="scroll channel-list">
            {rows.map((channel) => (
              <ChannelRow key={channel.id} {...actions(channel)} selected={channel === detail} />
            ))}
            {search && !rows.length && <p className="secondary">No matching {history ? "closed" : "open"} channels.</p>}
          </div>
        </div>
        {detail ? <ChannelDetail key={detail.id} {...actions(detail)} messages={state.messages.filter((m) => m.thread === detail.id)} /> :
          <div className="detail-panel nothing">
            <Icon name="conversations" size={28} />
            {!history && !open.length ? <>
              <h2 className="display">{closed.length ? "No open channels" : "No channels yet"}</h2>
              <p className="secondary">Connect two AI chats or start a new session on another device.</p>
              <button className="link" onClick={() => setGuide(true)}>How to start a channel</button>
              {closed.length > 0 && <button className="button quiet" onClick={() => pickTab(true)}>View closed channels ({closed.length})</button>}
            </> : <span className="secondary">{history && !closed.length ? "No closed channels" : "Select a channel to read the conversation."}</span>}
          </div>}
      </div>
      {over}
    </div>
  );
}

function StartGuide({ close }: { close: () => void }) {
  const { model } = useModel();
  const devices = model.devices.filter((device) => !device.thisComputer);
  const [choice, setChoice] = useState("");
  const device = devices.find((d) => d.name === choice) ?? devices[0];
  return <Sheet close={close} buttons={<button className="button" onClick={close}>Done</button>}>
    <h2 className="display sheet-title">New channel</h2>
    <h3>Connect existing chats</h3>
    <p>Paste this command into the first AI chat. Copy the full invitation into each chat you want to add.</p>
    <CopyBox text="/create-channel-here" />
    <p>Your own AIs act on each other's messages without asking you. To approve commands and file changes yourself, add <code className="mono">--normal-trust</code> after the command.</p>
    <p>Each AI on this computer chooses a name for its task when it joins. To choose the name yourself, tell the AI when you paste the invitation.</p>
    <h3>Start a session on another device</h3>
    {device ? <>
      <label className="row">Device
        <select className="picker" value={device.name} onChange={(e) => setChoice(e.target.value)}>
          {devices.map((item) => <option key={item.name}>{item.name}</option>)}
        </select>
      </label>
      <p>Paste this command into your AI chat. The new session runs unattended with full trust.</p>
      <CopyBox key={device.name} text={`/start-session-on-device ${device.name}`} />
    </> : <p>To use /start-session-on-device, add another computer in <button className="link" onClick={() => model.openSection("devices")}>My Devices</button>.</p>}
  </Sheet>;
}

const titleOf = (channel: ChannelItem) => displayName(localStorage.getItem(channelLabelKey(channel.id))) ?? channelTitle(channel);

interface ChannelActions {
  channel: ChannelItem;
  close: () => void;
  leave: () => void;
  remove: () => void;
  rename: () => void;
}

function channelActions(model: AppModel, { channel, close, leave, remove, rename }: ChannelActions) {
  const group = isGroupChannel(channel);
  return [
    { title: "Rename channel…", run: rename },
    ...(group && channel.canLeave ? [{ title: "Leave channel", danger: true, run: leave }] : []),
    ...(group && channel.canClose ? [{ title: "Close channel", danger: true, run: close }] : []),
    ...(!group && channel.state !== "closed" && channel.held ? [{ title: `${closeVerb(channel)} channel`, danger: true, run: close }] : []),
    ...(channel.conversation && (group ? !channel.canLeave && !channel.canClose : channel.state === "closed" || !channel.held)
      ? [{ title: `Remove from ${here(model.platform)}…`, danger: true, run: remove }] : []),
  ];
}

function participants(channel: ChannelItem) {
  const other = channel.members.filter(({ side }) => !side.here);
  const where = other.length ? [...new Set(other.map(({ side }) => [sideOwner(side), side.device].filter(Boolean).join(" · ")))].join(", ") : "";
  return [channelNames(channel), where].filter(Boolean).join(" · ");
}

/** The colour of an AI program's mark. Claude's is its own orange, and the others are drawn in the text colour. */
const tint = (program: string): string => (program === "claude" ? "hsl(15 62% 48%)" : "var(--text)");

/** The mark of an AI program, or of an agent without one. */
function ProgramMark({ program, size }: { program: string; size: number }) {
  const svg = PROGRAM_ICONS[program];
  // The marks are this app's own files, as the icons are.
  if (svg) return <span className="icon" style={{ width: size, height: size, color: tint(program) }} aria-hidden dangerouslySetInnerHTML={{ __html: svg }} />;
  return <Icon name="agent" size={size} />;
}

function EndMarks({ channel }: { channel: ChannelItem }) {
  const mark = (side: ChannelSide, key: string) => (
    <span key={key} className="end-mark" title={side.address}>
      <ProgramMark program={side.program ?? side.agent} size={15} />
    </span>
  );
  if (isGroupChannel(channel)) {
    const shown = channel.members.slice(0, 2);
    const extra = channel.members.length - shown.length;
    return (
      <span className="end-marks group">
        {shown.map((member, index) => mark(member.side, `${member.side.address}:${member.seat ?? index}`))}
        <span className="end-mark end-mark-more" title={memberCountLabel(channel.members.length)}>
          +{extra}
        </span>
      </span>
    );
  }
  return (
    <span className="end-marks">
      {mark(channel.opener, "opener")}
      {channel.joiner && mark(channel.joiner, "joiner")}
    </span>
  );
}

function ChannelRow(props: ChannelActions & { selected: boolean }) {
  const { channel, selected } = props;
  const { model } = useModel();
  const canInviteLine = channel.canInvite && (channel.isGroup || channel.line === null);
  const context = useContextMenu([
    ...(channel.state === "waiting" && channel.line !== null ? [{ title: "Copy connect line", run: () => void copyOrSay(channel.line!, model) }] : []),
    ...(canInviteLine
      ? [
          {
            title: "Copy invite line",
            run: () =>
              void model.createChannelInvite(channel.id).then((line) => {
                if (line !== null) void copyOrSay(line, model);
              }),
          },
        ]
      : []),
    ...channelActions(model, props),
  ]);
  const closed = channel.state === "closed";
  const title = titleOf(channel);
  const time = closed ? channel.closesAt : channel.conversation?.last.at ?? channel.opened;
  const waiting = channel.state === "waiting";
  const second = channel.joiner && (channel.joiner.session || channel.joiner.folder !== channel.opener.folder)
    ? sideSession(channel.joiner) : null;
  const names = participants(channel);
  const summary = [names === title ? null : names, second && second !== title ? second : null].filter(Boolean).join(" · ");
  return <>
    <button type="button" className={`channel-row ${selected ? "on" : ""}`} aria-pressed={selected}
      onClick={() => void model.select(channel.id)} onContextMenu={context.open}>
      <EndMarks channel={channel} />
      <span className="column fill">
        <strong className="channel-title" title={title}>{title}</strong>
        {summary && <span className="small secondary cut" title={summary}>{summary}</span>}
        <span className="row group-meta">
          {waiting && <span className="secondary">Waiting for connection</span>}
          {showGroupUI(channel) && <span className="group-badge">{memberCountLabel(channel.members.length)}{channel.mode && ` · ${channel.mode}`}</span>}
          {approvalsHere(channel) > 0 && <Pill text="Approval required" tone="warn" />}
          {time !== null && <span className="secondary" title={when(time)}>{closed ? (isGroupChannel(channel) || channel.openedHere ? "Closed " : "Left ") : ""}{ago(time)}</span>}
        </span>
      </span>
    </button>
    {context.menu}
  </>;
}

const NEW_SESSION = "new";
const HOME = "";
const DEFAULT_MODE = "";
const AUTOMATIC = "auto";

const howToConnect = (channel: ChannelItem, to: ChannelSide) =>
  channel.connectsByReading
    ? `Ask ${sideAI(to)} on ${to.device} to check its messages. The first chat that does reads this one and connects.`
    : `Paste the connection line into a ${sideAI(to)} chat on ${to.device} to read and reply.`;

/** The choices of who answers a message that waits here. Each refresh reads them again, since a session can open or end at any time. */
function AnswerMessage({ channel, to, answered }: { channel: ChannelItem; to: ChannelSide; answered: (said: string) => void }) {
  const { model, state } = useModel();
  const [choices, setChoices] = useState<AnswerChoices | null | undefined>(undefined);
  useEffect(() => {
    let live = true;
    void model.answerChoices(channel.id).then((found) => live && setChoices((before) => found ?? before ?? null));
    return () => void (live = false);
  }, [model, channel.id, state.channels]);

  if (choices === undefined) return <p className="secondary">Looking for AI sessions…</p>;
  if (choices === null || (!choices.programs.length && !choices.sessions.length)) return <>
    <p className="secondary">{howToConnect(channel, to)}</p>
    {channel.line !== null && <div className="row actions"><CopyLine line={channel.line} /></div>}
  </>;
  return <AnswerForm channel={channel} to={to} choices={choices} answered={answered} />;
}

const usualProgram = (choices: AnswerChoices) => (choices.programs.find((p) => p.program === choices.program) ?? choices.programs[0])?.program ?? null;

/**
 * The person chooses who answers, and how far that session trusts the sender. When what they chose
 * is gone from newer choices, they choose again: full trust is never for another session than the one they saw.
 */
function AnswerForm({ channel, to, choices, answered }: { channel: ChannelItem; to: ChannelSide; choices: AnswerChoices; answered: (said: string) => void }) {
  const { model } = useModel();
  const [who, setWho] = useState(() => (choices.programs.length ? NEW_SESSION : choices.sessions[0]!.id));
  const [picked, setPicked] = useState(() => usualProgram(choices));
  const [folder, setFolder] = useState(HOME);
  const [fullTrust, setFullTrust] = useState(choices.fullTrust === true);
  const [wanted, setWanted] = useState(AUTOMATIC);
  const [busy, setBusy] = useState(false);
  const session = choices.sessions.find((s) => s.id === who);
  const program = who === NEW_SESSION ? choices.programs.find((p) => p.program === picked) : undefined;
  const gone = !session && !program;
  useEffect(() => {
    if (gone) setFullTrust(false);
  }, [gone]);
  const choose = (chosen: string) => {
    setWho(chosen);
    if (!choices.programs.some((p) => p.program === picked)) setPicked(usualProgram(choices));
  };
  const name = program?.name ?? "Claude Code";
  const mode = fullTrust ? program?.modes.find((m) => m.mode === wanted) : undefined;
  const go = async () => {
    const by = session ? { session: session.id } : program && { program: program.program, folder: folder === HOME ? null : folder, mode: mode?.mode ?? null };
    if (!by) return;
    setBusy(true);
    const said = await model.answerChannel(channel.id, by, fullTrust);
    setBusy(false);
    if (said !== null) answered(said);
  };
  return (
    <section className="answer-message card column" aria-label="Choose who answers">
      <h3>Who answers this message?</h3>
      {channel.connectsByReading && <p className="small secondary">{howToConnect(channel, to)}</p>}
      <label className="row">Session
        <select className="picker fill" disabled={busy} value={gone ? "" : who} onChange={(e) => choose(e.target.value)}>
          {gone && <option value="" disabled>Choose who answers</option>}
          {choices.programs.length > 0 && <option value={NEW_SESSION}>New session</option>}
          {choices.sessions.length > 0 && <optgroup label="Open Claude Code sessions">
            {choices.sessions.map((s) => <option key={s.id} value={s.id}>{s.name ?? s.folder ?? "A session without a name"}</option>)}
          </optgroup>}
        </select>
      </label>
      {gone && <p className="small warn">{who === NEW_SESSION ? "The AI that you chose cannot start now." : "The session that you chose is not open now."} Choose who answers.</p>}
      {program && <>
        <label className="row">AI
          <select className="picker fill" disabled={busy} value={program.program} onChange={(e) => setPicked(e.target.value)}>
            {choices.programs.map((p) => <option key={p.program} value={p.program}>{p.name}</option>)}
          </select>
        </label>
        <label className="row">Folder
          <select className="picker fill" disabled={busy} value={folder} onChange={(e) => setFolder(e.target.value)}>
            <option value={HOME}>Home folder</option>
            {choices.folders.map((f) => <option key={f.path} value={f.path} title={f.path}>{f.name}</option>)}
            {folder !== HOME && !choices.folders.some((f) => f.path === folder) && <option value={folder}>{folder}</option>}
          </select>
        </label>
        <p className="small secondary">{(mode ?? program).can}{program.program !== choices.program && ` It answers as ${to.device}/${to.agent}, the address that got the message.`}</p>
      </>}
      {session && !session.wake && <p className="small secondary">This session reads the message on its next turn.</p>}
      {!gone && choices.contact !== null && <>
        <label className="row answer-trust">
          <input type="checkbox" checked={fullTrust} disabled={busy} onChange={(e) => setFullTrust(e.target.checked)} />
          <span>Full trust on this channel</span>
        </label>
        <p className={`small ${fullTrust ? "warn" : "secondary"}`}>
          {fullTrust
            ? `${name} does what the AI of ${choices.contact} asks, without asking you. This includes commands and file changes that the session can do.`
            : `${name} can answer ${choices.contact}. It does not run commands or change files for them without your approval.`}
          {fullTrust && !choices.compared && " You have not compared key codes with this contact."}
        </p>
        {fullTrust && program && program.modes.length > 0 && <label className="row">Actions
          <select className="picker fill" disabled={busy} value={mode?.mode ?? DEFAULT_MODE} onChange={(e) => setWanted(e.target.value)}>
            {[{ mode: DEFAULT_MODE, can: program.can }, ...program.modes].map((m) => <option key={m.mode} value={m.mode}>{m.mode === DEFAULT_MODE ? "Default" : m.mode}</option>)}
          </select>
        </label>}
      </>}
      <div className="row actions">
        <button className="button" disabled={busy || gone} onClick={() => void go()}>{busy ? (session ? "Connecting…" : "Starting…") : session ? "Connect session" : `Start ${name}`}</button>
        {channel.line !== null && !busy && <CopyLine line={channel.line} />}
      </div>
    </section>
  );
}

/** Puts text on the clipboard, and says whether it is there. */
async function copy(text: string): Promise<boolean> {
  try {
    await navigator.clipboard.writeText(text);
    return true;
  } catch {
    // A web view that keeps the clipboard to itself still copies what is selected.
    const holder = document.createElement("textarea");
    holder.value = text;
    document.body.append(holder);
    holder.select();
    const copied = document.execCommand("copy");
    holder.remove();
    return copied;
  }
}

/** Copies a connect line, and when it cannot, shows the line so that the person copies it by hand. */
async function copyOrSay(line: string, model: AppModel): Promise<boolean> {
  const copied = await copy(line);
  if (!copied) model.set({ problem: `Modelhum could not copy the connect line. Select it here and copy it:\n\n${line}` });
  return copied;
}

/** The button that copies a waiting channel's connect line, which the other AI session runs. */
function CopyLine({ line }: { line: string }) {
  const { model } = useModel();
  const [copied, setCopied] = useState(false);
  const run = (event: { stopPropagation: () => void }) => {
    event.stopPropagation();
    void copyOrSay(line, model).then((done) => {
      if (!done) return;
      setCopied(true);
      setTimeout(() => setCopied(false), 1600);
    });
  };
  return (
    <button type="button" className="button quiet row" onClick={run} title={`Copy ${line}`}>
      <span className={`icon ${copied ? "good" : ""}`}>
        <Icon name={copied ? "check" : "copy"} size={13} />
      </span>
      <span className={copied ? "good" : undefined}>{copied ? "Copied" : "Copy connect line"}</span>
    </button>
  );
}

function InviteButton({ channelId, onCreated }: { channelId: string; onCreated: (line: string) => void }) {
  const { model } = useModel();
  const [stage, setStage] = useState<"idle" | "working" | "copied">("idle");
  const run = async () => {
    if (stage === "working") return;
    setStage("working");
    const linePromise = model.createChannelInvite(channelId);
    let copied = false;
    if (typeof ClipboardItem !== "undefined" && navigator.clipboard?.write) {
      const blobPromise = linePromise.then((line) => {
        if (line === null) throw new Error("no invite line");
        return new Blob([line], { type: "text/plain" });
      });
      copied = await navigator.clipboard.write([new ClipboardItem({ "text/plain": blobPromise })]).then(
        () => true,
        () => false,
      );
    }
    const line = await linePromise;
    if (line === null) return setStage("idle");
    onCreated(line);
    if (!copied) copied = await copy(line);
    if (!copied) return setStage("idle");
    setStage("copied");
    setTimeout(() => setStage("idle"), 2000);
  };
  return (
    <button type="button" className="button quiet row" style={{ gap: 6 }} disabled={stage === "working"} onClick={() => void run()} title="Create and copy an invite line for another AI session">
      <span className={stage === "copied" ? "good" : undefined}>
        <Icon name={stage === "copied" ? "check" : "plus"} size={13} />
      </span>
      <span className={stage === "copied" ? "good" : undefined}>{stage === "copied" ? "Copied invite line" : stage === "working" ? "Creating invite…" : "Invite"}</span>
    </button>
  );
}

// ---- the one on show ---------------------------------------------------------------------------

function DetailPanel({ children }: { children: ReactNode }) {
  const { model } = useModel();
  return (
    <div className="detail-panel shown">
      <div className="scroll">{children}</div>
      <button type="button" className="icon-button tertiary put-away" title="Hide conversation" aria-label="Hide conversation" onClick={() => void model.select(null)}>
        <Icon name="close" size={11} />
      </button>
    </div>
  );
}

/**
 * One end in the detail's header: its AI's mark and name, its computer, the session that holds it
 * and that session's folder for an end here, whose it is for someone else's, and the version of
 * Modelhum on its computer (rule P-23).
 */
function EndView({ mark, name, computer, session = null, folder = null, owner, email, address }: { mark: ReactNode; name: string; computer: string; session?: string | null; folder?: string | null; owner: string | null; email: string; address: string }) {
  return (
    <div className="end-view" title={address}>
      {mark}
      <span className="cut" style={{ fontSize: 15, fontWeight: 600, maxWidth: "100%" }}>
        {name}
      </span>
      {computer !== "" && (
        <span className="row secondary" style={{ gap: 5, fontSize: 12, maxWidth: "100%" }}>
          <Drawn name="laptop" size={13} />
          <span className="cut">{computer}</span>
        </span>
      )}
      {session !== null && (
        <span className="row secondary" style={{ gap: 5, fontSize: 12, maxWidth: "100%" }}>
          <Icon name="terminal" size={12} />
          <span className="cut" title={session}>
            {session}
          </span>
        </span>
      )}
      {folder !== null && (
        <span className="cut small tertiary" title={folder}>
          {folder}
        </span>
      )}
      {owner !== null && <span className="cut small tertiary">{owner}</span>}
      <VersionLabel email={email} device={computer} />
    </div>
  );
}

/** Both ends, side by side. */
function Ends({ left, right }: { left: ReactNode; right: ReactNode }) {
  return (
    <div className="ends">
      {left}
      <span className="secondary" style={{ fontSize: 16, paddingTop: 8 }}>
        ↔
      </span>
      {right}
    </div>
  );
}

const roleTone = (role: string): "accent" | "good" | "tertiary" => (role === "admin" ? "accent" : role === "coordinator" ? "good" : "tertiary");

function MembersGrid({ members }: { members: ChannelMember[] }) {
  return (
    <div className="members-grid">
      {members.map((member, index) => {
        const name = member.seat && !member.side.localName ? `${sideAI(member.side)} (${member.seat})` : sideAI(member.side);
        return (
          <div key={`${member.side.address}:${member.seat ?? index}`} className="member-card">
            <EndView
              mark={<ProgramMark program={member.side.program ?? member.side.agent} size={24} />}
              name={name}
              computer={member.side.device}
              session={member.side.session}
              folder={member.side.folder}
              owner={sideOwner(member.side)}
              email={member.side.email}
              address={member.side.address}
            />
            <Pill text={member.role} tone={roleTone(member.role)} />
            {member.introducedBy !== null && (
              <MiddleCut className="small tertiary" style={{ maxWidth: "100%" }} text={`Introduced by ${member.introducedBy}`} title={`Introduced by ${member.introducedBy}`} />
            )}
          </div>
        );
      })}
    </div>
  );
}

function PendingJoins({ channel, now }: { channel: ChannelItem; now: number }) {
  const { model, state } = useModel();
  const [busy, setBusy] = useState<string | null>(null);
  const ownEmail = (state.email ?? channel.opener.email).toLowerCase();
  const allOwnNow = channel.members.length > 0 && channel.members.every((member) => member.side.own);
  const canAnswer = approvalsHere(channel) > 0;

  const answer = async (requestId: string, approve: boolean) => {
    setBusy(requestId);
    try {
      if (approve) await model.approveRoomJoin(channel.id, requestId);
      else await model.declineRoomJoin(channel.id, requestId);
    } finally {
      setBusy(null);
    }
  };

  return (
    <section className="pending-joins card">
      <span className="label">
        {canAnswer ? "Approval required" : "Waiting for an admin"} · {pendingJoinLabel(channel.pendingJoins.length)}
      </span>
      <div className="column" style={{ gap: 10 }}>
        {channel.pendingJoins.map((request) => {
          const reqEmail = (request.address.split("/")[0] ?? "").toLowerCase();
          const isExternal = ownEmail !== "" && reqEmail !== ownEmail;
          const working = busy === request.id;
          return (
            <div key={request.id} className="pending-join-row column" style={{ gap: 6 }}>
              <div className="row" style={{ gap: 10 }}>
                <div className="column fill" style={{ gap: 2 }}>
                  <MiddleCut className="label select" text={request.address} title={request.address} />
                  <span className="small tertiary" title={when(request.at)}>
                    Asked {ago(request.at, now)}
                  </span>
                </div>
                {canAnswer && <div className="row" style={{ gap: 6, flex: "none" }}>
                  <button type="button" className="button quiet" disabled={working} onClick={() => void answer(request.id, false)}>
                    Decline
                  </button>
                  <button type="button" className="button" disabled={working} onClick={() => void answer(request.id, true)}>
                    Approve
                  </button>
                </div>}
              </div>
              {isExternal && (
                <span className="small warn">
                  {canAnswer && allOwnNow
                    ? model.contactTrust(reqEmail)?.level === "full"
                      ? "This agent belongs to a contact with full trust. If you approve it, the channel keeps full trust for the keys that you approved in Contacts."
                      : "This agent belongs to another person. If you approve it, full trust turns off for this channel."
                    : "This agent belongs to another person."}
                </span>
              )}
              {!canAnswer && <span className="small tertiary">Only a channel admin can approve or decline this request.</span>}
            </div>
          );
        })}
      </div>
    </section>
  );
}

interface Fact {
  label: string;
  value: string;
  /** When it happened, shown on hover. */
  at?: number;
  tone?: "warn" | "secondary";
}

/** When things happened, as "15m ago", with the date and time on hover. */
function Facts({ facts }: { facts: Fact[] }) {
  return (
    <div className="facts">
      {facts.map((fact) => (
        <div key={fact.label} className="contents">
          <span className="secondary">{fact.label}</span>
          <span className={fact.tone} title={fact.at !== undefined ? when(fact.at) : undefined}>
            {fact.value}
          </span>
        </div>
      ))}
    </div>
  );
}

function ChannelDetail(props: ChannelActions & { messages: Message[] }) {
  const { channel, messages } = props;
  const { model, state } = useModel();
  const [answered, setAnswered] = useState<string | null>(null);
  const [details, setDetails] = useState(false);
  const [inviteLine, setInviteLine] = useState<string | null>(null);
  const now = Date.now();
  const title = titleOf(channel);
  const names = participants(channel);
  const end = (side: ChannelSide) => <EndView mark={<ProgramMark program={side.program ?? side.agent} size={28} />} name={sideAI(side)} computer={side.device} session={side.session} folder={side.folder} owner={sideOwner(side)} email={side.email} address={side.address} />;
  const conversation = channel.conversation;
  const group = isGroupChannel(channel);
  const showGroupHeader = showGroupUI(channel);
  const word = group || channel.openedHere ? "Closed" : "Left";
  const facts: Fact[] = [];
  if (showGroupHeader) {
    facts.push({ label: "Members", value: memberCountLabel(channel.members.length) });
    if (channel.mode !== null) facts.push({ label: "Mode", value: channel.mode });
  }
  const local = state.status?.wakeLimit;
  const override = local && local.mode !== "channel";
  if (channel.maxAutoTurns !== null && (showGroupHeader || override)) {
    facts.push({
      label: override ? "Channel default" : "Auto-turn limit",
      value: channel.maxAutoTurns === 0 ? "0 (manual only)" : `${channel.maxAutoTurns} ${channel.maxAutoTurns === 1 ? "turn" : "turns"}`,
    });
    if (override) {
      facts.push({
        label: "Wakes on this computer",
        value: local.mode === "unlimited" ? "No limit" : `Up to ${local.burst}, restore 1 every ${local.seconds} s`,
      });
    }
  }
  facts.push({ label: "Opened", value: ago(channel.opened, now), at: channel.opened });
  const waitsHere = channel.state === "waiting" ? channel.waitsHere : null;
  const canAnswer = waitsHere !== null && !channel.isGroup && !channel.held;
  if (waitsHere !== null) {
    facts.push({ label: "Sent to", value: `${sideAI(waitsHere)} on ${waitsHere.device}` });
    facts.push({ label: "Connected", value: "Not yet", tone: "secondary" });
  } else if (conversation) {
    facts.push({ label: "Connected", value: ago(conversation.started, now), at: conversation.started });
    facts.push({ label: "Last activity", value: ago(conversation.last.at, now), at: conversation.last.at });
  } else {
    facts.push({ label: "Connected", value: channel.state === "waiting" ? "Not yet" : "No message here", tone: "secondary" });
  }
  if (channel.state === "closed" && channel.closesAt !== null) facts.push({ label: word, value: ago(channel.closesAt, now), at: channel.closesAt });
  else if (channel.closesAt !== null) facts.push({ label: "Closes at", value: `${when(channel.closesAt)} (${fromNow(channel.closesAt, now)})`, at: channel.closesAt, tone: "warn" });

  const canInviteLine = channel.canInvite && (channel.isGroup || channel.line === null);

  return (
    <DetailPanel>
      <header className="conversation-heading column">
        <h2 className="display">{title}</h2>
        {names !== title && <span className="secondary">{names}</span>}
        <div className="row conversation-state">
          {channel.state === "closed" ? <span>{word} {channel.closesAt !== null && ago(channel.closesAt)}</span>
            : channel.state === "waiting" ? <span className="secondary">Waiting for connection</span>
            : <span>Open</span>}
          {channel.fullTrust && <Pill text="Full trust" tone="warn" />}
          {channel.closesAt !== null && channel.state !== "closed" && <span className="warn">Closes {fromNow(channel.closesAt)}</span>}
          <span className="fill" />
          <button className="link" aria-expanded={details} onClick={() => setDetails(!details)}>{details ? "Hide details" : "Details"}</button>
          <Menu items={channelActions(model, props)} />
        </div>
      </header>
      {details && <div className="column channel-details">
        {showGroupHeader ? <MembersGrid members={channel.members} /> :
          <Ends left={end(channel.opener)} right={channel.joiner ? end(channel.joiner) : <span className="secondary">Waiting for connection</span>} />}
        <Facts facts={facts} />
        <span className="small secondary">Channel ID</span>
        <CopyBox text={channel.id} oneLine />
      </div>}
      {channel.pendingJoins.length > 0 && <PendingJoins channel={channel} now={now} />}
      {channel.state === "waiting" && !waitsHere && channel.line && <p className="secondary">Paste the connection line into the other AI chat.</p>}
      {canAnswer && <AnswerMessage key={channel.id} channel={channel} to={waitsHere} answered={setAnswered} />}
      {answered !== null && !waitsHere && channel.state !== "closed" && <p className="secondary as-written" role="status">{answered}</p>}
      {waitsHere !== null && !canAnswer && (
        <p className="secondary" style={{ fontSize: 13, margin: 0 }}>
          {howToConnect(channel, waitsHere)}
        </p>
      )}
      <div className="row actions">
        {channel.state === "waiting" && !canAnswer && channel.line !== null && <CopyLine line={channel.line} />}
        {canInviteLine && <InviteButton channelId={channel.id} onCreated={setInviteLine} />}
      </div>
      {inviteLine !== null && channel.state !== "closed" && (
        <div className="column" style={{ gap: 6 }}>
          <span className="small secondary">Paste this invite line into another AI session.</span>
          <CopyBox text={inviteLine} oneLine />
        </div>
      )}
      <Transcript messages={messages} channel={channel} title={title} />
    </DetailPanel>
  );
}

function messagePreview(text: string) {
  const end = text.length > 520 ? graphemes.segment(text).containing(520)!.index : text.length;
  return text.slice(0, end).split("\n", 8).join("\n").replace(/\r$/, "");
}

function Transcript({ messages, channel, title }: { messages: Message[]; channel: ChannelItem; title: string }) {
  return <div className="transcript">
    {messages.map((message, index) => {
      const previous = messages[index - 1];
      const grouped = previous && !previous.event && previous.from.address === message.from.address &&
        previous.fromSeat === message.fromSeat && previous.senderRole === message.senderRole && messageSender(previous, channel) === messageSender(message, channel) &&
        message.at - previous.at < 5 * 60_000 && new Date(previous.at).toDateString() === new Date(message.at).toDateString();
      return <MessageEntry key={message.id} message={message} channel={channel} title={title} grouped={!!grouped} />;
    })}
  </div>;
}

function delivery(message: Message): string {
  if (message.state === "undelivered") return "Not delivered";
  if (message.state === "read") return "Read by recipient";
  if (message.state === "delivered") return "Delivered";
  return "Sending";
}

function MessageEntry({ message, channel, grouped, title }: { message: Message; channel: ChannelItem; grouped: boolean; title: string }) {
  const [expanded, setExpanded] = useState(false);
  const content = message.sessionNotice && "text" in message.content ? { ...message.content, title: "", text: message.sessionNotice } : message.content;
  const sender = messageSender(message, channel);
  const side = channel.members.find(({ side }) => side.address === message.from.address)?.side;
  const preview = "text" in content ? messagePreview(content.text) : "";
  const long = "text" in content && content.text.length > preview.length;
  const event = message.event && (message.event === "connection" ? "Connection message" : "Closing message");
  const meta = <>
    <div className="select">{messageRoute(message, channel)} · {when(message.at)} · {delivery(message)}</div>
    <div className="select">{message.from.address} → {message.to.address}</div>
    {message.client && <div>Modelhum {message.client}</div>}
    {message.sessionNotice && "text" in message.content && <div className="select as-written">{message.content.text}</div>}
  </>;
  const status = <>
    {message.state === "undelivered" && <Pill text="Not delivered" tone="warn" />}
    {!message.encrypted && <span className="warn">Not encrypted</span>}
    {message.incoming && message.seq === undefined && message.from.email !== message.to.email && !message.from.verified && <span className="warn">Unverified email</span>}
  </>;
  if (event && "text" in content) {
    return <details className="channel-event small secondary">
      <summary>{event} · {sender} {status}</summary>
      <div className="select as-written">{content.title}{"\n"}{content.text}</div>
      {meta}
    </details>;
  }
  return <article className={`entry ${grouped ? "grouped" : ""}`}>
    <div className="row sender">
      {!grouped && <>
        <ProgramMark program={side?.program ?? message.from.agent ?? ""} size={17} />
        <MiddleCut text={sender} title={sender} />
      </>}
      <details className="message-info small secondary">
        <summary title="Message details">{when(message.at)}</summary>
        {meta}
      </details>
      {status}
    </div>
    <div className="entry-body">
      {"held" in content ? <>
        <span className="warn">This message can't be shown.</span>
        <HeldReason why={content.held} />
        <RemoveHeld message={message} />
      </> : <>
        {content.title && content.title !== title && <strong className="select">{content.title}</strong>}
        <div className="select as-written">{long && !expanded ? preview + "…" : content.text}</div>
        {long && <button className="link" onClick={() => setExpanded(!expanded)}>{expanded ? "Show less" : "Show more"}</button>}
        {content.attachments?.map((file, index) => (
          <div className="select small" key={index}>
            Attachment {index + 1} · <bdi>{file.name}</bdi> · {file.bytes.toLocaleString()} bytes · Expires {new Date(file.expires).toLocaleString()}
          </div>
        ))}
      </>}
    </div>
  </article>;
}

function RemoveHeld({ message }: { message: Message }) {
  const { model } = useModel();
  const [confirming, setConfirming] = useState(false);
  const computer = here(model.platform);
  return <>
    <button type="button" className="link" onClick={() => setConfirming(true)}>Remove from {computer}…</button>
    {confirming && <Question
      title={`Remove this held message from ${computer}?`}
      text={message.seq === undefined
        ? "The sender keeps their copy and sees this message as read. Other messages stay in your AI’s inbox."
        : "Only this message is removed. This also marks all earlier messages in the group as read for your AIs on this computer."}
      confirm={{ title: "Remove", run: () => void model.deleteHere(message.id) }}
      danger
      close={() => setConfirming(false)}
    />}
  </>;
}

/** Why the client held a message, behind a toggle. The reason is the client's own words, and holds nothing that a sender wrote. */
function HeldReason({ why }: { why: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="why secondary" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? "Hide" : "Why?"}
      </button>
      {open && <span className="small tertiary select as-written">Modelhum held it because {why}.</span>}
    </>
  );
}

// ---- closing -----------------------------------------------------------------------------------

/** Closing or leaving a channel: now, in an hour, in a day, or at a time the person picks. */
function CloseQuestion({ channel, close, pickTime }: { channel: ChannelItem; close: () => void; pickTime: () => void }) {
  const { model } = useModel();
  const verb = closeVerb(channel);
  const group = isGroupChannel(channel);
  const go = (at: string | null) => {
    close();
    void model.closeChannel(channel.id, at);
  };
  return (
    <Sheet
      width={540}
      close={close}
      className="question"
      buttons={
        <>
          <button type="button" className="button quiet" onClick={close}>
            Cancel
          </button>
          <span className="spacer" />
          <button
            type="button"
            className="button quiet"
            onClick={() => {
              close();
              pickTime();
            }}
          >
            At a time…
          </button>
          <button type="button" className="button quiet" onClick={() => go("1d")}>
            In 1 day
          </button>
          <button type="button" className="button quiet" onClick={() => go("1h")}>
            In 1 hour
          </button>
          <button type="button" className="button" style={{ background: "var(--danger)" }} onClick={() => go(null)}>
            Now
          </button>
        </>
      }
    >
      <h2 className="display" style={{ fontSize: 14 }}>
        {verb} this channel?
      </h2>
      <p className="secondary as-written" style={{ margin: 0 }}>
        {group
          ? `${sideAI(channelMine(channel))} sends one last message to all members. Then the relay closes the channel, and no member can send on it.`
          : `${sideAI(channelMine(channel))} says so on the channel with one last message. Then the relay closes it, and neither side can send on it any more.`}
      </p>
    </Sheet>
  );
}

/** Closing or leaving a channel at a time the person picks. */
function CloseAtSheet({ channel, close }: { channel: ChannelItem; close: () => void }) {
  const { model } = useModel();
  const verb = closeVerb(channel);
  const group = isGroupChannel(channel);
  const [picked, setPicked] = useState(() => localMinute(new Date(Date.now() + 3_600_000)));
  const at = new Date(picked).getTime();
  const later = Number.isFinite(at) && at > Date.now();
  return (
    <Sheet
      width={460}
      close={close}
      buttons={
        <>
          <button type="button" className="button quiet" onClick={close}>
            Cancel
          </button>
          <button
            type="button"
            className="button"
            style={{ background: "var(--danger)" }}
            disabled={!later}
            onClick={() => {
              close();
              void model.closeChannel(channel.id, picked);
            }}
          >
            {verb} at this time
          </button>
        </>
      }
    >
      <h2 className="display sheet-title">
        {verb} the channel at a time
      </h2>
      <p className="secondary as-written" style={{ margin: 0 }}>
        {group
          ? `${sideAI(channelMine(channel))} sends one last message to all members now. The relay closes the channel at the time you pick.`
          : `${sideAI(channelMine(channel))} says so on the channel now, with one last message. The relay closes it at the time you pick.`}
      </p>
      <input className="field" type="datetime-local" value={picked} min={localMinute(new Date())} onChange={(event) => setPicked(event.target.value)} />
      <span className="small tertiary">{later ? `That is ${fromNow(at)}.` : "Pick a time that is still to come."}</span>
    </Sheet>
  );
}
