// The window: a sidebar and four sections. Conversations is the person's own view of what the
// agents on this computer exchange. Devices lists the person's computers beside the AIs on the
// one selected, which it adds, renames and removes. People has those they exchange it with.
// Settings changes this computer. A computer that is not set up opens on a setup screen instead,
// with the steps of the relay's page.
//
// Everything a sender wrote is drawn as plain text. Nothing in a message is a link, a command,
// or markup to this app.

import { useEffect, useState, type ReactNode } from "react";
import type { IconName } from "./icons.ts";
import {
  ais,
  aiName,
  CLIENT,
  CODE_LIFETIMES,
  codeSummary,
  conversationTitle,
  here,
  linkCode,
  ownAgent,
  problemText,
  PROGRAMS,
  programName,
  SECTIONS,
  canApprove,
  setupCommand,
  shellAddress,
  shortTime,
  spoken,
  windowsSetupCommand,
  stepTitle,
  type AgentRow,
  type DeviceGroup,
  type OnboardingStep,
  type PendingApproval,
  type Section,
  type StepState,
  type UpdateState,
} from "./model.ts";
import { SignInSheet } from "./signin-view.tsx";
import type { Conversation, Message, Person, Side } from "./types.ts";
import { BrandMark, Card, ComputerMark, CopyBox, Drawn, Empty, Icon, IconButton, Menu, Page, Pill, Question, Sheet, Spinner, Star, StepNumber, Switch, useContextMenu, useModel, VerifiedMark, when, WorksWith } from "./ui.tsx";

export function Root() {
  const { model, state } = useModel();
  return (
    <>
      <div className="drag" data-tauri-drag-region />
      {state.onboarding && state.loaded ? (
        <Onboarding />
      ) : (
        <div className="window">
          <Sidebar />
          <main className="content">{!state.loaded ? <div className="empty">{<Spinner />}</div> : <SectionView section={state.section} />}</main>
        </div>
      )}
      {state.signingIn && <SignInSheet />}
      {state.problem !== null && state.loaded && <Question title="Handoff could not do that" text={state.problem} close={() => model.set({ problem: null })} />}
      {state.notice !== null && <Question title="One more step" text={state.notice} close={() => model.set({ notice: null })} />}
    </>
  );
}

function SectionView({ section }: { section: Section }) {
  switch (section) {
    case "conversations":
      return <Conversations />;
    case "devices":
      return <Devices />;
    case "people":
      return <People />;
    case "settings":
      return <Settings />;
  }
}

// ---- sidebar ----------------------------------------------------------------------------------

const SECTION_ICONS: Record<Section, IconName> = { conversations: "conversations", devices: "devices", people: "person", settings: "settings" };

function Sidebar() {
  const { model, state } = useModel();
  const badge = (section: Section) => (section === "conversations" ? model.unread : section === "devices" ? (model.thisComputerWaits ? 1 : 0) : section === "people" ? model.waiting : 0);
  return (
    <nav className="sidebar">
      <div className="brand">
        <BrandMark />
        Handoff
      </div>
      {SECTIONS.map((section) => (
        <button type="button" key={section.id} className={`nav ${state.section === section.id ? "on" : ""}`} onClick={() => model.set({ section: section.id })}>
          <Icon name={SECTION_ICONS[section.id]} />
          {section.title}
          {badge(section.id) > 0 && <span className="count">{badge(section.id)}</span>}
        </button>
      ))}
      <div className="account">
        {state.email !== null && (
          <>
            {/* Signed out, these are who this computer is set up as, which its client knows without sign-in. */}
            {!state.signedIn && <span className="small tertiary">{here(model.platform, true)} is set up as</span>}
            {state.name && <span className="who">{state.name}</span>}
            <span className="small tertiary cut" style={{ maxWidth: "100%" }} title={state.email}>
              {state.email}
            </span>
          </>
        )}
        {state.signedIn ? (
          <span className="row small good" style={{ gap: 4, fontWeight: 500 }}>
            <Icon name="check" size={11} />
            Signed in
          </span>
        ) : model.canSignIn ? (
          <button type="button" className="button" onClick={() => model.set({ signingIn: true })}>
            Sign in
          </button>
        ) : state.signInRefused !== null ? (
          <span className="small tertiary">Sign-in is off for this relay</span>
        ) : state.loaded && !model.relayHasSignIn ? (
          <span className="small tertiary">This relay has no sign-in</span>
        ) : null}
      </div>
    </nav>
  );
}

// ---- setup ------------------------------------------------------------------------------------

/** The window of a computer that is not set up: the steps of the relay's page, a card each, until the person presses Done. */
function Onboarding() {
  const { model } = useModel();
  return (
    <div className="onboarding scroll" style={{ height: "100%" }}>
      <div className="inner">
        <BrandMark size={40} />
        <div className="column" style={{ gap: 6, paddingBottom: 4 }}>
          <h1 className="display" style={{ fontSize: 26 }}>
            Set up Handoff
          </h1>
          <span className="secondary">
            Your AI can hand work to another AI, on your other computer or a colleague's. Messages are encrypted on {here(model.platform)}, so the relay in between can't read them.
          </span>
        </div>
        {model.onboardingSteps.map((step, index) => (
          <StepCard key={step} number={index + 1} step={step} state={model.stepState(step)} />
        ))}
        {model.stepState("thisComputer") === "done" && (
          <button type="button" className="button start" onClick={() => model.finishOnboarding()}>
            Done
          </button>
        )}
      </div>
    </div>
  );
}

/** One step of the setup screen: its number, or a check once it is done, its title, and what it says in its state. A step for later is dimmed, with one line. */
function StepCard({ number, step, state }: { number: number; step: OnboardingStep; state: StepState }) {
  const { model, state: app } = useModel();
  const platform = model.platform;
  const line = (text: string) => <span className="secondary">{text}</span>;
  const content = (): ReactNode => {
    switch (step) {
      case "signIn":
        if (state === "done") return line(app.email ? `Signed in as ${app.email}.` : "Signed in.");
        return (
          <>
            {line("Sign in with your work email. Handoff knows you by it.")}
            {model.canSignIn ? (
              <button type="button" className="button start" onClick={() => model.set({ signingIn: true })}>
                Sign in
              </button>
            ) : (
              app.signInRefused !== null && <span className="warn">{app.signInRefused}</span>
            )}
          </>
        );
      case "thisComputer": {
        if (state === "later") return line("Sign in first.");
        if (state === "current") return <ThisComputerSetup />;
        // This computer's address, and the AIs here that have an agent.
        const computer = [app.status?.email ?? app.email, app.status?.device].filter(Boolean).join("/");
        const agents = (app.status?.agents ?? []).filter((agent) => agent.here).map((agent) => aiName(agent.program, agent.name));
        return line(agents.length === 0 ? `${here(platform, true)} is your computer ${computer}.` : `${here(platform, true)} is your computer ${computer}, with agents for ${spoken(agents)}.`);
      }
      case "otherComputers":
        return state === "later" ? line(`Once ${here(platform)} is set up, add your other computers here.`) : <AddComputer />;
      case "people":
        if (state === "later") return line(`Once ${here(platform)} is set up, connect with the people you work with.`);
        return (
          <>
            {line('Tell your AI whom to reach, such as: "Connect me on Handoff with ana@example.com." Or send them a request here.')}
            <ConnectField />
          </>
        );
    }
  };
  return (
    <Card className={state === "later" ? "later" : state === "current" ? "current" : ""}>
      <div className="row" style={{ gap: 10 }}>
        {state === "done" ? (
          <span className="good">
            <Icon name="check" size={24} />
          </span>
        ) : (
          <StepNumber number={number} current={state === "current"} />
        )}
        <span style={{ fontSize: 15, fontWeight: 600 }}>{stepTitle(step, platform)}</span>
      </div>
      {content()}
    </Card>
  );
}

// ---- conversations ----------------------------------------------------------------------------

function Conversations() {
  const { model, state } = useModel();
  const platform = model.platform;
  // The conversation the person asked to delete from this computer, while they confirm it.
  const [deleting, setDeleting] = useState<Conversation | null>(null);
  const confirmDelete = deleting && (
    <Question
      title={`Delete this conversation from ${here(platform)}?`}
      text="Unread messages in it are marked read. The other side keeps its copy."
      confirm={{ title: "Delete", run: () => void model.deleteHere(deleting.id) }}
      danger
      close={() => setDeleting(null)}
    />
  );
  if (state.clientProblem) return <Empty icon="warning" title="The handoff client gave no answer" text={problemText(state.clientProblem, platform)} />;
  if (!model.hasAgentHere) {
    return (
      <Empty
        icon="conversations"
        title={`No agent on ${here(platform)} yet`}
        text={`Conversations appear once an AI on ${here(platform)} has its agent. Add one in Devices.`}
        action={{ title: "Open Devices", run: () => model.set({ section: "devices" }) }}
      />
    );
  }
  if (state.conversations.length === 0 && state.conversationsProblem !== null) return <Empty icon="warning" title="The conversations could not be read" text={state.conversationsProblem} />;
  if (state.conversations.length === 0) return <Empty icon="conversations" title="No conversations yet" text={`What the agents on ${here(platform)} send and receive appears here.`} />;
  const shown = state.conversations.find((conversation) => conversation.id === state.selectedThread);
  return (
    <>
      <div className="threads scroll">
        {/* Only this computer holds the keys that open them, so the relay cannot show a person the rest. */}
        <p className="note small tertiary">Conversations of the agents on {here(platform)}. Your other devices show their own.</p>
        {state.conversationsProblem !== null && <p className="note small warn">{state.conversationsProblem}</p>}
        {state.conversations.map((conversation) => (
          <ConversationRow key={conversation.id} conversation={conversation} selected={conversation.id === state.selectedThread} select={() => void model.select(conversation.id)} remove={() => setDeleting(conversation)} />
        ))}
      </div>
      <div className="conversation fill">
        {shown && <ConversationHeader conversation={shown} remove={() => setDeleting(shown)} />}
        <div className="messages scroll fill">
          {state.messages.map((message) => (
            <MessageCard key={message.id} message={message} />
          ))}
        </div>
      </div>
      {confirmDelete}
    </>
  );
}

/**
 * Over the open conversation: whom it is with, how many messages it has, and the only place
 * besides the list's right-click menu to mark it read or delete it (rule P-16).
 */
function ConversationHeader({ conversation, remove }: { conversation: Conversation; remove: () => void }) {
  const { model } = useModel();
  const count = `${conversation.messages} message${conversation.messages === 1 ? "" : "s"}`;
  return (
    <header>
      <div className="column fill" style={{ gap: 2 }}>
        <span className="cut" style={{ fontSize: 14, fontWeight: 600 }}>
          {conversationTitle(conversation.last)}
        </span>
        <span className="tertiary" style={{ fontSize: 11 }}>
          {conversation.unread > 0 ? `${count} · ${conversation.unread} unread` : count}
        </span>
      </div>
      {conversation.unread > 0 && <IconButton icon="check" label="Mark as read" run={() => void model.markRead(conversation.id)} />}
      <IconButton icon="trash" label={`Delete from ${here(model.platform)}`} danger run={remove} />
    </header>
  );
}

function ConversationRow({ conversation, selected, select, remove }: { conversation: Conversation; selected: boolean; select: () => void; remove: () => void }) {
  const { model } = useModel();
  const last = conversation.last;
  const unread = conversation.unread > 0;
  const context = useContextMenu([
    ...(unread ? [{ title: "Mark as read", run: () => void model.markRead(conversation.id) }] : []),
    { title: `Delete from ${here(model.platform)}…`, danger: true, run: remove },
  ]);
  return (
    <>
      <button type="button" className={`thread ${selected ? "on" : ""} ${unread ? "unread" : ""}`} onClick={select} onContextMenu={context.open}>
        <span className="row" style={{ gap: 8 }}>
          <span className="title cut">{conversationTitle(last)}</span>
          <span className="spacer" />
          <span className="time tertiary">{shortTime(last.at)}</span>
        </span>
        <span className="row" style={{ gap: 6 }}>
          {"held" in last.content ? (
            <>
              <span className="warn">
                <Icon name="warning" size={11} />
              </span>
              <span className="preview warn">Can't be shown</span>
            </>
          ) : (
            <span className="preview secondary">{last.content.title === "" ? last.content.text : last.content.title}</span>
          )}
          {unread && <span className="dot" style={{ background: "var(--brand)", flex: "none" }} title={`${conversation.unread} unread`} />}
        </span>
      </button>
      {context.menu}
    </>
  );
}

/** How far a message got, in the words of the screen. */
const PROGRESS: Record<string, { text: string; tone: "good" | "tertiary" | "warn" }> = {
  read: { text: "read", tone: "good" },
  delivered: { text: "delivered", tone: "tertiary" },
  undelivered: { text: "not delivered", tone: "warn" },
};

function MessageCard({ message }: { message: Message }) {
  // A message between the person's own agents is theirs on both sides.
  const both = message.from.email === message.to.email;
  const mine = !message.incoming || both;
  const progress = PROGRESS[message.state] ?? { text: "waiting", tone: "tertiary" as const };
  // One of the person's own agents by the AI it is, anyone else by their full address. Every full address is on hover.
  const apart = both && message.from.device !== message.to.device;
  const name = (side: Side, own: boolean) => (own ? ownAgent(side, apart) : side.address);
  return (
    <Card className="message">
      <div className="row">
        <span className={`avatar ${mine ? "mine" : "theirs"}`}>
          <Icon name="agent" size={14} />
        </span>
        <span className="row fill" style={{ gap: 6 }}>
          <span className="cut" style={{ fontSize: 12, fontWeight: 600 }} title={`From ${message.from.address} to ${message.to.address}`}>
            {name(message.from, mine)} → {name(message.to, both || message.incoming)}
          </span>
          {!mine && <VerifiedMark verified={message.from.verified} />}
        </span>
        <Pill text={progress.text} tone={progress.tone} />
        <span className="tertiary" style={{ fontSize: 10, whiteSpace: "nowrap" }}>
          {when(message.at)}
        </span>
      </div>
      {"held" in message.content ? (
        <>
          <span className="row warn" style={{ gap: 6 }}>
            <Icon name="warning" size={13} />
            This message can't be shown.
          </span>
          <HeldReason why={message.content.held} />
        </>
      ) : (
        <>
          {message.content.title !== "" && <span className="label select as-written">{message.content.title}</span>}
          <span className="select as-written">{message.content.text}</span>
        </>
      )}
      {!message.encrypted && <span className="small tertiary">Not encrypted: sent before Handoff encrypted messages.</span>}
    </Card>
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
      {open && <span className="small tertiary select">Handoff held it because {why}.</span>}
    </>
  );
}

// ---- devices ----------------------------------------------------------------------------------

/**
 * The person's computers in a list, beside all about the one selected: its address, its AIs and
 * their defaults, renaming and removing. Adding a device and approving another computer are sheets.
 */
function Devices() {
  const { model } = useModel();
  const device = model.shownDevice;
  // One sheet, whose content follows the model. A code entered in Add device turns it into
  // Approve in place, and closing one never clears the other.
  const sheet = model.devicesSheet;
  return (
    <>
      <DeviceList />
      <div className="device scroll fill">
        <div className="inner">{device ? <DeviceDetail device={device} /> : <ThisComputerToSetUp />}</div>
      </div>
      {sheet === "approve" && <ApproveSheet />}
      {sheet === "addDevice" && <AddDeviceSheet />}
      {sheet === "addAI" && <AddAISheet />}
    </>
  );
}

/** The computers: this one first, also before it is set up, then the person's other devices. */
function DeviceList() {
  const { model, state } = useModel();
  const shown = model.shownDevice;
  const platform = model.platform;
  return (
    <div className="device-list scroll">
      <h1 className="display page-title">Devices</h1>
      {state.approvedElsewhere !== null && (
        <div className="told">
          <span className="secondary">{state.approvedElsewhere}</span>
          <span className="spacer" />
          <button type="button" className="tertiary" title="Hide" onClick={() => model.set({ approvedElsewhere: null })}>
            <Icon name="close" size={10} />
          </button>
        </div>
      )}
      {state.status?.setUp !== true && (
        <DeviceListRow name={state.status?.device ?? here(platform, true)} here detail={model.thisComputerWaits ? "Needs approval" : "Not set up"} waits={model.thisComputerWaits} selected={shown === null} select={() => model.set({ selectedDevice: null })} />
      )}
      {model.devices.map((device) => (
        <DeviceListRow
          key={device.name}
          name={device.name}
          here={device.thisComputer}
          detail={device.thisComputer ? `${here(platform, true)} · ${ais(device.agents.length)}` : ais(device.agents.length)}
          selected={device.name === shown?.name}
          select={() => model.set({ selectedDevice: device.name })}
        />
      ))}
      {/* Adding a device is what this list is for, so it is a row of the list that says so, under the computers. */}
      <div style={{ paddingTop: 6 }}>
        <AddRow title="Add a device" detail="Set up Handoff on another computer" run={() => model.set({ addingDevice: true })} />
      </div>
    </div>
  );
}

/** A row that opens a sheet to add something: a dashed outline, as an empty place in its list, with what can be added. */
function AddRow({ title, detail, run }: { title: string; detail: string; run: () => void }) {
  return (
    <button type="button" className="add-row" onClick={run}>
      <span className="plus">
        <Icon name="plus" size={15} />
      </span>
      <span className="column" style={{ gap: 2 }}>
        <span className="label">{title}</span>
        <span className="small secondary">{detail}</span>
      </span>
    </button>
  );
}

/** A computer in the list: its mark, its name, and what it has or what it waits for. */
function DeviceListRow({ name, here: isHere, detail, waits = false, selected, select }: { name: string; here: boolean; detail: string; waits?: boolean; selected: boolean; select: () => void }) {
  return (
    <button type="button" className={`device-row ${selected ? "on" : ""}`} onClick={select}>
      <span className={waits ? "warn" : "secondary"}>
        <ComputerMark here={isHere} />
      </span>
      <span className="column" style={{ gap: 2 }}>
        <span className="label cut">{name}</span>
        <span className={waits ? "warn" : "tertiary"} style={{ fontSize: 12 }}>
          {detail}
        </span>
      </span>
    </button>
  );
}

/** A computer's name, large, with its mark and its address, and the buttons that change it. */
function DeviceHeader({ name, here: isHere, address, children }: { name: string; here: boolean; address: string | null; children?: ReactNode }) {
  const { model } = useModel();
  return (
    <div className="row top" style={{ gap: 12 }}>
      <span className="secondary" style={{ paddingTop: 2 }}>
        <ComputerMark here={isHere} size={28} />
      </span>
      <div className="column" style={{ gap: 4 }}>
        <div className="row" style={{ gap: 10 }}>
          <h1 className="display select cut" style={{ fontSize: 24 }}>
            {name}
          </h1>
          {isHere && <Pill text={here(model.platform, true)} tone="good" />}
        </div>
        {address !== null && <span className="mono tertiary select cut">{address}</span>}
      </div>
      <span className="spacer" />
      {children}
    </div>
  );
}

/** A change to an agent or a device that the person is asked about before it is made. */
type DeviceChange = { kind: "renameAgent" | "removeAgent"; agent: AgentRow } | { kind: "renameDevice" | "removeDevice"; device: string };

/** One computer: its name and address, the AIs on it with their defaults, and what can be done to it. On this computer, also the AIs found here that have no agent yet. */
function DeviceDetail({ device }: { device: DeviceGroup }) {
  const { model, state } = useModel();
  const [change, setChange] = useState<DeviceChange | null>(null);
  const platform = model.platform;
  const found = device.thisComputer ? model.unconnectedHere : [];
  return (
    <>
      <DeviceHeader name={device.name} here={device.thisComputer} address={state.email ? `${state.email}/${device.name}` : null}>
        {/* The client makes these changes as one of this computer's agents. */}
        {model.hasAgentHere && (
          <div className="row">
            <button type="button" className="button quiet" onClick={() => setChange({ kind: "renameDevice", device: device.name })}>
              Rename
            </button>
            {/* The client does not remove the device it is on. Another machine does that. */}
            {!device.thisComputer && (
              <button type="button" className="button quiet danger-text" onClick={() => setChange({ kind: "removeDevice", device: device.name })}>
                Remove…
              </button>
            )}
          </div>
        )}
      </DeviceHeader>
      <div className="column" style={{ gap: 10 }}>
        <span className="label secondary">AIs on this computer</span>
        {/* A device is listed because it has an agent, so the card always has a row. */}
        <Card rows>
          {device.agents.map((agent) => (
            <AgentLine key={agent.address} agent={agent} onThisComputer={device.thisComputer} change={setChange} />
          ))}
          {found.map((program) => (
            <NotConnectedLine key={program} program={program} />
          ))}
        </Card>
        {/* Any AI, found here or not, on this computer or another: its install line gives it the skill and, on a computer that is set up, its own agent. */}
        {state.config?.install != null && <AddRow title="Add an AI" detail="Claude Code, Codex, Grok, or another, with a line to paste into it" run={() => model.set({ addingAI: true })} />}
      </div>
      {device.thisComputer ? (
        <span className="tertiary">{here(platform, true)} can't remove itself. Remove it from another computer.</span>
      ) : (
        // The client makes these changes as one of this computer's agents, and there is none yet.
        !model.hasAgentHere && <span className="tertiary">Once {here(platform)} is set up, you can rename your AIs here and choose the defaults.</span>
      )}
      {change?.kind === "renameAgent" && (
        <Question
          title={`Rename the agent ${change.agent.name}`}
          text="Its address changes with it. Messages already sent to it stay with it."
          field={{ placeholder: "New name", start: change.agent.name }}
          confirm={{ title: "Rename", run: (typed) => void model.renameAgent(change.agent, typed.toLowerCase()) }}
          close={() => setChange(null)}
        />
      )}
      {change?.kind === "renameDevice" && (
        <Question
          title={`Rename the computer ${change.device}`}
          text="The addresses of its agents change with it. To your contacts' machines they are new addresses, so the first message to each says so."
          field={{ placeholder: "New name", start: change.device }}
          confirm={{ title: "Rename", run: (typed) => void model.renameDevice(change.device, typed.toLowerCase()) }}
          close={() => setChange(null)}
        />
      )}
      {change?.kind === "removeAgent" && (
        <Question
          title={`Remove the agent ${change.agent.address}?`}
          text="It stops working. What it had not read can no longer be read by anyone, and the senders see it as not delivered."
          danger
          confirm={{ title: "Remove", run: () => void model.removeAgent(change.agent) }}
          close={() => setChange(null)}
        />
      )}
      {change?.kind === "removeDevice" && (
        <Question
          title={`Remove the computer ${change.device} and its agents?`}
          text="Its agents stop working. What they had not read can no longer be read by anyone, and the senders see it as not delivered."
          danger
          confirm={{ title: "Remove", run: () => void model.removeDevice(change.device) }}
          close={() => setChange(null)}
        />
      )}
    </>
  );
}

/** One AI on a computer: its program, its full address, whether the person's email reaches it, and what can be done to it. */
function AgentLine({ agent, onThisComputer, change }: { agent: AgentRow; onThisComputer: boolean; change: (wanted: DeviceChange) => void }) {
  const { model, state } = useModel();
  const email = state.email ?? "your email";
  return (
    <div className="row" style={{ gap: 12 }}>
      <div className="column" style={{ gap: 3 }}>
        <div className="row" style={{ gap: 6 }}>
          <span style={{ fontSize: 14, fontWeight: 600 }}>{aiName(agent.program, agent.name)}</span>
          {onThisComputer && !agent.here && <Pill text={`no key on ${here(model.platform)}`} tone="warn" />}
          {agent.unread !== null && agent.unread > 0 && <Pill text={`${agent.unread} unread`} tone="brand" />}
        </div>
        <span className="mono tertiary select cut" style={{ fontSize: 11 }}>
          {agent.address}
        </span>
      </div>
      <span className="spacer" />
      {agent.default === true ? (
        <span className="row secondary" style={{ gap: 5, fontSize: 12, whiteSpace: "nowrap" }} title={`A message to ${email} reaches this agent`}>
          <Star />
          Default for your email
        </span>
      ) : (
        agent.default === false &&
        model.hasAgentHere && (
          <button type="button" className="link" style={{ whiteSpace: "nowrap" }} title={`Make it the agent that a message to ${email} reaches`} onClick={() => void model.makeDefault(agent, "identity")}>
            Make default
          </button>
        )
      )}
      {/* The client makes these changes as an agent of this computer. Without one, a signed-in person can still remove an agent. */}
      {(model.hasAgentHere || state.signedIn) && (
        <Menu
          items={[
            ...(model.hasAgentHere
              ? [
                  ...(agent.deviceDefault === true ? [{ title: `The default on ${agent.device}`, ticked: true }] : agent.deviceDefault === false ? [{ title: `Make it the default on ${agent.device}`, run: () => void model.makeDefault(agent, "device") }] : []),
                  { title: "Rename…", run: () => change({ kind: "renameAgent", agent }) },
                ]
              : []),
            { title: "Remove…", danger: true, run: () => change({ kind: "removeAgent", agent }) },
          ]}
        />
      )}
    </div>
  );
}

/** An AI on this computer that has no agent yet, with the button that gives it one. */
function NotConnectedLine({ program }: { program: string }) {
  const { model } = useModel();
  const [adding, setAdding] = useState(false);
  return (
    <div className="row" style={{ gap: 12 }}>
      <div className="column" style={{ gap: 3 }}>
        <span style={{ fontSize: 14, fontWeight: 600 }}>{programName(program) ?? program}</span>
        <span className="tertiary" style={{ fontSize: 12 }}>
          Found on {here(model.platform)}, no agent yet
        </span>
      </div>
      <span className="spacer" />
      {adding ? (
        <Spinner />
      ) : (
        <button
          type="button"
          className="button quiet"
          onClick={() => {
            setAdding(true);
            void model.addAgent(program).finally(() => setAdding(false));
          }}
        >
          Add
        </button>
      )}
    </div>
  );
}

/** This computer before it is set up: what setting it up does, or its request to approve. */
function ThisComputerToSetUp() {
  const { model, state } = useModel();
  return (
    <>
      <DeviceHeader name={state.status?.device ?? here(model.platform, true)} here address={null} />
      <Card>
        <ThisComputerSetup />
      </Card>
    </>
  );
}

/** A numbered step in a sheet: its title, and what it holds under the title. */
function SheetStep({ number, title, current = false, children }: { number: number; title: string; current?: boolean; children: ReactNode }) {
  return (
    <div className="row top" style={{ gap: 12 }}>
      <StepNumber number={number} current={current} />
      <div className="column fill" style={{ gap: 10 }}>
        <span style={{ fontSize: 14, fontWeight: 600, paddingTop: 3 }}>{title}</span>
        {children}
      </div>
    </div>
  );
}

/** Adding a device: the command that sets up another computer, and the code of one without a browser. An AI is added in the computer's own pane. */
function AddDeviceSheet() {
  const { model, state } = useModel();
  const install = state.config?.install ?? null;
  const close = () => model.set({ addingDevice: false });
  return (
    <Sheet
      close={close}
      buttons={
        <button type="button" className="button quiet" onClick={close}>
          Done
        </button>
      }
    >
      <h2 className="display" style={{ fontSize: 20, paddingBottom: 6 }}>
        Add a device
      </h2>
      {!model.relayHasSignIn && state.config !== null ? (
        <InviteWithoutSignIn />
      ) : install ? (
        <>
          <SheetStep number={1} title="Run this in a terminal on the other computer" current>
            <SetupCommand install={install} oneLine />
            <span className="tertiary" style={{ fontSize: 12 }}>
              It installs Handoff and opens a page on that computer, where you approve it.
            </span>
          </SheetStep>
          <SheetStep number={2} title="No browser on it, as over SSH? Enter the code it shows.">
            <CodeField />
          </SheetStep>
        </>
      ) : (
        <span className="tertiary">The relay could not be reached, so the line for another computer is not shown.</span>
      )}
    </Sheet>
  );
}

/**
 * Adding an AI to the computer on show: one line to paste into any AI that Handoff knows, on this
 * computer or another one, and on this computer the AIs installed here that one click connects.
 */
function AddAISheet() {
  const { model, state } = useModel();
  const device = model.shownDevice;
  const isHere = device?.thisComputer ?? true;
  const name = isHere ? here(model.platform) : (device?.name ?? "this computer");
  const install = state.config?.install ?? null;
  const line = model.aiLine;
  // A line is ready when the sheet opens. A code that was used or ran out is made again.
  useEffect(() => {
    void (async () => {
      await model.loadWaitingCodes();
      if (model.state.aiCode === null) await model.makeAICode();
    })();
  }, [model]);
  const close = () => model.set({ addingAI: false });
  return (
    <Sheet
      close={close}
      buttons={
        <button type="button" className="button quiet" onClick={close}>
          Done
        </button>
      }
    >
      <h2 className="display" style={{ fontSize: 20 }}>
        Add an AI
      </h2>
      <span className="secondary">Paste this into the AI, on {name} or another computer. It installs Handoff and gives the AI its own address, with nothing more to approve.</span>
      <WorksWith />
      {install && (
        <>
          {line !== null ? (
            <CopyBox text={line} mono={false} />
          ) : (
            <span className="row secondary" style={{ gap: 8 }}>
              <Spinner />
              Making the invite code…
            </span>
          )}
          <label className="row small secondary" style={{ gap: 6 }}>
            The code works once, and lasts
            {/* A new lifetime makes a new code, and the one before is cancelled. */}
            <select className="lifetime" value={String(state.aiCodeMinutes)} onChange={(event) => void model.setCodeLifetime(event.target.value === "null" ? null : Number(event.target.value))}>
              {CODE_LIFETIMES.map((lifetime) => (
                <option key={lifetime.label} value={String(lifetime.minutes)}>
                  {lifetime.label}
                </option>
              ))}
            </select>
          </label>
        </>
      )}
      {state.waitingCodes.length > 0 && (
        <>
          <span className="label secondary" style={{ paddingTop: 6 }}>
            Codes that wait to be used
          </span>
          <Card rows>
            {state.waitingCodes.map((code) => (
              <div className="row" key={code.id} style={{ gap: 12 }}>
                <span className="small secondary fill">
                  {codeSummary(code)}
                  {code.id === state.aiCode?.id ? ", the one in the line" : ""}
                </span>
                <button type="button" className="button quiet" onClick={() => void model.cancelCode(code.id)}>
                  Cancel
                </button>
              </div>
            ))}
          </Card>
        </>
      )}
      {isHere && state.status?.setUp === true && model.unconnectedHere.length > 0 && (
        <>
          <span className="label secondary" style={{ paddingTop: 6 }}>
            Or connect one that is installed here already:
          </span>
          <Card rows>
            {model.unconnectedHere.map((program) => (
              <NotConnectedLine key={program} program={program} />
            ))}
          </Card>
        </>
      )}
    </Sheet>
  );
}

/** A box for each AI of the request on show. Approving gives each ticked AI its agent. */
function Ticks({ pending }: { pending: PendingApproval }) {
  const { model } = useModel();
  return (
    <Card rows>
      {pending.request.agents.map((asked) => (
        <label className="check" key={asked.agent}>
          <input type="checkbox" checked={pending.ticked.includes(asked.agent)} onChange={(event) => model.tick(asked.agent, event.target.checked)} />
          <span className="label" style={{ whiteSpace: "nowrap" }}>
            {programName(asked.program) ?? asked.agent}
          </span>
          <span className="spacer" />
          <span className="mono tertiary cut" style={{ fontSize: 11 }} title={asked.address}>
            {asked.address}
          </span>
        </label>
      ))}
    </Card>
  );
}

/**
 * Another computer's request, whose code the person entered: the computer it becomes, the code it
 * shows, and a box for each AI found there. Approving gives each ticked AI its agent.
 */
function ApproveSheet() {
  const { model, state } = useModel();
  const [answering, setAnswering] = useState(false);
  const pending = state.approval;
  if (!pending) return null;
  const request = pending.request;
  const answer = (approve: boolean) => {
    setAnswering(true);
    void model.answerHere(approve).finally(() => setAnswering(false));
  };
  return (
    <Sheet
      width={560}
      close={() => model.closeDevicesSheet()}
      buttons={
        <>
          {answering && <Spinner />}
          <button type="button" className="button quiet" disabled={answering} onClick={() => answer(false)}>
            Not me
          </button>
          <button type="button" className="button" disabled={answering || !canApprove(pending)} onClick={() => answer(true)}>
            Approve
          </button>
        </>
      }
    >
      <div className="column" style={{ gap: 6, alignItems: "center", textAlign: "center" }}>
        <span className="secondary" style={{ paddingBottom: 6 }}>
          <ComputerMark here={false} size={30} />
        </span>
        <h2 className="display" style={{ fontSize: 22 }}>
          Add {request.device} to your devices?
        </h2>
        <span className="tertiary select" style={{ fontSize: 12 }}>
          {request.address}
        </span>
        {request.device !== request.asked && (
          <span className="tertiary" style={{ fontSize: 12 }}>
            It asked to be {request.asked}, which is another machine of yours.
          </span>
        )}
      </div>
      <div className="column" style={{ gap: 10, padding: "6px 0" }}>
        <span className="secondary" style={{ textAlign: "center" }}>
          Check that {request.device} shows this code:
        </span>
        <span className="code select">{pending.code}</span>
      </div>
      <span className="label secondary">AIs that get an agent on {request.device}</span>
      {request.maxAgents !== null && <span>Choose up to {request.maxAgents}.</span>}
      <Ticks pending={pending} />
      <span className="warn" style={{ fontSize: 12, textAlign: "center" }}>
        Didn't start this yourself? Choose "Not me". Don't approve it to make it go away.
      </span>
    </Sheet>
  );
}

// ---- people -----------------------------------------------------------------------------------

/** The field where the person asks someone to connect, by their email. */
function ConnectField({ sent }: { sent?: () => void }) {
  const { model } = useModel();
  const [address, setAddress] = useState("");
  const send = () => {
    if (!address.includes("@")) return;
    const to = address.trim();
    setAddress("");
    void model.connect(to);
    sent?.();
  };
  return (
    <div className="row">
      <input className="field" type="email" placeholder="Their work email" value={address} onChange={(event) => setAddress(event.target.value)} onKeyDown={(event) => event.key === "Enter" && send()} />
      <button type="button" className="button" disabled={!address.includes("@")} onClick={send}>
        Send request
      </button>
    </div>
  );
}

/** A person's circle with their initials, or the first letter of their email. */
function Avatar({ person }: { person: Person }) {
  const words = (person.name ?? "").split(" ").filter(Boolean);
  const letters = words.length === 0 ? person.email.slice(0, 1) : words.slice(0, 2).map((word) => [...word][0]).join("");
  return <span className="avatar person">{letters.toUpperCase()}</span>;
}

/**
 * The people the person's AIs exchange work with: the requests that wait for the person, their
 * contacts, and the requests they sent. Asking someone is a sheet.
 */
function People() {
  const { model, state } = useModel();
  const [connecting, setConnecting] = useState(false);
  const [confirming, setConfirming] = useState<Person | null>(null);
  const [removing, setRemoving] = useState<Person | null>(null);
  const people = state.people;
  const nobody = people.contacts.length === 0 && people.incoming.length === 0 && people.outgoing.length === 0;
  return (
    <>
      {nobody ? (
        <Empty icon="person" title="No one yet" text="Send someone a request. Once they accept, your AIs and theirs can message each other." action={{ title: "Connect someone", run: () => setConnecting(true) }} />
      ) : (
        <Page title="People" action={{ title: "Connect someone", run: () => setConnecting(true) }}>
          {people.incoming.length > 0 && (
            <Card>
              <span className="label">Requests</span>
              {people.incoming.map((person) => (
                <div className="row" key={person.email}>
                  <span className="tertiary">
                    <Icon name="person" size={14} />
                  </span>
                  <span className="select cut" style={{ fontWeight: 500 }}>
                    {person.email}
                  </span>
                  {person.name && <span className="secondary cut">“{person.name}”</span>}
                  <VerifiedMark verified={person.verified} />
                  <span className="spacer" />
                  <button type="button" className="button quiet" onClick={() => void model.answer(person.email, false)}>
                    Decline
                  </button>
                  {/* Someone who signed in proved the address. Anyone else is confirmed by the person first. */}
                  <button type="button" className="button" onClick={() => (person.verified === true ? void model.answer(person.email, true) : setConfirming(person))}>
                    Accept
                  </button>
                </div>
              ))}
            </Card>
          )}
          {(people.contacts.length > 0 || people.outgoing.length > 0) && (
            <Card>
              <span className="label">Contacts</span>
              {people.contacts.map((person) => (
                <ContactRow key={person.email} person={person} remove={() => setRemoving(person)} />
              ))}
              {people.outgoing.map((person) => (
                <div className="row" style={{ gap: 10 }} key={person.email}>
                  <Avatar person={person} />
                  <div className="column" style={{ gap: 2 }}>
                    <span className="label select cut">{person.email}</span>
                    <span className="tertiary" style={{ fontSize: 12 }}>
                      Waiting for them to accept
                    </span>
                  </div>
                </div>
              ))}
            </Card>
          )}
        </Page>
      )}
      {connecting && (
        <Sheet
          width={460}
          close={() => setConnecting(false)}
          buttons={
            <button type="button" className="button quiet" onClick={() => setConnecting(false)}>
              Cancel
            </button>
          }
        >
          <h2 className="display" style={{ fontSize: 20 }}>
            Connect with someone
          </h2>
          <span className="secondary">They get a request. Once they accept, your AIs and theirs can message each other.</span>
          <ConnectField sent={() => setConnecting(false)} />
        </Sheet>
      )}
      {confirming && (
        <Question
          title={`Accept ${confirming.email} as a contact?`}
          text="This address is not verified. Accept only when you know the request is from them, for example because they told you through another channel."
          confirm={{ title: "Accept", run: () => void model.answer(confirming.email, true) }}
          close={() => setConfirming(null)}
        />
      )}
      {removing && (
        <Question title={`Remove ${removing.email}?`} text="Neither of you can message the other until you connect again." danger confirm={{ title: "Remove", run: () => void model.remove(removing.email) }} close={() => setRemoving(null)} />
      )}
    </>
  );
}

/** A contact: who they are, how many AIs they have, and the full address of each when opened. */
function ContactRow({ person, remove }: { person: Person; remove: () => void }) {
  const [open, setOpen] = useState(false);
  const named = person.name ? person.name : null;
  const agents = person.agents ?? [];
  return (
    <div className="column" style={{ gap: 6, padding: "2px 0" }}>
      <div className="row" style={{ gap: 10 }}>
        <Avatar person={person} />
        <div className="column" style={{ gap: 2 }}>
          <div className="row" style={{ gap: 6 }}>
            <span className="label select cut">{named ?? person.email}</span>
            {person.verified === true && <span className="dot" style={{ background: "var(--success)" }} title="They signed in, so this address is theirs" />}
          </div>
          <span className="tertiary cut" style={{ fontSize: 12 }}>
            {[named === null ? null : person.email, person.agents ? ais(person.agents.length) : null].filter(Boolean).join(" · ")}
          </span>
        </div>
        <span className="spacer" />
        {agents.length > 0 && (
          <button type="button" className="tertiary" title={open ? "Hide their AIs' addresses" : "Show their AIs' addresses"} aria-expanded={open} onClick={() => setOpen(!open)} style={{ transform: open ? "rotate(90deg)" : undefined, display: "grid", placeItems: "center", width: 22, height: 22 }}>
            <Drawn name="chevron" size={13} weight={2.4} />
          </button>
        )}
        <Menu items={[{ title: "Remove…", danger: true, run: remove }]} />
      </div>
      {/* One line each, because a full address is long and a person can have ten agents. */}
      {open &&
        agents.map((agent) => (
          <div className="row" style={{ gap: 6, paddingLeft: 42 }} key={agent.address}>
            <span className="mono secondary select cut" style={{ fontSize: 11 }}>
              {agent.address}
            </span>
            {agent.default && <Pill text="default" tone="brand" title={`A message to ${person.email} reaches this agent`} />}
          </div>
        ))}
    </div>
  );
}

// ---- this computer and other computers --------------------------------------------------------

/**
 * This computer before it has an agent: what setting it up does, and the button that starts it.
 * Without the client, which everything here goes through, the command that installs it.
 */
function ThisComputerSetup() {
  const { model, state } = useModel();
  const platform = model.platform;
  const found = model.programsHere.map((program) => programName(program) ?? program);
  const pending = state.approval;
  const asking = state.status?.asking;
  if (state.clientProblem?.kind === "notInstalled") {
    return (
      <>
        <span className="secondary">
          Handoff's command-line client is not on {here(platform)} yet. Install it in a terminal, then set {here(platform)} up here.
        </span>
        {state.config?.install && <CopyBox text={state.config.install.command} />}
      </>
    );
  }
  if (pending?.thisComputer) return <ApproveHere pending={pending} />;
  if (state.settingUp) {
    return (
      <div className="row">
        <Spinner />
        <span className="secondary">Approve {here(platform)} on the page in your browser. This waits up to ten minutes.</span>
      </div>
    );
  }
  if (asking) {
    // An AI here asked, and stopped waiting. The person approves it here, or on the page.
    return (
      <>
        <span className="secondary">
          An AI here asked to set {here(platform)} up, with the code {asking.code}.
        </span>
        {state.signedIn || model.canSignIn ? (
          // setUpHere signs the person in first when needed, and reviews the request that waits.
          <button type="button" className="button start" onClick={() => void model.setUpHere()}>
            Review and approve
          </button>
        ) : (
          <button type="button" className="button start" onClick={() => model.openWaitingRequest()}>
            Open the page
          </button>
        )}
      </>
    );
  }
  if (model.relayHasSignIn) {
    return (
      <>
        <span className="secondary">
          {found.length === 0 ? `No AI was found on ${here(platform)}. Setting it up gives it one agent, and an AI you install later shows up here.` : `Handoff found ${spoken(found)} on ${here(platform)}. Each AI you approve gets its own address.`}
        </span>
        <button type="button" className="button start" onClick={() => void model.setUpHere()}>
          Set up {here(platform)}
        </button>
      </>
    );
  }
  return (
    <>
      <span className="secondary">This relay makes accounts without sign-in. Set {here(platform)} up in a terminal:</span>
      <CopyBox text={`${CLIENT} setup --email <your email> --relay ${shellAddress(state.relay)}`} />
    </>
  );
}

/**
 * A machine's request, as the relay shows it to the person: the computer it becomes, and a box
 * for each AI found there. Approving gives each ticked AI its agent.
 */
function ApproveHere({ pending }: { pending: PendingApproval }) {
  const { model } = useModel();
  const [answering, setAnswering] = useState(false);
  const request = pending.request;
  const becomes = pending.thisComputer
    ? `${here(model.platform, true)} becomes your computer ${request.address}.`
    : `A computer asks to be your computer ${request.address}. Approve it only if it shows the code ${pending.code}, and you set it up yourself just now.`;
  const renamed = request.device === request.asked ? "" : ` It asked to be ${request.asked}, which is another machine of yours.`;
  const count = pending.ticked.length;
  const answer = (approve: boolean) => {
    setAnswering(true);
    void model.answerHere(approve).finally(() => setAnswering(false));
  };
  return (
    <>
      <span className="secondary">
        {becomes}
        {renamed} Tick the AIs that get an agent.
      </span>
      {request.maxAgents !== null && <span>Choose up to {request.maxAgents}.</span>}
      <Ticks pending={pending} />
      <div className="row">
        {answering ? (
          <Spinner />
        ) : (
          <>
            <button type="button" className="button" disabled={!canApprove(pending)} onClick={() => answer(true)}>
              {count === 0 ? "Tick an AI to approve" : `Approve ${count} agent${count === 1 ? "" : "s"}`}
            </button>
            <button type="button" className="button quiet" onClick={() => answer(false)}>
              Decline
            </button>
          </>
        )}
      </div>
    </>
  );
}

/**
 * How another computer joins: the command to paste into a terminal there, and, for one without a
 * browser, the code it shows, which the person approves here.
 */
function AddComputer() {
  const { model, state } = useModel();
  const install = state.config?.install ?? null;
  const pending = state.approval;
  if (!model.relayHasSignIn && state.config !== null) return <InviteWithoutSignIn />;
  if (!install) return <span className="tertiary">The relay could not be reached, so the line for another computer is not shown.</span>;
  return (
    <>
      <span className="secondary">On each of your other computers, paste this into a terminal. It installs Handoff and opens a page on that computer, where you approve it.</span>
      <SetupCommand install={install} />
      <span className="secondary">A computer without a browser, as over SSH, shows a code instead. Enter it here to approve that computer.</span>
      {pending && !pending.thisComputer ? (
        <ApproveHere pending={pending} />
      ) : (
        <>
          <CodeField />
          {state.approvedElsewhere !== null && <span className="secondary">{state.approvedElsewhere}</span>}
        </>
      )}
    </>
  );
}

/**
 * The command that sets up another computer, to copy. A Windows computer runs another one, in
 * PowerShell, so on a relay that has it the person says which system the other computer runs.
 */
function SetupCommand({ install, oneLine = false }: { install: { command: string; windows: string | null }; oneLine?: boolean }) {
  const { state } = useModel();
  const [windows, setWindows] = useState(false);
  if (install.windows === null) return <CopyBox text={setupCommand(install.command, state.relay)} oneLine={oneLine} />;
  return (
    <>
      <div className="choices">
        <button type="button" className={`choice ${windows ? "" : "on"}`} onClick={() => setWindows(false)}>
          macOS or Linux
        </button>
        <button type="button" className={`choice ${windows ? "on" : ""}`} onClick={() => setWindows(true)}>
          Windows
        </button>
      </div>
      <CopyBox text={windows ? windowsSetupCommand(install.windows, state.relay) : setupCommand(install.command, state.relay)} oneLine={oneLine} />
    </>
  );
}

/** On a relay without sign-in, how another computer joins: an invite made here, in a terminal. */
function InviteWithoutSignIn() {
  return (
    <>
      <span className="secondary">This relay makes accounts without sign-in. To add a computer, run this in a terminal here with a name for it, and follow what it prints:</span>
      <CopyBox text={`${CLIENT} agents invite <a name for that computer>`} />
    </>
  );
}

/** The field for the code that a computer without a browser shows, whose request the person then reviews here. */
function CodeField() {
  const { model } = useModel();
  const [code, setCode] = useState("");
  const typed = linkCode(code);
  const go = () => {
    if (typed === null) return;
    setCode("");
    void model.reviewCode(typed);
  };
  return (
    <div className="row">
      <input className="field mono" placeholder="ABCD-EFGH" value={code} onChange={(event) => setCode(event.target.value)} onKeyDown={(event) => event.key === "Enter" && go()} />
      <button type="button" className="button quiet" disabled={typed === null} onClick={go}>
        Continue
      </button>
    </div>
  );
}

// ---- settings ---------------------------------------------------------------------------------

function Settings() {
  const { model, state } = useModel();
  const platform = model.platform;
  const status = state.status;
  const update = state.update;
  const [restoring, setRestoring] = useState(false);
  return (
    <Page title="Settings">
      {state.clientProblem && (
        <Card>
          <span className="label">The handoff client gave no answer</span>
          <span className="warn">{problemText(state.clientProblem, platform)}</span>
        </Card>
      )}

      <Card>
        <span className="label">Account</span>
        {state.email !== null ? (
          <div className="row">
            {/* Signed out, the address is who this computer is set up as, which its client knows without sign-in. */}
            {!state.signedIn && <span className="secondary">{here(platform, true)} is set up as</span>}
            <span className="select cut">{state.email}</span>
            {state.signedIn ? <Pill text="Signed in" tone="good" /> : model.relayHasSignIn && <Pill text="Not signed in" />}
            <span className="spacer" />
            {state.signedIn && (
              <button type="button" className="button quiet" onClick={() => void model.signOut()}>
                Sign out
              </button>
            )}
          </div>
        ) : (
          <span className="secondary">Handoff is not set up on {here(platform)} yet.</span>
        )}
        {!state.signedIn && model.canSignIn && (
          <button type="button" className="button start" style={{ alignSelf: "flex-start" }} onClick={() => model.set({ signingIn: true })}>
            Sign in
          </button>
        )}
      </Card>

      {/* Second, so that what a check for updates finds is on show without scrolling. */}
      <Card>
        <span className="label">Version</span>
        <div className="row">
          <UpdateLine state={update} mine={model.launch.version} />
          <span className="spacer" />
          {update.kind === "checking" || update.kind === "installing" || update.kind === "installed" ? (
            <Spinner />
          ) : update.kind === "available" ? (
            <button type="button" className="button" onClick={() => void model.installUpdate()}>
              Update to {update.latest}
            </button>
          ) : (
            <button type="button" className="button quiet" onClick={() => void model.checkForUpdates()}>
              Check for updates
            </button>
          )}
        </div>
      </Card>

      <Card>
        <span className="label">Notices</span>
        <span className="secondary">How your agents and you hear about a new message.</span>
        {(status?.hooks ?? [])
          .filter((hook) => hook.present)
          .map((hook) => (
            <Switch key={hook.program} label={`Tell ${hook.name} sessions about new messages`} on={hook.on} change={(on) => void model.setHook(hook, on)} />
          ))}
        <Switch label="Watch for messages in the background" on={status?.watcher.service ?? false} change={(on) => void model.setWatcher(on)} />
        {state.noticesOff && status?.watcher.service === true && (
          <div className="row">
            <span className="warn">Notifications for Handoff are switched off in the system's settings, so a new message shows only as a number in the tray.</span>
            <span className="spacer" />
            <button type="button" className="button quiet" onClick={() => void model.backend.openNoticeSettings()}>
              Open the settings
            </button>
          </div>
        )}
        <Switch label="Open Handoff at login" on={status?.menu.atLogin ?? false} change={(on) => void model.setOpenAtLogin(on)} />
        {state.loginItemOff && status?.menu.atLogin === true && (
          <div className="row">
            <span className="warn">Handoff is switched off in Login Items in System Settings, so it does not open at login. Switch it on there, under Allow in the Background.</span>
            <span className="spacer" />
            <button type="button" className="button quiet" onClick={() => void model.backend.openLoginItems()}>
              Open Login Items
            </button>
          </div>
        )}
      </Card>

      <Card>
        <span className="label">Relay</span>
        <span className="mono select">{state.relay}</span>
        <span className="secondary">
          Version {state.config?.version ?? "unknown"}. {model.relayHasSignIn ? "People sign in to make an account." : "Accounts are made without sign-in, so addresses are not verified."}
        </span>
      </Card>

      <Card>
        <span className="label">Logs</span>
        <span className="secondary">When something goes wrong, export a report for whoever helps you. It says what Handoff on {here(platform)} did, and has none of your messages, tokens or keys.</span>
        <div className="row">
          {state.exportedLogs !== null && (
            <span className="mono select cut" title={state.exportedLogs}>
              {state.exportedLogs}
            </span>
          )}
          <span className="spacer" />
          {state.exportedLogs !== null && (
            <button type="button" className="button quiet" onClick={() => void model.backend.reveal(state.exportedLogs!)}>
              Show the file
            </button>
          )}
          <button type="button" className="button quiet" onClick={() => void model.exportLogs()}>
            Export logs
          </button>
        </div>
      </Card>

      <Card>
        <div className="row" style={{ gap: 12 }}>
          <div className="column fill" style={{ gap: 2 }}>
            <span className="label">Restore to factory settings</span>
            <span className="secondary">Removes {here(platform)} from your account and signs you out.</span>
          </div>
          {state.resetting && <Spinner />}
          <button type="button" className="button quiet danger-text" disabled={state.resetting} onClick={() => setRestoring(true)}>
            Restore…
          </button>
        </div>
      </Card>
      {restoring && (
        <Question
          title={`Restore ${here(platform)} to factory settings?`}
          text={`${here(platform, true)} and its agents leave your account, and their keys and conversations here are forgotten. You're signed out and can set it up again. Your other computers and contacts stay.`}
          confirm={{ title: "Restore", run: () => void model.factoryReset() }}
          danger
          close={() => setRestoring(false)}
        />
      )}
    </Page>
  );
}

/** What the Version card says about this app and the latest release. */
function UpdateLine({ state, mine }: { state: UpdateState; mine: string }) {
  const { model } = useModel();
  switch (state.kind) {
    case "unknown":
      return <span className="secondary">Handoff {mine}</span>;
    case "checking":
      return <span className="secondary">Handoff {mine}. Looking for a newer release…</span>;
    case "current":
      return <span className="secondary">{state.latest === mine ? `Handoff ${mine} is the latest release.` : `Handoff ${mine}. The latest release is ${state.latest}, so there is nothing to update.`}</span>;
    case "available":
      return (
        <span>
          Handoff {state.latest} is out. {here(model.platform, true)} has {mine}.
        </span>
      );
    case "installing":
      return <span className="secondary">Installing Handoff {state.latest}. The app reopens when it is done.</span>;
    case "installed":
      return <span className="secondary">Handoff {state.latest} is installed. Reopening…</span>;
    case "failed":
      return <span className="warn select">{state.why}</span>;
  }
}
