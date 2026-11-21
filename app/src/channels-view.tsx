// Channels: the channels between AI sessions that this computer's agents hold an end of, grouped
// by how they stand, and the conversations outside any channel. Handoff is no place to chat, so
// the screen is for what is connected, what waits, and what closes. The messages stay reachable
// as each channel's record of what happened on it.
//
// Everything a sender wrote is drawn as plain text. Nothing in a message is a link, a command,
// or markup to this app.

import { Fragment, useState, type ReactNode } from "react";
import {
  ago,
  channelComputers,
  channelListEmpty,
  channelMine,
  channelNames,
  channelSessions,
  channelsIn,
  closeVerb,
  findChannel,
  findOutside,
  fromNow,
  headline,
  here,
  isOwn,
  localMinute,
  messageCount,
  problemText,
  sideAI,
  sideName,
  sideOwner,
  type ChannelItem,
  type ChannelList,
  type ChannelSide,
  type AppModel,
} from "./model.ts";
import { PROGRAM_ICONS } from "./program-icons.ts";
import type { Conversation, Message, Side } from "./types.ts";
import { Drawn, Empty, Icon, MiddleCut, Pill, Question, Sheet, useContextMenu, useModel, VersionLabel, when } from "./ui.tsx";

/** What the person asked to remove from this computer, while they confirm it. */
interface Removal {
  /** The thread id of the closed channel's or the conversation's messages. */
  id: string;
  channel: boolean;
}

export function Channels() {
  const { model, state } = useModel();
  const platform = model.platform;
  const [showClosed, setShowClosed] = useState(false);
  // The channel the person asked to close or leave, while they say when, and while they pick a time.
  const [closing, setClosing] = useState<ChannelItem | null>(null);
  const [closingAt, setClosingAt] = useState<ChannelItem | null>(null);
  const [removing, setRemoving] = useState<Removal | null>(null);
  const list = model.channelList;

  const over = (
    <>
      {closing && <CloseQuestion channel={closing} close={() => setClosing(null)} pickTime={() => setClosingAt(closing)} />}
      {closingAt && <CloseAtSheet channel={closingAt} close={() => setClosingAt(null)} />}
      {removing && (
        <Question
          title={removing.channel ? `Remove this channel from ${here(platform)}?` : `Remove this conversation from ${here(platform)}?`}
          text="Unread messages in it are marked read. The other side keeps its copy."
          confirm={{ title: "Remove", run: () => void model.deleteHere(removing.id) }}
          danger
          close={() => setRemoving(null)}
        />
      )}
    </>
  );

  if (state.clientProblem) return <Empty icon="warning" title="The handoff client gave no answer" text={problemText(state.clientProblem, platform)} />;
  if (!model.hasAgentHere) {
    return (
      <Empty
        icon="conversations"
        title={`No agent on ${here(platform)} yet`}
        text={`Channels appear once an AI on ${here(platform)} has its agent. Add one in Devices.`}
        action={{ title: "Open Devices", run: () => model.set({ section: "devices" }) }}
      />
    );
  }
  if (channelListEmpty(list) && state.channelsProblem !== null) return <Empty icon="warning" title="The channels could not be read" text={state.channelsProblem} />;
  if (channelListEmpty(list)) {
    return <Empty icon="conversations" title="No channels yet" text="Run /create-channel-here in an AI session, and paste the line it gives into another session. The channel between them shows here." />;
  }

  // A closed channel on show keeps its group open.
  const closedOpen = showClosed || findChannel(list, state.selectedThread)?.state === "closed";
  return (
    <div className="channels fill">
      <div className="column" style={{ gap: 3 }}>
        <h1 className="display page-title">Channels</h1>
        {/* Only this computer holds the keys that open these messages, so the relay cannot show the rest. */}
        <span className="small tertiary">The channels of the AIs on {here(platform)}. Your other computers show their own.</span>
        {state.channelsProblem !== null && <span className="small warn as-written">{state.channelsProblem}</span>}
      </div>
      <div className="channels-body">
        <Groups list={list} closedOpen={closedOpen} toggleClosed={() => setShowClosed(!closedOpen)} close={setClosing} remove={setRemoving} />
        <Detail list={list} close={setClosing} remove={setRemoving} />
      </div>
      {over}
    </div>
  );
}

// ---- the list ----------------------------------------------------------------------------------

function Groups({ list, closedOpen, toggleClosed, close, remove }: { list: ChannelList; closedOpen: boolean; toggleClosed: () => void; close: (channel: ChannelItem) => void; remove: (removal: Removal) => void }) {
  const { state } = useModel();
  const closed = channelsIn(list, "closed");
  const titles = { active: "Active", waiting: "Waiting", idle: "Idle" } as const;
  return (
    <div className="channel-groups scroll">
      {(["active", "waiting", "idle"] as const).map((group) => {
        const items = channelsIn(list, group);
        if (items.length === 0) return null;
        return (
          <section key={group} className="channel-group">
            <GroupTitle title={titles[group]} count={items.length} />
            {items.map((channel) => (
              <ChannelRow key={channel.id} channel={channel} selected={channel.id === state.selectedThread} close={() => close(channel)} remove={() => remove({ id: channel.id, channel: true })} />
            ))}
          </section>
        );
      })}
      {closed.length > 0 && (
        <section className="channel-group">
          <button type="button" className="group-toggle" onClick={toggleClosed} title={closedOpen ? "Hide the closed channels" : "Show the closed channels"} aria-expanded={closedOpen}>
            <GroupTitle title="Closed" count={closed.length} open={closedOpen} />
          </button>
          {closedOpen &&
            closed.map((channel) => (
              <ChannelRow key={channel.id} channel={channel} selected={channel.id === state.selectedThread} close={() => close(channel)} remove={() => remove({ id: channel.id, channel: true })} />
            ))}
        </section>
      )}
      {list.outside.length > 0 && (
        <section className="channel-group">
          <GroupTitle title="Outside channels" />
          {list.outside.map((conversation) => (
            <OutsideRow key={conversation.id} conversation={conversation} selected={conversation.id === state.selectedThread} remove={() => remove({ id: conversation.id, channel: false })} />
          ))}
        </section>
      )}
    </div>
  );
}

/** "Active (2)": a group's name, and how many it has. */
function GroupTitle({ title, count, open }: { title: string; count?: number; open?: boolean }) {
  return (
    <span className="group-title row">
      <span className="display">{title}</span>
      {count !== undefined && <span className="display tertiary">({count})</span>}
      {open !== undefined && (
        <span className={`tertiary chevron ${open ? "open" : ""}`}>
          <Drawn name="chevron" size={12} weight={2.2} />
        </span>
      )}
    </span>
  );
}

/** The colour of an AI program's mark. Claude's is its own orange, and the others are drawn in the text colour. */
const tint = (program: string): string => (program === "claude" ? "hsl(15 63% 60%)" : "var(--text)");

/** The mark of an AI program, or of an agent without one. */
function ProgramMark({ program, size }: { program: string; size: number }) {
  const svg = PROGRAM_ICONS[program];
  // The marks are this app's own files, as the icons are.
  if (svg) return <span className="icon" style={{ width: size, height: size, color: tint(program) }} aria-hidden dangerouslySetInnerHTML={{ __html: svg }} />;
  return <Icon name="agent" size={size} />;
}

/** The marks of a channel's two AIs, the second over the edge of the first. */
function EndMarks({ first, second }: { first: ChannelSide; second: ChannelSide | null }) {
  const mark = (side: ChannelSide) => (
    <span className="end-mark" title={side.address}>
      <ProgramMark program={side.program ?? side.agent} size={15} />
    </span>
  );
  return (
    <span className="end-marks">
      {mark(first)}
      {second && mark(second)}
    </span>
  );
}

/** A channel in the list: its two ends and their computers, and how it stands, in a few words. */
function ChannelRow({ channel, selected, close, remove }: { channel: ChannelItem; selected: boolean; close: () => void; remove: () => void }) {
  const { model } = useModel();
  const now = Date.now();
  const context = useContextMenu([
    ...(unreadOf(channel) > 0 ? [{ title: "Mark as read", run: () => void model.markRead(channel.id) }] : []),
    ...(channel.state === "waiting" && channel.line !== null ? [{ title: "Copy connect line", run: () => void copyOrSay(channel.line!, model) }] : []),
    ...(channel.state === "closed"
      ? channel.conversation !== null
        ? [{ title: `Remove from ${here(model.platform)}…`, danger: true, run: remove }]
        : []
      : channel.offered
        ? []
        : [{ title: `${closeVerb(channel)} channel…`, danger: true, run: close }]),
  ]);
  const conversation = channel.conversation;
  return (
    <>
      <div className={`channel-row ${selected ? "on" : ""}`} role="button" tabIndex={0} onClick={() => void model.select(channel.id)} onKeyDown={(event) => event.key === "Enter" && void model.select(channel.id)} onContextMenu={context.open}>
        <EndMarks first={channel.opener} second={channel.joiner} />
        <span className="column fill" style={{ gap: 3 }}>
          <MiddleCut style={{ fontSize: 13, fontWeight: 600 }} text={channelNames(channel)} />
          <Where channel={channel} />
        </span>
        <span className="channel-status column">
          {channel.state === "waiting" ? (
            <>
              <span className="row status-line">
                <span className="waiting-mark" />
                {channel.offered ? "Waiting for a session" : "Waiting for peer"}
              </span>
              <span className="row status-line">
                <Icon name="history" size={10} />
                Opened {ago(channel.opened, now)}
              </span>
            </>
          ) : (
            <>
              {conversation && (
                <span className="row status-line">
                  {channel.state === "active" && <span className="dot" style={{ background: "var(--success)" }} />}
                  {messageCount(conversation.messages)} · {ago(conversation.last.at, now)}
                </span>
              )}
              <StatusAfter channel={channel} now={now} />
            </>
          )}
        </span>
        {channel.state === "waiting" && channel.line !== null && <CopyLine line={channel.line} compact />}
      </div>
      {context.menu}
    </>
  );
}

const unreadOf = (channel: ChannelItem): number => channel.conversation?.unread ?? 0;

/** A row's grey line: the sessions of a channel here, each cut at its end so that the arrow between them stays, else its computers. */
function Where({ channel }: { channel: ChannelItem }) {
  const sessions = channelSessions(channel);
  if (sessions === null) return <MiddleCut className="small tertiary" text={channelComputers(channel)} />;
  return (
    <span className="row small tertiary" style={{ gap: 4, minWidth: 0 }} title={sessions.join(" ↔ ")}>
      {sessions.map((name, index) => (
        <Fragment key={index}>
          {index > 0 && <span style={{ flexShrink: 0 }}>↔</span>}
          <span className="cut">{name}</span>
        </Fragment>
      ))}
    </span>
  );
}

/** The second line of a row's status: closed, unread, or when it closes. */
function StatusAfter({ channel, now }: { channel: ChannelItem; now: number }) {
  if (channel.state === "closed") {
    return (
      <span className="row status-line">
        <Icon name="close" size={9} />
        {`${channel.openedHere ? "Closed" : "Left"} ${channel.closesAt !== null ? ago(channel.closesAt, now) : ""}`}
      </span>
    );
  }
  if (unreadOf(channel) > 0) {
    return (
      <span className="row status-line" style={{ color: "var(--text)" }}>
        <Icon name="conversations" size={10} />
        {unreadOf(channel)} unread
      </span>
    );
  }
  if (channel.closesAt !== null) {
    return (
      <span className="row status-line warn">
        <Icon name="history" size={10} />
        Closes {fromNow(channel.closesAt, now)}
      </span>
    );
  }
  return null;
}

/** A conversation outside channels, as one line: who sent its newest message to whom, what it is about, and how long ago it came. */
function OutsideRow({ conversation, selected, remove }: { conversation: Conversation; selected: boolean; remove: () => void }) {
  const { model } = useModel();
  const last = conversation.last;
  const unread = conversation.unread > 0;
  const context = useContextMenu([...(unread ? [{ title: "Mark as read", run: () => void model.markRead(conversation.id) }] : []), { title: `Remove from ${here(model.platform)}…`, danger: true, run: remove }]);
  const between = isOwn(last.from, last) && isOwn(last.to, last);
  return (
    <>
      <button type="button" className={`outside-row ${selected ? "on" : ""}`} onClick={() => void model.select(conversation.id)} onContextMenu={context.open}>
        <span className="tertiary">
          <Icon name={between ? "agent" : "person"} size={14} />
        </span>
        <MiddleCut style={{ fontSize: 13, fontWeight: unread ? 600 : 500, flex: "none", maxWidth: "55%" }} text={`${sideName(last.from, last)} → ${sideName(last.to, last)}`} />
        <span className="cut small secondary fill" style={{ fontSize: 12 }}>
          · {headline(last)} · {ago(last.at)}
        </span>
        {unread && <span className="dot" style={{ background: "var(--accent)" }} title={`${conversation.unread} unread`} />}
      </button>
      {context.menu}
    </>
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
  if (!copied) model.set({ problem: `Handoff could not copy the connect line. Select it here and copy it:\n\n${line}` });
  return copied;
}

/** The button that copies a waiting channel's connect line, which the other AI session runs. */
function CopyLine({ line, compact = false }: { line: string; compact?: boolean }) {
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
    <button type="button" className={compact ? "copy-line" : "button quiet row"} style={compact ? undefined : { gap: 6 }} onClick={run} title={`Copy ${line}`}>
      <span className={copied ? "good" : undefined}>
        <Icon name={copied ? "check" : "link"} size={compact ? 11 : 13} />
      </span>
      <span className={copied ? "good" : undefined}>{copied ? "Copied" : compact ? "Copy line" : "Copy connect line"}</span>
    </button>
  );
}

// ---- the one on show ---------------------------------------------------------------------------

function Detail({ list, close, remove }: { list: ChannelList; close: (channel: ChannelItem) => void; remove: (removal: Removal) => void }) {
  const { state } = useModel();
  const selected = state.selectedThread;
  // The messages of the one on show only, also while another one's are still on their way.
  const messages = state.messages.filter((message) => message.thread === selected);
  const channel = findChannel(list, selected);
  if (channel) return <ChannelDetail key={channel.id} channel={channel} messages={messages} close={() => close(channel)} remove={() => remove({ id: channel.id, channel: true })} />;
  const conversation = findOutside(list, selected);
  if (conversation) return <ConversationDetail key={conversation.id} conversation={conversation} messages={messages} remove={() => remove({ id: conversation.id, channel: false })} />;
  return (
    <div className="detail-panel nothing">
      <span className="tertiary">
        <Icon name="conversations" size={26} />
      </span>
      <span className="secondary">Pick a channel to see its two ends and what happened on it.</span>
    </div>
  );
}

/** The panel on the right, with the button that puts it away. */
function DetailPanel({ children }: { children: ReactNode }) {
  const { model } = useModel();
  return (
    <div className="detail-panel shown">
      <div className="scroll">{children}</div>
      <button type="button" className="icon-button tertiary put-away" title="Close" aria-label="Close" onClick={() => void model.select(null)}>
        <Icon name="close" size={11} />
      </button>
    </div>
  );
}

/**
 * One end in the detail's header: its AI's mark and name, its computer, the session that holds it
 * and that session's folder for an end here, whose it is for someone else's, and the version of
 * Handoff on its computer (rule P-23).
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

/** A channel: its two ends, when it opened, connected, was last used and closes, what the person can do with it, and what happened on it. */
function ChannelDetail({ channel, messages, close, remove }: { channel: ChannelItem; messages: Message[]; close: () => void; remove: () => void }) {
  const { model } = useModel();
  const now = Date.now();
  const end = (side: ChannelSide) => <EndView mark={<ProgramMark program={side.program ?? side.agent} size={28} />} name={sideAI(side)} computer={side.device} session={side.session} folder={side.folder} owner={sideOwner(side)} email={side.email} address={side.address} />;
  const conversation = channel.conversation;
  const word = channel.openedHere ? "Closed" : "Left";
  const facts: Fact[] = [{ label: "Opened", value: ago(channel.opened, now), at: channel.opened }];
  const waitsHere = channel.offered && channel.state === "waiting" ? channel.joiner : null;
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

  // What happened on it, oldest first: its opening, its connection, each message, and its end.
  const moments: Moment[] = [{ kind: "start", id: "opened", title: "Channel opened", at: channel.opened }];
  if (conversation && !channel.offered) moments.push({ kind: "start", id: "connected", title: "Connected", at: conversation.started });
  moments.push(...messages.map((message) => ({ kind: "message" as const, id: message.id, message })));
  if (channel.closesAt !== null) {
    moments.push(channel.state === "closed" ? { kind: "end", id: "closed", title: word, at: channel.closesAt } : { kind: "later", id: "closes", title: channel.openedHere ? "Closes" : "Leaves", at: channel.closesAt });
  }

  return (
    <DetailPanel>
      <Ends
        left={end(channel.opener)}
        right={
          channel.joiner ? (
            end(channel.joiner)
          ) : (
            <div className="end-view">
              <span className="waiting-mark big" />
              <span className="secondary" style={{ fontSize: 15, fontWeight: 600 }}>
                Waiting for peer
              </span>
              <span className="tertiary" style={{ fontSize: 12 }}>
                Not connected yet
              </span>
            </div>
          )
        }
      />
      <Facts facts={facts} />
      {waitsHere !== null && (
        <p className="secondary" style={{ fontSize: 13 }}>
          Paste the line into a {sideAI(waitsHere)} session on {waitsHere.device}. That session reads the message, and its answers go back on this channel.
        </p>
      )}
      <div className="row actions">
        {channel.state === "waiting" && channel.line !== null && <CopyLine line={channel.line} />}
        {unreadOf(channel) > 0 && (
          <button type="button" className="button quiet row" style={{ gap: 6 }} onClick={() => void model.markRead(channel.id)}>
            <Icon name="check" size={13} />
            Mark as read
          </button>
        )}
        {channel.state === "closed" ? (
          conversation && (
            <button type="button" className="button quiet row" style={{ gap: 6 }} onClick={remove}>
              <Icon name="trash" size={13} />
              Remove from {here(model.platform)}
            </button>
          )
        ) : (
          !channel.offered && (
            <button type="button" className="button" style={{ background: "var(--danger)" }} onClick={close} title={channel.openedHere ? "Close this channel, now or later" : "Leave this channel, now or later"}>
              {closeVerb(channel)} channel
            </button>
          )
        )}
      </div>
      <div className="divider" />
      <h2 className="display" style={{ fontSize: 17 }}>
        Activity
      </h2>
      <Timeline moments={moments} />
    </DetailPanel>
  );
}

/** A conversation outside channels: its two sides, when it started and was last used, what the person can do with it, and its messages. */
function ConversationDetail({ conversation, messages, remove }: { conversation: Conversation; messages: Message[]; remove: () => void }) {
  const { model } = useModel();
  const now = Date.now();
  const last = conversation.last;
  // The other person on the left, and the person's own AI on the right.
  const sides = [last.from, last.to].sort((a, b) => (isOwn(a, last) === isOwn(b, last) ? a.address.localeCompare(b.address) : isOwn(a, last) ? 1 : -1));
  const expires = last.at + 30 * 86_400_000;
  const end = (side: Side) => {
    const own = isOwn(side, last);
    const mark = own ? (
      <ProgramMark program={side.agent ?? ""} size={28} />
    ) : (
      <span className="secondary">
        <Icon name="person" size={28} />
      </span>
    );
    return <EndView mark={mark} name={sideName(side, last)} computer={side.device ?? ""} owner={own ? null : side.email} email={side.email} address={side.address} />;
  };
  return (
    <DetailPanel>
      <Ends left={end(sides[0]!)} right={end(sides[1]!)} />
      <Facts
        facts={[
          { label: "Started", value: ago(conversation.started, now), at: conversation.started },
          { label: "Last activity", value: ago(last.at, now), at: last.at },
          { label: "Expires", value: fromNow(expires, now), at: expires },
        ]}
      />
      <div className="row actions">
        {conversation.unread > 0 && (
          <button type="button" className="button quiet row" style={{ gap: 6 }} onClick={() => void model.markRead(conversation.id)}>
            <Icon name="check" size={13} />
            Mark as read
          </button>
        )}
        <button type="button" className="button quiet row" style={{ gap: 6 }} onClick={remove}>
          <Icon name="trash" size={13} />
          Remove from {here(model.platform)}
        </button>
      </div>
      <div className="divider" />
      <h2 className="display" style={{ fontSize: 17 }}>
        Activity
      </h2>
      <Timeline moments={messages.map((message) => ({ kind: "message" as const, id: message.id, message }))} />
    </DetailPanel>
  );
}

// ---- the timeline ------------------------------------------------------------------------------

/** Something on a channel's timeline. */
type Moment = { kind: "start" | "end" | "later"; id: string; title: string; at: number } | { kind: "message"; id: string; message: Message };

/** What happened, one under another, on a line that ties them. */
function Timeline({ moments }: { moments: Moment[] }) {
  if (moments.length === 0) return <span className="tertiary">Nothing here yet.</span>;
  return (
    <div className="timeline">
      {moments.map((moment, index) => {
        const at = moment.kind === "message" ? moment.message.at : moment.at;
        const unread = moment.kind === "message" && moment.message.incoming && moment.message.state !== "read";
        return (
          <div key={moment.id} className={`moment ${index === 0 ? "first" : ""} ${index === moments.length - 1 ? "last" : ""}`}>
            <span className="moment-mark">
              {moment.kind === "message" ? (
                <span style={{ color: unread ? "var(--accent)" : "var(--text-secondary)" }}>
                  <Icon name="conversations" size={14} />
                </span>
              ) : (
                <span className={`marker ${moment.kind}`} />
              )}
            </span>
            <span className="moment-time secondary" title={when(at)}>
              {at > Date.now() ? fromNow(at) : ago(at)}
            </span>
            <span className="moment-body">
              {moment.kind === "message" ? (
                <MessageEntry message={moment.message} />
              ) : (
                <span className={moment.kind === "later" ? "warn" : undefined} style={{ fontWeight: 600 }}>
                  {moment.title}
                </span>
              )}
            </span>
          </div>
        );
      })}
    </div>
  );
}

/** Whether this computer's agent read a message, or how far it got to the other side. */
function progress(message: Message): { text: string; tone: "accent" | "tertiary" | "warn" } {
  if (message.incoming && message.state !== "read") return { text: "Unread", tone: "accent" };
  if (message.state === "read") return { text: "Read", tone: "tertiary" };
  if (message.state === "delivered") return { text: "Delivered", tone: "tertiary" };
  if (message.state === "undelivered") return { text: "Not delivered", tone: "warn" };
  return { text: "Waiting", tone: "tertiary" };
}

/** A message on the timeline: its title or first line, who sent it to whom, the version of Handoff that sent it (rule P-23), and whether it was read. Clicked, it opens to all of its text. */
function MessageEntry({ message }: { message: Message }) {
  const [open, setOpen] = useState(false);
  const held = "held" in message.content;
  const mark = progress(message);
  return (
    <div className="column" style={{ gap: 10 }}>
      <button type="button" className="message-entry column" onClick={() => setOpen(!open)} aria-expanded={open} title={`From ${message.from.address} to ${message.to.address}`}>
        <span className="row" style={{ gap: 8 }}>
          {held && (
            <span className="warn">
              <Icon name="warning" size={12} />
            </span>
          )}
          <span className={`cut fill ${held ? "warn" : ""}`} style={{ fontWeight: 600 }}>
            {headline(message)}
          </span>
          <span className={`tertiary chevron ${open ? "open" : ""}`}>
            <Drawn name="chevron" size={12} weight={2.2} />
          </span>
          <Pill text={mark.text} tone={mark.tone} />
        </span>
        <MiddleCut className="secondary" style={{ fontSize: 12 }} text={`${sideName(message.from, message)} → ${sideName(message.to, message)}${message.client !== null ? ` · Handoff ${message.client}` : ""}`} />
      </button>
      {open && (
        <div className="message-whole column">
          {"held" in message.content ? (
            <>
              <span className="warn">This message can't be shown.</span>
              <HeldReason why={message.content.held} />
            </>
          ) : (
            <>
              {message.content.title !== "" && <span className="label select as-written">{message.content.title}</span>}
              <span className="select as-written">{message.content.text}</span>
            </>
          )}
          <span className="small tertiary">
            {when(message.at)}
            {message.encrypted ? "" : " · Not encrypted: sent before Handoff encrypted messages."}
          </span>
        </div>
      )}
    </div>
  );
}

/** Why the client held a message, behind a toggle. The reason is the client's own words, and holds nothing that a sender wrote. */
function HeldReason({ why }: { why: string }) {
  const [open, setOpen] = useState(false);
  return (
    <>
      <button type="button" className="why secondary" onClick={() => setOpen(!open)} aria-expanded={open}>
        {open ? "Hide" : "Why?"}
      </button>
      {open && <span className="small tertiary select as-written">Handoff held it because {why}.</span>}
    </>
  );
}

// ---- closing -----------------------------------------------------------------------------------

/** Closing or leaving a channel: now, in an hour, in a day, or at a time the person picks. */
function CloseQuestion({ channel, close, pickTime }: { channel: ChannelItem; close: () => void; pickTime: () => void }) {
  const { model } = useModel();
  const verb = closeVerb(channel);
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
        {sideAI(channelMine(channel))} says so on the channel with one last message. Then the relay closes it, and neither side can send on it any more.
      </p>
    </Sheet>
  );
}

/** Closing or leaving a channel at a time the person picks. */
function CloseAtSheet({ channel, close }: { channel: ChannelItem; close: () => void }) {
  const { model } = useModel();
  const verb = closeVerb(channel);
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
      <h2 className="display" style={{ fontSize: 20 }}>
        {verb} the channel at a time
      </h2>
      <p className="secondary as-written" style={{ margin: 0 }}>
        {sideAI(channelMine(channel))} says so on the channel now, with one last message. The relay closes it at the time you pick.
      </p>
      <input className="field" type="datetime-local" value={picked} min={localMinute(new Date())} onChange={(event) => setPicked(event.target.value)} />
      <span className="small tertiary">{later ? `That is ${fromNow(at)}.` : "Pick a time that is still to come."}</span>
    </Sheet>
  );
}
