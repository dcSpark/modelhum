// Everything a sender wrote is drawn as plain text. Nothing in a message is a link, a command,
// or markup to this app.

import { APPEARANCES, appearance, setAppearance, type Appearance } from "./appearance.ts";
import { useEffect, useState, type ReactNode } from "react";
import { PROGRAM_ICONS } from "./program-icons.ts";
import { AccountPage } from "./account-view.tsx";
import { Channels } from "./channels-view.tsx";
import { Faq } from "./faq-view.tsx";
import { FeedbackOffer, FeedbackSheet } from "./feedback-view.tsx";
import { HowToUseIt } from "./how-view.tsx";
import {
  ago,
  ais,
  aiName,
  backTo,
  CLIENT,
  CODE_LIFETIMES,
  codeSummary,
  doctorParagraphs,
  here,
  joinsAs,
  nameProblem,
  parseRelayUrl,
  problemText,
  relayHostOf,
  routeLabel,
  routes,
  sameRelay,
  PROGRAMS,
  programName,
  SECTIONS,
  selectionLimit,
  canApprove,
  owesTerms,
  shellAddress,
  spoken,
  stepOptional,
  stepTitle,
  type AgentRow,
  type DeviceGroup,
  type ContactNewKeys,
  type DoctorLine,
  type Listed,
  type OnboardingStep,
  type PendingApproval,
  type Section,
  type StepState,
  type UpdateState,
  addAgentCommand,
  addAgentPrompt,
  cloudPrompt,
} from "./model.ts";
import { SignInSheet } from "./signin-view.tsx";
import type { AgentPublicKeys, ContactKeys, ContactTrust, DeviceNewKeys, KeyState, JoinRequest, Person, WakeLimit } from "./types.ts";
import { BrandMark, Card, ComputerMark, CopyBox, CopyButton, Drawn, Empty, Icon, Menu, MiddleCut, Page, Pill, ProgramMark, Question, Sheet, Spinner, StepNumber, Switch, Toast, useModel, VerifiedMark, VersionLabel, when, WorksWith } from "./ui.tsx";
import privacy from "../../legal/privacy-policy.md" with { type: "text" };
import terms from "../../legal/terms-of-service.md" with { type: "text" };
import { MarkdownSheet } from "./markdown-view.tsx";
import { Welcome, WelcomeIntro } from "./welcome-view.tsx";
import { COMMAND, FLAVOR } from "../../client/src/flavor.ts";
import type { CloudProgram } from "../../relay/src/cloud.ts";

export function Root() {
  const { model, state } = useModel();
  return (
    <>
      <div className="drag" data-tauri-drag-region />
      {!state.loaded ? (
        <div className="empty" style={{ height: "100%" }}><Spinner /></div>
      ) : model.accountHidden && (!state.onboarding || state.status?.setUp) ? (
        <AccountSignIn />
      ) : state.onboarding ? (
        <Onboarding />
      ) : (
        <div className="window">
          <Sidebar />
          <main className="content"><SectionView section={state.section} /></main>
        </div>
      )}
      {state.loaded && !model.accountHidden && model.devicesSheet === "addDevice" && <AddDeviceSheet />}
      {state.signingIn && <SignInSheet />}
      {!model.accountHidden && state.finishingInClaude && <FinishInClaudeSheet />}
      {!model.accountHidden && state.feedback !== null && <FeedbackSheet form={state.feedback} />}
      {state.loaded && !state.resetting && model.setUpForAnother !== null && <OtherAccountSheet setUpFor={model.setUpForAnother} />}
      {state.problem !== null && state.loaded && <Question title={`${FLAVOR.app} could not do that`} text={state.problem} close={() => model.set({ problem: null })} />}
      {state.problem === null && state.loaded && !model.accountHidden && state.newKeys[0] && <NewKeysQuestion key={state.newKeys[0].device} asked={state.newKeys[0]} />}
      {state.problem === null && state.loaded && !model.accountHidden && !state.newKeys[0] && state.contactNewKeys && <ContactNewKeysQuestion asked={state.contactNewKeys} />}
      {state.problem === null && state.loaded && !model.accountHidden && !state.contactNewKeys && state.contactKeys && <ContactKeysSheet keys={state.contactKeys} />}
      <Toast title="One more step" text={state.notice} close={() => void model.closeNotice()} />
    </>
  );
}

function AccountSignIn() {
  const { model, state } = useModel();
  if (model.setUpForAnother !== null && !state.resetting) return null;
  if (state.resetting || model.checkingAccount) return <div className="empty" style={{ height: "100%" }}><Spinner /></div>;
  return (
    <main className="empty signed-out" style={{ height: "100%" }}>
      <BrandMark size={48} />
      <h1 className="display" style={{ fontSize: 24 }}>{FLAVOR.app}</h1>
      {state.signedIn ? (
        <>
          <p className="secondary">Could not confirm your account.</p>
          <button type="button" className="button" onClick={() => void model.refresh()}>Try again</button>
          <button type="button" className="link" onClick={() => void model.signOut()}>Sign out</button>
        </>
      ) : model.canSignIn ? (
        <>
          <p className="secondary">Sign in to see your channels, devices, and contacts.</p>
          <button type="button" className="button" onClick={() => model.set({ signingIn: true })}>Sign in</button>
        </>
      ) : (
        <>
          <p className="secondary">{state.signInRefused ?? "Sign-in is unavailable."}</p>
          <button type="button" className="button" onClick={() => void model.refresh()}>Try again</button>
          <RelayCard compact />
        </>
      )}
      {!state.signedIn && <LocalReset />}
    </main>
  );
}

function LocalReset({ signOut = false }: { signOut?: boolean }) {
  const { model } = useModel();
  const [confirmation, setConfirmation] = useState<string | null>(null);
  const current = model.localResetConfirmation;
  if (!current) return null;
  const close = () => setConfirmation(null);
  return (
    <>
      <button type="button" className={signOut ? "button quiet" : "link"} onClick={() => setConfirmation(current)}>
        {signOut ? "Sign out…" : `Reset ${FLAVOR.app}…`}
      </button>
      {confirmation === current && (
        <Sheet
          close={close}
          buttons={
            <>
              <button type="button" className="button quiet" onClick={signOut ? () => void model.signOut() : close}>
                {signOut ? "Sign out only" : "Cancel"}
              </button>
              <button type="button" className="button" style={{ background: "var(--danger)" }} onClick={() => void model.resetLocalAndSignOut(confirmation)}>
                {signOut ? "Reset and sign out" : "Reset"}
              </button>
            </>
          }
        >
          <h2 className="display sheet-title">Reset {FLAVOR.app} on {here(model.platform)}?</h2>
          <span className="secondary">
            This permanently deletes the {FLAVOR.app} setup, keys, and conversations on {here(model.platform)}. Your accounts and other computers stay unchanged.
          </span>
          <span className="secondary">After the reset, you can sign in with any account.</span>
        </Sheet>
      )}
    </>
  );
}

function OtherAccountSheet({ setUpFor }: { setUpFor: string }) {
  const { model, state } = useModel();
  const name = here(model.platform);
  const signOut = () => void model.signOut();
  if (!model.onSetupRelay) {
    return (
      <Sheet close={signOut} buttons={<LocalReset signOut />}>
        <h2 className="display sheet-title">{here(model.platform, true)} uses a different relay</h2>
        <span className="secondary" style={{ overflowWrap: "anywhere" }}>Sign out to use the original relay, or reset {FLAVOR.app} here to start over.</span>
      </Sheet>
    );
  }
  return (
    <Sheet
      close={signOut}
      buttons={
        <>
          <LocalReset signOut />
          <button type="button" className="button" style={{ background: "var(--danger)" }} onClick={() => void model.setUpForSignedIn()}>Switch accounts</button>
        </>
      }
    >
      <h2 className="display sheet-title" style={{ overflowWrap: "anywhere" }}>
        Switch {name} to {state.email}?
      </h2>
      <span className="secondary" style={{ overflowWrap: "anywhere" }}>
        Switching permanently deletes the {FLAVOR.app} keys and conversations for <strong>{setUpFor}</strong> on {name}.
      </span>
      <span className="secondary">You can finish setup without signing in to the old account. The old account may still list {name}.</span>
    </Sheet>
  );
}

function SectionView({ section }: { section: Section }) {
  switch (section) {
    case "welcome":
      return <Welcome />;
    case "how":
      return <HowToUseIt />;
    case "faq":
      return <Faq />;
    case "channels":
      return <Channels />;
    case "devices":
      return <Devices />;
    case "people":
      return <People />;
    case "settings":
      return <Settings />;
    case "doctor":
      return <Doctor />;
    case "account":
      return <AccountPage />;
  }
}

// ---- sidebar ----------------------------------------------------------------------------------

const SECTION_ICONS: Record<Listed, ReactNode> = {
  welcome: <Drawn name="mark" weight={1.65} />,
  how: <Icon name="info" />,
  channels: <Icon name="conversations" />,
  devices: <Drawn name="laptop" weight={1.65} />,
  people: <Icon name="person" />,
  settings: <Icon name="settings" />,
};

function Sidebar() {
  const { model, state } = useModel();
  const marked = backTo(state.section) ?? state.section;
  const badge = (section: Section) => (section === "channels" ? model.roomJoinsWaiting : section === "devices" ? (model.thisComputerWaits ? 1 : 0) + model.joinsToAnswer.length : section === "people" ? model.waiting : 0);
  return (
    <nav className="sidebar">
      <div className="brand">
        <BrandMark />
        {FLAVOR.app}
      </div>
      {SECTIONS.map((section) => (
        <button type="button" key={section.id} className={`nav ${marked === section.id ? "on" : ""}`} onClick={() => model.openSection(section.id)}>
          {SECTION_ICONS[section.id]}
          {section.title}
          {badge(section.id) > 0 && <span className="count">{badge(section.id)}</span>}
        </button>
      ))}
      {model.launch.canSendFeedback && (
        <button type="button" className="nav last" onClick={() => model.openFeedback()}>
          <Icon name="edit" />
          Send feedback
        </button>
      )}
      <div className="account">
        {state.email !== null && (
          <>
            {/* Signed out, these are who this computer is set up as, which its client knows without sign-in. */}
            {!state.signedIn && <span className="small tertiary">{here(model.platform, true)} is set up as</span>}
            {state.name && <span className="who">{state.name}</span>}
            <MiddleCut className="small tertiary" style={{ maxWidth: "100%" }} title={state.email} text={state.email} />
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
        <div className="row" style={{ gap: 10 }}>
          <BrandMark size={32} />
          <span className="display" style={{ fontSize: 18 }}>
            {FLAVOR.app}
          </span>
        </div>
        <div className="onboarding-welcome">
          <WelcomeIntro />
        </div>
        <div className="column onboarding-setup-head" style={{ gap: 4 }}>
          <h1 className="display" style={{ fontSize: 22 }}>
            Set up {FLAVOR.app}
          </h1>
          <span className="secondary">
            Messages are encrypted on {here(model.platform)}, so the relay in between can't read them.
          </span>
        </div>
        <RelayCard compact />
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
            {line(`Sign in with your work email. ${FLAVOR.app} knows you by it.`)}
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
        const { claudeChats: steps = null, claudeExtension: extension = null } = app.status ?? {};
        return (
          <>
            {line(agents.length === 0 ? `${here(platform, true)} is your computer ${computer}.` : `${here(platform, true)} is your computer ${computer}, with agents for ${spoken(agents)}.`)}
            {extension === "added" && line(`Claude chats have ${FLAVOR.app} too, while Claude Desktop is open.`)}
            {extension === "missing" && (
              <>
                {line(`Do you use Claude chats or Cowork in Claude Desktop? Add ${FLAVOR.app} there too.`)}
                <AddToClaudeChats />
              </>
            )}
            {steps && (
              <>
                {line(extension === "missing" ? `To use ${FLAVOR.app} in Claude web, add the plugin to your Claude account.` : `Chats in Claude Desktop do not get ${FLAVOR.app} from ${here(platform)}. To use it there, add the plugin to your Claude account.`)}
                <button type="button" className={extension === "missing" ? "link start" : "button quiet start"} onClick={() => void model.backend.open(steps)}>
                  Show the steps
                </button>
              </>
            )}
          </>
        );
      }
      case "otherComputers":
        return state === "later" ? line(`Once ${here(platform)} is set up, add your other computers here.`) : <AddComputer />;
      case "people":
        if (state === "later") return line(`Once ${here(platform)} is set up, connect with the people you work with.`);
        return (
          <>
            {line(`Tell your AI whom to reach, such as: "Connect me on ${FLAVOR.app} with ana@example.com." Or send them a request here.`)}
            <ConnectField />
          </>
        );
    }
  };
  const optional = stepOptional(step);
  return (
    <Card className={state === "later" ? "later" : state === "current" ? "current" : ""}>
      <div className="row" style={{ gap: 10 }}>
        {state === "done" ? (
          <span className="good">
            <Icon name="check" size={24} />
          </span>
        ) : (
          <StepNumber number={number} current={state === "current" && !optional} />
        )}
        <span style={{ fontSize: 15, fontWeight: 600 }}>{stepTitle(step, platform)}</span>
        {optional && <Pill text="Optional" />}
      </div>
      {content()}
    </Card>
  );
}

function Devices() {
  const { model, state } = useModel();
  const platform = model.platform;
  const [change, setChange] = useState<DeviceChange | null>(null);
  const devices = model.devices;
  const email = state.status?.email ?? state.email;
  const sheet = model.devicesSheet;
  return (
    <div className="devices scroll fill">
      <div className="inner">
        <h1 className="display page-title">My Devices</h1>
        {state.joins.length > 0 && <JoinsCard />}
        {state.joinsProblem !== null && <span className="small tertiary as-written">{FLAVOR.app} could not list the computers that ask to join: {state.joinsProblem}</span>}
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
          <div className="column" style={{ gap: 16 }}>
            <DeviceHeader name={state.status?.device ?? here(platform, true)} here address={null} />
            <Card>
              <ThisComputerSetup />
            </Card>
          </div>
        )}
        {model.devicesToApprove.length > 1 && (
          <Card>
            <ApproveOthers />
          </Card>
        )}
        <div className="device-map">
          {devices.map((device) => <DeviceSection key={`${state.status?.email}/${device.name}`} device={device} change={setChange} />)}
          <button type="button" className="add-device-tile" onClick={() => model.set({ addingDevice: true })}>
            <Icon name="plus" size={26} />
            Add a device
          </button>
        </div>
        {email && devices.length > 0 && (
          <details className="routing-options">
            <summary>Default AIs and addresses</summary>
            <RoutingCard email={email} />
          </details>
        )}
        {/* The client makes these changes as one of this computer's agents, and there is none yet. */}
        {!model.hasAgentHere && model.devices.length > 0 && <span className="tertiary">Once {here(platform)} is set up, you can rename your AIs here and choose which one each address reaches.</span>}
      </div>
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
      {sheet === "approve" && <ApproveSheet />}
      {sheet === "addAI" && <AddAISheet />}
    </div>
  );
}

/** The one place where the defaults change: each of the person's shorter addresses, the AI it reaches, and Change (rules A-4 and A-7). */
function RoutingCard({ email }: { email: string }) {
  const { model } = useModel();
  return (
    <Card>
      <span className="secondary">Choose which AI receives messages sent to your email or a device address.</span>
      <div className="routes">
        {routes(email, model.devices).map((route) => (
          <div className="route" key={route.address}>
            <span className="mono select" style={{ fontSize: 12, overflowWrap: "anywhere" }}>
              {route.address}
            </span>
            <span className="tertiary">→</span>
            <span className={route.reaches === "" ? "tertiary" : ""}>{route.reaches === "" ? "Unknown" : route.reaches}</span>
            {/* The client makes this change as one of this computer's agents. */}
            {model.hasAgentHere && route.choices.length > 0 ? (
              <Menu label="Change" items={route.choices.map((agent) => ({ title: routeLabel(route, agent), ticked: agent === route.current, run: agent === route.current ? undefined : () => void model.makeDefault(agent, route.of) }))} />
            ) : (
              <span />
            )}
          </div>
        ))}
      </div>
    </Card>
  );
}

/** A computer's name, large, with its mark and its address: here, this computer before it is set up. */
function DeviceHeader({ name, here: isHere, address }: { name: string; here: boolean; address: string | null }) {
  const { model } = useModel();
  return (
    <div className="row top" style={{ gap: 12 }}>
      <span className="secondary" style={{ paddingTop: 2 }}>
        <ComputerMark here={isHere} size={28} />
      </span>
      <div className="column" style={{ gap: 4 }}>
        <div className="row" style={{ gap: 10 }}>
          <h2 className="display select cut" style={{ fontSize: 24 }}>
            {name}
          </h2>
          {isHere && <Pill text={here(model.platform, true)} tone="good" />}
        </div>
        {address !== null && <span className="mono tertiary select cut">{address}</span>}
      </div>
    </div>
  );
}

/** A change to an agent or a device that the person is asked about before it is made. */
type DeviceChange = { kind: "renameAgent" | "removeAgent"; agent: AgentRow } | { kind: "renameDevice" | "removeDevice"; device: string };

function DeviceSection({ device, change }: { device: DeviceGroup; change: (wanted: DeviceChange) => void }) {
  const { model, state } = useModel();
  const [details, setDetails] = useState(false);
  const [adding, setAdding] = useState(false);
  const email = state.status?.email ?? state.email ?? "";
  const version = model.versionSaid(email, device.name);
  const [pending, setPending] = useState(false);
  const [reply, setReply] = useState<{ ok: boolean; text: string } | null>(null);
  const notApproved = device.agents.filter((agent) => agent.approved === false).map((agent) => agentLabel(agent, device));
  const [approving, setApproving] = useState(false);
  const cloud = programName(device.cloud);
  const [updating, setUpdating] = useState(false);
  const chats = device.thisComputer && state.status?.claudeExtension === "added";
  const approve = () => {
    setApproving(true);
    void model.approveDevices([device.name]).finally(() => setApproving(false));
  };
  async function request(command: "version" | "update") {
    setPending(true);
    try {
      setReply(await model.deviceCommand(device.name, command));
    } catch {
      setReply({ ok: false, text: "Could not contact this computer." });
    } finally {
      setPending(false);
    }
  }
  return (
    <section className="device-tree" aria-label={device.name}>
      <div className="row device-root">
        <span className="machine-icon">
          <ComputerMark here={device.thisComputer} size={20} />
        </span>
        <div className="column fill">
          <h2 className="display select">{device.name}</h2>
          <span className="small secondary">
            {device.thisComputer && `${here(model.platform, true)} · `}{cloud !== null && "In the cloud · "}{ais(device.agents.length + (chats ? 1 : 0))}
            {device.approval && " · "}
            {device.approval === "approved" && (
              <span className="device-approval" title="It can start AI sessions on the computer you are using. AIs on that computer act on its messages without asking you.">
                <Icon name="check" size={11} /> Approved
              </span>
            )}
            {device.approval === "notApproved" && <span className="device-approval warn">Not approved</span>}
          </span>
        </div>
        <button className="link" aria-expanded={details} onClick={() => setDetails(!details)}>{details ? "Hide details" : "Details"}</button>
        {model.hasAgentHere && (
          <Menu items={[
            ...(cloud !== null ? [{ title: "Update…", run: () => setUpdating(true) }] : !device.thisComputer ? [
              { title: "Check version", run: pending ? undefined : () => void request("version") },
              { title: "Check for updates now", run: pending ? undefined : () => void request("update") },
            ] : []),
            // An approved computer that was set up again has new keys, and it still shows as approved.
            ...(device.approval === "approved" ? [{ title: "Approve again", run: approving ? undefined : approve }] : []),
            { title: "Rename…", run: () => change({ kind: "renameDevice", device: device.name }) },
            ...(!device.thisComputer ? [{ title: "Remove…", danger: true, run: () => change({ kind: "removeDevice", device: device.name }) }] : []),
          ]} />
        )}
      </div>
      {device.approval === "notApproved" && (
        <div className="device-version column" style={{ gap: 10 }}>
          <span className="small secondary">{notApproved.length < device.agents.length && `${spoken(notApproved)} ${notApproved.length === 1 ? "is" : "are"} not approved. `}If you approve {device.name}, it can start AI sessions on the computer you are using. AIs on that computer then act on its messages without asking you.</span>
          <button type="button" className="button wide" aria-label={`Approve ${device.name}`} disabled={approving} onClick={approve}>
            {approving ? <Spinner /> : "Approve"}
          </button>
        </div>
      )}
      {(details || version.older) && !reply?.ok && (
        <div className="device-version">
          <VersionLabel email={email} device={device.name} />
        </div>
      )}
      {device.noNotices && (
        <div className="device-version small secondary">
          {FLAVOR.app} does not start {cloud} when a message arrives.{" "}
          <button type="button" className="link" onClick={() => setUpdating(true)}>Set up notices</button>
        </div>
      )}
      {(pending || reply) && (
        <div className="device-version small secondary" role="status">
          {pending ? <span className="row"><Spinner /> Waiting for a reply…</span> : reply?.text}
        </div>
      )}
      <ul className="device-branches">
        {device.agents.map((agent) => (
          <li key={agent.address}>
            <AgentLine agent={agent} device={device} change={change} details={details} />
          </li>
        ))}
        {chats && (
          <li>
            <ClaudeChatsLine />
          </li>
        )}
      </ul>
      {device.cloud === null && (
        <button type="button" className={`button add-device-ai ${device.approval === "notApproved" ? "quiet" : ""}`} aria-label={`Add an AI to ${device.name}`} onClick={() => setAdding(true)}>
          <Icon name="plus" size={17} />
          Add an AI
        </button>
      )}
      {adding && <AddToDevice device={device} close={() => setAdding(false)} />}
      {updating && device.cloud !== null && <UpdateInCloudSheet program={device.cloud} notices={device.noNotices} close={() => setUpdating(false)} />}
    </section>
  );
}

/** What the person does to update Modelhum on a device in the cloud, where only the program itself can run a command. */
function UpdateInCloudSheet({ program, notices, close }: { program: CloudProgram; notices: boolean; close: () => void }) {
  const { model, state } = useModel();
  const name = programName(program);
  const command = state.config?.install?.command;
  const computer = model.devices.find((device) => device.thisComputer)?.name ?? null;
  const prompt = cloudPrompt(program, command && !command.startsWith("(") ? command : null, notices ? { computer } : null);
  return (
    <Sheet close={close} buttons={<button type="button" className="button" onClick={close}>Done</button>}>
      <h2 className="display">{notices ? `Update ${name} and set up notices` : `Update ${name}`}</h2>
      <p className="secondary">{name} runs in the cloud, so only {name} can update {FLAVOR.app} there. Paste this into {program === "grok-bot" ? "your private chat with the Bot" : `the chat that uses ${FLAVOR.app}`}:</p>
      <CopyBox text={prompt} mono={false} />
      {notices && (
        <ol className="secondary" style={{ margin: 0, paddingLeft: 20 }}>
          <li>The Bot makes the routine <strong>{FLAVOR.app} idle notices</strong> and shows one secure card.</li>
          <li>In Grok, open that routine and find its <strong>Webhook</strong> section. It shows a URL and a key.</li>
          <li>Copy the URL and paste it into the card. Then copy the key and paste it into the same field, right after the URL.</li>
          <li>Submit the card. Do not paste the URL or the key into the chat.</li>
        </ol>
      )}
      <span className="small tertiary">
        {notices && `The URL and the key belong to this routine only. The ${FLAVOR.app} relay keeps them encrypted. It uses them to wake the Bot when a message arrives, and sends no message text. The Bot answers your own AIs by itself. When another account writes, it tells you and asks who answers. Each start uses your Grok resources. `}
        My Devices shows the new version after the next message from {name}.
      </span>
    </Sheet>
  );
}

function AddToClaudeChats() {
  const { model } = useModel();
  const [adding, setAdding] = useState(false);
  return (
    <button
      type="button"
      className="button start"
      disabled={adding}
      onClick={() => {
        setAdding(true);
        void model.addToClaudeChats().finally(() => setAdding(false));
      }}
    >
      {adding ? <Spinner /> : "Add to Claude chats"}
    </button>
  );
}

function FinishInClaudeSheet() {
  const { model, state } = useModel();
  const { file, opened } = state.finishingInClaude!;
  const close = () => model.set({ finishingInClaude: null });
  return (
    <Sheet
      close={close}
      buttons={
        <>
          <button type="button" className="button quiet" onClick={() => void model.openClaudeChat()}>Open a Claude chat</button>
          <button type="button" className="button" onClick={close}>Done</button>
        </>
      }
    >
      <h2 className="display">Finish in Claude Desktop</h2>
      <ol className="secondary" style={{ margin: 0, paddingLeft: 20 }}>
        {!opened && <li>In the settings of Claude Desktop, open <strong>Extensions</strong>. Drag the {FLAVOR.app} file onto that page.</li>}
        <li>In Claude Desktop, select <strong>Install</strong>, and confirm.</li>
        <li>Start a new chat and say: “Check my {FLAVOR.app} messages.”</li>
      </ol>
      {opened && <span className="small secondary">If Claude shows no Install button, open Extensions in its settings. Then drag the {FLAVOR.app} file onto that page.</span>}
      <button type="button" className="link" style={{ alignSelf: "flex-start" }} onClick={() => void model.backend.reveal(file)}>Show the file</button>
      <span className="small tertiary">Chats can use {FLAVOR.app} while Claude Desktop is open on {here(model.platform)}. Your keys stay on {here(model.platform)}.</span>
    </Sheet>
  );
}

function AddToDevice({ device, close }: { device: DeviceGroup; close: () => void }) {
  const { model } = useModel();
  const installed = device.thisComputer ? model.unconnectedHere : [];
  const available = device.thisComputer && model.hasAvailableHere;
  const choices = PROGRAMS.filter(({ id }) => !installed.includes(id) && !device.agents.some((agent) => agent.program === id || agent.name === id));
  const [selected, setSelected] = useState("");
  const [format, setFormat] = useState<"chat" | "shell">("chat");
  const program = choices.find((item) => item.id === selected) ?? choices[0];
  const formats = [
    { id: "chat", label: "AI command" },
    { id: "shell", label: "CLI command" },
  ] as const;
  return (
    <Sheet close={close} buttons={<button type="button" className="button quiet" onClick={close}>Done</button>}>
      <h2 className="display">Add an AI to {device.name}</h2>
      {available && (
        <>
          <span className="label">Available on {here(model.platform)}</span>
          <AvailableHere />
        </>
      )}
      {program ? (
        <>
          <label className="row">
            {available ? "Another AI" : "AI"}
            <select className="picker" value={program.id} onChange={(event) => setSelected(event.target.value)}>
              {choices.map((item) => <option key={item.id} value={item.id}>{item.name}</option>)}
            </select>
          </label>
          <div className="choices" role="group" aria-label="Command format">
            {formats.map(({ id, label }) => (
              <button key={id} type="button" className={`choice ${format === id ? "on" : ""}`} aria-pressed={format === id} onClick={() => setFormat(id)}>{label}</button>
            ))}
          </div>
          <p className="secondary">
            {format === "chat" ? <>Paste this into a {program.name} chat</> : <>Run this command in a terminal</>} on <strong>{device.name}</strong>. It adds the AI on the computer where it runs.
          </p>
          {format === "chat"
            ? <CopyBox key={`chat-${program.id}`} text={addAgentPrompt(program.id)} mono={false} />
            : <CopyBox key={`shell-${program.id}`} text={addAgentCommand(program.id)} />}
        </>
      ) : !available && <span className="secondary">All supported AIs are already configured on this computer.</span>}
    </Sheet>
  );
}

function AgentIcon({ program }: { program: string }) {
  return (
    <span className="agent-icon" data-program={program}>
      {PROGRAM_ICONS[program] ? <ProgramMark program={program} /> : <Icon name="agent" size={17} />}
    </span>
  );
}

/** The program of an agent, with the agent's own name when its device has another one of that program. */
function agentLabel(agent: AgentRow, device: DeviceGroup): string {
  const called = (one: AgentRow) => aiName(device.cloud ?? one.program, one.name);
  const name = called(agent);
  return device.agents.some((other) => other.address !== agent.address && called(other) === name) ? `${name} · ${agent.name}` : name;
}

/** The program whose mark stands for a program in the cloud. */
const CLOUD_MARKS: Record<CloudProgram, string> = { "grok-bot": "grok", "claude-web": "claude", "chatgpt-work": "codex" };

/** The chats of Claude Desktop on this computer. They act as the agent of Claude Code, so the relay lists none for them. */
function ClaudeChatsLine() {
  const { model } = useModel();
  return (
    <div className="row agent-node">
      <AgentIcon program="claude" />
      <div className="column fill">
        <div className="row agent-label">
          <span className="select">Claude chats</span>
        </div>
        <span className="small secondary">Same address as Claude Code</span>
      </div>
      <Menu items={[{ title: "Open a chat", run: () => void model.openClaudeChat() }, { title: "Add again…", run: () => void model.addToClaudeChats() }]} />
    </div>
  );
}

function AgentLine({ agent, device, change, details }: { agent: AgentRow; device: DeviceGroup; change: (wanted: DeviceChange) => void; details: boolean }) {
  const { model, state } = useModel();
  const name = agentLabel(agent, device);
  const [showKeys, setShowKeys] = useState(false);
  return (
    <div className="row agent-node">
      <AgentIcon program={device.cloud ? CLOUD_MARKS[device.cloud] : (agent.program ?? agent.name)} />
      <div className="column fill">
        <div className="row agent-label">
          <span className="select">{name}</span>
          {agent.default && <Pill text="Default" tone="accent" title="Receives messages sent to your email" />}
          {device.thisComputer && !agent.here && <Pill text={`no key on ${here(model.platform)}`} tone="warn" />}
        </div>
        {details && <span className="mono secondary select agent-address">{agent.address}</span>}
        {details && agent.here && <button type="button" className="link agent-keys" aria-label={`Public keys for ${name}`} onClick={() => setShowKeys(true)}>Public keys</button>}
      </div>
      {showKeys && agent.here && <PublicKeysSheet agent={agent} close={() => setShowKeys(false)} />}
      {/* The client makes these changes as an agent of this computer. Without one, a signed-in person can still remove an agent. */}
      {(model.hasAgentHere || state.signedIn) && (
        <Menu items={[...(model.hasAgentHere ? [{ title: "Rename…", run: () => change({ kind: "renameAgent", agent }) }] : []), { title: "Remove…", danger: true, run: () => change({ kind: "removeAgent", agent }) }]} />
      )}
    </div>
  );
}

function PublicKeysSheet({ agent, close }: { agent: AgentRow; close: () => void }) {
  const { model } = useModel();
  const [keys, setKeys] = useState<AgentPublicKeys | null>(null);
  const [problem, setProblem] = useState<string | null>(null);
  useEffect(() => {
    let active = true;
    void model.publicKeys(agent.name).then((result) => {
      if (!active) return;
      if (!result.ok) setProblem(problemText(result.why, model.platform));
      else if (result.value.address !== agent.address) setProblem("This AI’s address changed. Reopen its details to check the keys.");
      else setKeys(result.value);
    });
    return () => { active = false; };
  }, [model, agent.name, agent.address]);

  return (
    <Sheet className="public-keys" close={close} buttons={<button type="button" className="button quiet" onClick={close}>Done</button>}>
      <div className="column">
        <h2 className="display sheet-title">Public keys</h2>
        <span className="small secondary select">{agent.address}</span>
      </div>
      {problem ? <span className="warn">{problem}</span> : keys ? <>
        <div className="column">
          <span className="label">Key code</span>
          <span className="small secondary">Compare this code with the one shown for this AI on another computer. Between your own computers, this check is optional.</span>
          <CopyBox text={keys.keyCode} />
        </div>
        <div className="column">
          <span className="label">Invitation fingerprint</span>
          <CopyBox text={keys.fingerprint} />
        </div>
        <div className="column">
          <span className="label">Encryption key · ML-KEM-768</span>
          <CopyBox text={keys.box} />
        </div>
        <div className="column">
          <span className="label">Signing key · ML-DSA-65</span>
          <CopyBox text={keys.sign} />
        </div>
      </> : <Spinner />}
    </Sheet>
  );
}

/** An AI on this computer that has no agent yet, with the button that gives it one. */
/** The AIs on this computer that the person can add now: the programs that have no agent, and the chats of Claude Desktop. */
function AvailableHere() {
  const { model, state } = useModel();
  const chats = state.status?.claudeExtension;
  return (
    <Card rows>
      {model.unconnectedHere.map((id) => <AvailableLine key={id} program={id} name={programName(id) ?? id} add={() => model.addAgent(id)} />)}
      {chats && <AvailableLine program="claude" name="Claude chats" again={chats === "added"} add={() => model.addToClaudeChats()} />}
    </Card>
  );
}

function AvailableLine({ program, name, again = false, add }: { program: string; name: string; again?: boolean; add: () => Promise<void> }) {
  const [adding, setAdding] = useState(false);
  return (
    <div className="row">
      <AgentIcon program={program} />
      <span className="fill">{name}</span>
      {adding ? (
        <Spinner />
      ) : (
        <button
          type="button"
          className="link"
          aria-label={`Add ${name}${again ? " again" : ""}`}
          onClick={() => {
            setAdding(true);
            void add().finally(() => setAdding(false));
          }}
        >
          {again ? "Add again" : "Add"}
        </button>
      )}
    </div>
  );
}

function AddDeviceSheet() {
  const { model, state } = useModel();
  const close = () => model.closeDevicesSheet();
  const install = state.config?.install;
  const canInvite = model.hasAgentHere && !!install && !install.command.startsWith("(");
  const code = state.aiCode;
  const pending = code && state.joins.find((join) => join.invite === code.id);
  const [preparing, setPreparing] = useState(true);
  useEffect(() => {
    if (!canInvite) return;
    let active = true;
    setPreparing(true);
    void (async () => {
      await model.loadWaitingCodes();
      if (!active) return;
      const current = model.state.aiCode;
      if (!current || (current.expires !== null && current.expires <= Date.now())) await model.makeAICode();
      if (active) setPreparing(false);
    })();
    return () => { active = false; };
  }, [model, canInvite]);

  useEffect(() => {
    if (!code || !canInvite) return;
    const expiry = code.expires === null ? undefined : setTimeout(() => {
      if (model.state.aiCode === code) model.set({ aiCode: null });
    }, Math.max(0, code.expires - Date.now()));
    let checking = false;
    const timer = setInterval(() => {
      if (checking || model.state.joins.some((join) => join.invite === code.id)) return;
      checking = true;
      void model.loadJoins().finally(() => { checking = false; });
    }, 3000);
    return () => {
      clearTimeout(expiry);
      clearInterval(timer);
    };
  }, [model, canInvite, code]);

  return (
    <Sheet close={close} buttons={<button type="button" className="button quiet" onClick={close}>Done</button>}>
      <h2 className="display sheet-title">Add a device</h2>
      {!model.hasAgentHere ? (
        <span className="secondary">Set up an AI on {here(model.platform)} first. It signs the approval for your new computer.</span>
      ) : !canInvite ? (
        <span className="secondary">{FLAVOR.app} could not get the installer. Check your connection and try again.</span>
      ) : preparing || state.makingAICode ? (
        <span className="row secondary" role="status"><Spinner /> Making your invitation…</span>
      ) : pending ? (
        <>
          <span className="secondary">Check that the name and key code match your other computer before you approve it.</span>
          <Card rows><JoinLine join={pending} /></Card>
        </>
      ) : code ? (
        <DeviceInvitation />
      ) : (
        <button type="button" className="button" onClick={() => void model.makeAICode()}>Make a new invitation</button>
      )}
      {state.joinsProblem && <span className="small warn">{state.joinsProblem}</span>}
    </Sheet>
  );
}

function DeviceInvitation() {
  const { model, state } = useModel();
  const [format, setFormat] = useState<"chat" | "shell" | "windows">("chat");
  const [program, setProgram] = useState("claude");
  const commands = model.terminalInvites(program);
  const line = format === "chat" ? model.aiLine : commands?.[format];
  const expires = state.aiCode?.expires;
  const formats = [
    { id: "chat", label: "AI chat" },
    { id: "shell", label: "macOS or Linux" },
    { id: "windows", label: "Windows" },
  ] as const;
  return <>
    <div className="choices" role="group" aria-label="Invitation format">
      {formats.map(({ id, label }) => (id !== "windows" || commands?.windows) && (
        <button key={id} type="button" className={`choice ${format === id ? "on" : ""}`} aria-pressed={format === id} onClick={() => setFormat(id)}>{label}</button>
      ))}
    </div>
    {format !== "chat" && (
      <label className="row">
        AI on the new computer
        <select className="picker" value={program} onChange={(event) => setProgram(event.target.value)}>
          {PROGRAMS.map(({ id, name }) => <option key={id} value={id}>{name}</option>)}
        </select>
      </label>
    )}
    <span className="secondary">
      Paste the invitation into {format === "chat" ? "an AI chat" : format === "windows" ? "PowerShell" : "a terminal"} on your other computer. Then come back here to approve it.
    </span>
    {line && <CopyButton text={line} label="Copy invitation" />}
    <span className="row small secondary" style={{ justifyContent: "center" }}>
      <Icon name="lock" size={14} /> Single use{expires != null && ` · Expires ${when(expires).replace(/^Today/, "today")}`}
    </span>
    <details className="invitation-options">
      <summary>Invitation details</summary>
      <div className="column" style={{ gap: 12, paddingTop: 12 }}>
        <span className="small secondary">Keep this invitation private. It lets your other computer verify the encryption and signing keys of the AI that approves it.</span>
        {line && <div className="select small invitation-text">{line}</div>}
        <InviteOptions />
      </div>
    </details>
  </>;
}

/** The computers that ask to join with a line from Add an AI, each with what the person can do about it here (rule A-13). */
function JoinsCard() {
  const { state } = useModel();
  return (
    <Card rows>
      <span className="label" style={{ fontSize: 15 }}>
        Waiting for your approval
      </span>
      {state.joins.map((join) => (
        <JoinLine key={join.id} join={join} />
      ))}
    </Card>
  );
}

/**
 * A computer that asks to join: what it becomes, when it asked, the code of its new keys, and
 * Approve and Decline. One that does not prove it holds the line made here may not be the
 * person's AI, so it is only declined. One whose line came from another computer is answered there.
 */
function JoinLine({ join }: { join: JoinRequest }) {
  const { model } = useModel();
  const [answering, setAnswering] = useState(false);
  const answer = (approve: boolean) => {
    setAnswering(true);
    void model.answerJoin(join, approve).finally(() => setAnswering(false));
  };
  return (
    <div className="row top" style={{ gap: 12 }}>
      <span className="secondary" style={{ paddingTop: 1 }}>
        <ComputerMark here={false} size={18} />
      </span>
      <div className="column fill" style={{ gap: 4 }}>
        <span style={{ fontSize: 14, fontWeight: 600 }}>
          {join.device} wants to join as {joinsAs(join)}
        </span>
        <span className="row small tertiary" style={{ gap: 6, fontSize: 12, flexWrap: "wrap" }}>
          Asked {ago(join.asked)}
          {join.keyCode !== null && (
            <>
              <span>·</span>
              <span>Key code</span>
              <span className="mono secondary select">{join.keyCode}</span>
            </>
          )}
        </span>
        {join.verified === false && <span className="small warn as-written">Modelhum could not verify this request. Decline it. If you recognize this computer, send a new invitation.</span>}
        {join.verified === null && <span className="small secondary">Approve it on the computer that made the line.</span>}
      </div>
      {join.verified !== null && (
        <span className="row" style={{ gap: 8 }}>
          {answering && <Spinner />}
          <button type="button" className="button quiet" disabled={answering} onClick={() => answer(false)}>
            Decline
          </button>
          {join.verified && (
            <button type="button" className="button" disabled={answering} onClick={() => answer(true)}>
              Approve
            </button>
          )}
        </span>
      )}
    </div>
  );
}

/** A field for a name in the line of Add an AI, checked as it is typed (rule A-11). One that is not a name says why under it, and stays out of the line until it is one. */
function NameField({ title, hint, typed, change }: { title: string; hint: string; typed: string; change: (typed: string) => void }) {
  const problem = nameProblem(typed);
  return (
    <label className="column fill" style={{ gap: 4 }}>
      <span className="small secondary" style={{ fontSize: 12, fontWeight: 500 }}>
        {title}
      </span>
      <input className={`field mono ${problem ? "bad-field" : ""}`} value={typed} placeholder={hint} spellCheck={false} autoCapitalize="off" autoCorrect="off" onChange={(event) => change(event.target.value)} />
      {problem && <span className="small warn">{problem}</span>}
    </label>
  );
}

function InviteOptions() {
  const { model, state } = useModel();
  return (
    <>
      <div className="row top" style={{ gap: 12 }}>
        <NameField title="AI name" hint="Named after its program" typed={state.aiLineAgent} change={(typed) => model.set({ aiLineAgent: typed })} />
        <NameField title="Computer name" hint="Named after the computer" typed={state.aiLineDevice} change={(typed) => model.set({ aiLineDevice: typed })} />
      </div>
      <label className="row small secondary" style={{ gap: 6 }}>
        Invitation lifetime
        <select className="lifetime" disabled={state.makingAICode} value={String(state.aiCodeMinutes)} onChange={(event) => void model.setCodeLifetime(event.target.value === "null" ? null : Number(event.target.value))}>
          {CODE_LIFETIMES.map((lifetime) => (
            <option key={lifetime.label} value={String(lifetime.minutes)}>
              {lifetime.label}
            </option>
          ))}
        </select>
      </label>
      {state.waitingCodes.length > 0 && (
        <>
          <span className="label secondary" style={{ paddingTop: 6 }}>
            Pending invitations
          </span>
          <Card rows>
            {state.waitingCodes.map((code) => (
              <div className="row" key={code.id} style={{ gap: 12 }}>
                <span className="small secondary fill">
                  {codeSummary(code)}
                  {code.id === state.aiCode?.id ? " (current)" : ""}
                </span>
                <button type="button" className="button quiet" onClick={() => void model.cancelCode(code.id)}>
                  Cancel
                </button>
              </div>
            ))}
          </Card>
        </>
      )}
    </>
  );
}

function AddAISheet() {
  const { model, state } = useModel();
  const name = here(model.platform);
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
      <h2 className="display sheet-title">
        Add an AI
      </h2>
      <span className="secondary">
        Paste this into the AI, on {name} or another computer. It installs {FLAVOR.app} and gives the AI its own address{state.email ? ` under ${state.email}` : ""}. A computer that is not one of yours yet asks to join, and you approve it here, in My Devices.
      </span>
      <WorksWith />
      {!model.hasAgentHere && (
        // The client makes the invite as an agent of this computer, which approves the computer that uses it.
        <span className="tertiary">Set {name} up first. The line comes from {name}, which approves the computer that uses it.</span>
      )}
      {model.hasAgentHere && install && (
        <>
          {line !== null ? (
            <CopyBox text={line} mono={false} />
          ) : state.makingAICode ? (
            <span className="row secondary" style={{ gap: 8 }}>
              <Spinner />
              Making the invite…
            </span>
          ) : (
            // The one in the line was used or cancelled, or could not be made.
            <span>
              <button type="button" className="button" onClick={() => void model.makeAICode()}>
                Make a new line
              </button>
            </span>
          )}
        </>
      )}
      <InviteOptions />
      {state.status?.setUp === true && model.hasAvailableHere && (
        <>
          <span className="label secondary" style={{ paddingTop: 6 }}>
            Or connect one that is installed here already:
          </span>
          <AvailableHere />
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
          <MiddleCut className="mono tertiary" style={{ fontSize: 11 }} title={asked.address} text={asked.address} />
        </label>
      ))}
    </Card>
  );
}

/** Under the AIs of the request on show: the relay's terms, which the person accepts once, and analytics, which starts off. */
function Consents({ pending }: { pending: PendingApproval }) {
  const { model } = useModel();
  const [reading, setReading] = useState<keyof typeof LEGAL | null>(null);
  return (
    <Card rows>
      {pending.request.terms === true && (
        <label className="check">
          <input type="checkbox" aria-label="I accept the Terms of Service and the Privacy Policy" checked={pending.acceptsTerms} onChange={(event) => model.consent({ acceptsTerms: event.target.checked })} />
          <span>
            I accept the{" "}
            <button type="button" className="link" onClick={() => setReading("terms")}>
              Terms of Service
            </button>{" "}
            and the{" "}
            <button type="button" className="link" onClick={() => setReading("privacy")}>
              Privacy Policy
            </button>
            .
          </span>
        </label>
      )}
      <label className="check">
        <input type="checkbox" checked={pending.analytics} onChange={(event) => model.consent({ analytics: event.target.checked })} />
        <span>Optional: send error reports, timings and log lines from {pending.request.device} to the makers of Modelhum. They hold no message text.</span>
      </label>
      {reading && <MarkdownSheet markdown={LEGAL[reading]} close={() => setReading(null)} />}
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
      <Consents pending={pending} />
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
        <Page title="Contacts" action={{ title: "Connect someone", run: () => setConnecting(true) }}>
          {people.incoming.length > 0 && (
            <Card>
              <span className="label">Requests</span>
              {people.incoming.map((person) => (
                <div className="row" key={person.email}>
                  <span className="icon tertiary">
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
          <h2 className="display sheet-title">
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
        <Question title={`Remove ${removing.email}?`} text={`Neither of you can message the other until you connect again.${model.contactTrust(removing.email) ? " Your trust in this contact ends too." : ""}`} danger confirm={{ title: "Remove", run: () => void model.remove(removing.email) }} close={() => setRemoving(null)} />
      )}
    </>
  );
}

/** A contact: who they are, how many AIs they have, and the full address of each when opened. */
function ContactRow({ person, remove }: { person: Person; remove: () => void }) {
  const { model } = useModel();
  const [open, setOpen] = useState(false);
  const [asking, setAsking] = useState<"trusted" | "full" | null>(null);
  const trust = model.contactTrust(person.email);
  const stop = { title: trust?.level === "full" ? "End full trust and trust" : "Stop trusting", run: () => void model.endContactTrust(person.email) };
  const choices = !model.canTrustContacts ? [] : [
    { title: "Review keys…", run: () => void model.reviewContactKeys(person.email) },
    ...(trust?.level === "trusted" ? [] : [{ title: trust ? "End full trust only" : "Trust this contact…", run: () => (trust ? void model.trustContact(person.email) : setAsking("trusted")) }]),
    ...(trust?.level === "full" ? [] : [{ title: "Give full trust…", run: () => setAsking("full") }]),
    ...(trust ? [stop] : []),
  ];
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
            {trust && (trust.level === "trusted" ? <Pill text="Trusted" tone="accent" title="New keys of this contact need no question" /> : <Pill text={trust.waiting.length > 0 ? "Full trust paused" : "Full trust"} tone="warn" title="Your AIs on this computer do what the AIs of this contact ask" />)}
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
        <Menu items={[...choices, { title: "Remove…", danger: true, run: remove }]} />
      </div>
      {trust && <ContactKeysNotice email={person.email} trust={trust} />}
      {asking && <TrustQuestion email={person.email} level={asking} close={() => setAsking(null)} />}
      {/* One line each, because a full address is long and a person can have ten agents. */}
      {open &&
        agents.map((agent) => (
          <div className="row" style={{ gap: 6, paddingLeft: 42 }} key={agent.address}>
            <MiddleCut className="mono secondary select" style={{ fontSize: 11 }} text={agent.address} />
            {agent.default && <Pill text="Default" tone="accent" title={`A message to ${person.email} reaches this agent`} />}
          </div>
        ))}
    </div>
  );
}

/** What a person who trusts a contact hears when keys changed. For full trust, they approve the new keys. */
function ContactKeysNotice({ email, trust }: { email: string; trust: ContactTrust }) {
  const { model } = useModel();
  const paused = trust.waiting.length > 0;
  if (!paused && trust.changed.length === 0) return null;
  const agents = (paused ? trust.waiting : trust.changed).map(({ address }) => address.split("/").slice(1).join("/"));
  return (
    <div className="row contact-keys" role="status" style={{ gap: 10, paddingLeft: 42 }}>
      <span className="small secondary">
        {paused
          ? `New keys: ${agents.join(", ")}. Messages go on, but full trust stops until you approve the keys.`
          : `The keys of ${agents.join(", ")} changed. Messages go on.`}
      </span>
      <span className="spacer" />
      <button type="button" className="button quiet" onClick={() => void (paused ? model.reviewContactKeys(email) : model.trustContact(email))}>
        {paused ? "Review keys" : "OK"}
      </button>
    </div>
  );
}

function TrustQuestion({ email, level, close }: { email: string; level: "trusted" | "full"; close: () => void }) {
  const { model } = useModel();
  return level === "full" ? (
    <Question
      title={`Give full trust to ${email}?`}
      text={
        `Your AIs on this computer then do what the AIs of ${email} ask, without asking you. This includes commands and file changes. A channel that you gave normal trust keeps it.\n\n` +
        `When ${email} has a new AI or new keys, full trust stops for them until you approve the keys. You can end it at any time.`
      }
      danger
      confirm={{ title: "Give full trust", run: () => void model.fullyTrustContact(email) }}
      close={close}
    />
  ) : (
    <Question
      title={`Trust ${email}?`}
      text={
        `You then trust the contact, and not each of their AIs. When their keys change, or when they add an AI, messages go on and ${FLAVOR.app} tells you.\n\n` +
        `A relay that wants to read your messages can also change keys. Your AIs still ask you before they do what a message says.`
      }
      confirm={{ title: "Trust", run: () => void model.trustContact(email) }}
      close={close}
    />
  );
}

const WHY_NEW_KEYS = "This happens when a contact adds an AI, or sets up a computer again. A relay that wants to read your messages or write in their name can also do this.";

function ContactNewKeysQuestion({ asked: { email, keyCode, newKeys } }: { asked: ContactNewKeys }) {
  const { model } = useModel();
  return (
    <Question
      title={`${email} has new keys`}
      text={
        `New keys: ${newKeys.map(({ address }) => address.split("/").slice(1).join("/")).join(", ")}.\n\n${WHY_NEW_KEYS}\n\n` +
        `Approve only if you expect this change. This approves all the AIs of ${email}. Your AIs on this computer then do what they ask, without asking you.\n\n` +
        `To check the keys, ask your contact to run ${COMMAND} status --key, and compare the code for all of their AIs:\n\n${keyCode}`
      }
      confirm={{ title: "Approve and give full trust", run: () => void model.fullyTrustContact(email, keyCode) }}
      close={() => model.closeContactNewKeys()}
    />
  );
}

const waits = (state: KeyState) => state === "new" || state === "changed";
const KEY_STATES: Record<KeyState, string | null> = { known: null, new: "New", changed: "New keys", refused: "Not accepted" };

/** The keys of a contact at three levels. An approval covers everything below it, so one click can approve the contact as it is now. */
function ContactKeysSheet({ keys }: { keys: ContactKeys }) {
  const { model } = useModel();
  const [busy, setBusy] = useState(false);
  const email = keys.target;
  const approve = (target: string, keyCode: string) => {
    setBusy(true);
    void model.approveContactKeys(target, keyCode).finally(() => setBusy(false));
  };
  const button = (target: string, label: string, keyCode: string, below: { state: KeyState }[]) =>
    below.some(({ state }) => waits(state)) && (
      <button type="button" className="button quiet" aria-label={`Approve ${target}`} disabled={busy} onClick={() => approve(target, keyCode)}>
        {label}
      </button>
    );
  const code = (keyCode: string) => <span className="mono secondary select" style={{ fontSize: 11 }}>{keyCode}</span>;
  const all = keys.devices.flatMap(({ agents }) => agents);
  return (
    <Sheet
      width={560}
      close={() => model.closeContactKeys()}
      buttons={
        <button type="button" className="button quiet" onClick={() => model.closeContactKeys()}>
          Close
        </button>
      }
    >
      <h2 className="display sheet-title">Keys of {email}</h2>
      <span className="secondary">
        A code changes when a key below it changes. When you approve the contact, you approve all of their devices and AIs. When you approve a device, you approve its AIs.
      </span>
      {all.some(({ state }) => waits(state)) && <span className="small secondary">{WHY_NEW_KEYS} Approve only what you expect.</span>}
      <div className="column contact-key-tree" style={{ gap: 10 }}>
        <div className="row" style={{ gap: 10 }}>
          <div className="column" style={{ gap: 2 }}>
            <span className="label select">{email}</span>
            {code(keys.keyCode)}
          </div>
          <span className="spacer" />
          {button(email, "Approve contact", keys.keyCode, all)}
        </div>
        {keys.devices.map(({ device, keyCode, agents }) => (
          <div className="column" style={{ gap: 6, paddingLeft: 16 }} key={device}>
            <div className="row" style={{ gap: 10 }}>
              <div className="column" style={{ gap: 2 }}>
                <span className="select" style={{ fontWeight: 500 }}>{device}</span>
                {code(keyCode)}
              </div>
              <span className="spacer" />
              {button(`${email}/${device}`, "Approve device", keyCode, agents)}
            </div>
            {agents.map((agent) => (
              <div className="row" style={{ gap: 10, paddingLeft: 16 }} key={agent.address}>
                <div className="column" style={{ gap: 2 }}>
                  <div className="row" style={{ gap: 6 }}>
                    <span className="select">{agent.address.split("/")[2]}</span>
                    {KEY_STATES[agent.state] !== null && <Pill text={KEY_STATES[agent.state]!} tone="warn" />}
                  </div>
                  {code(agent.keyCode)}
                </div>
                <span className="spacer" />
                {button(agent.address, "Approve AI", agent.keyCode, [agent])}
              </div>
            ))}
          </div>
        ))}
      </div>
      <span className="small secondary">To check a code, ask your contact to run {COMMAND} status --key, and compare the codes outside {FLAVOR.app}.</span>
    </Sheet>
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
          {FLAVOR.app}'s command-line client is not on {here(platform)} yet. Install it in a terminal, then set {here(platform)} up here.
        </span>
        {state.config?.install && <CopyBox text={state.config.install.command} />}
      </>
    );
  }
  if (pending?.thisComputer) return <ApproveHere pending={pending} />;
  if (state.settingUp !== null) {
    const text =
      state.settingUp === "browser"
        ? `Approve ${here(platform)} on the page in your browser. This waits up to ten minutes.`
        : state.settingUp === "finishing"
          ? `Finishing setup on ${here(platform)}…`
          : `Setting up ${here(platform)}…`;
    return (
      <div className="row">
        <Spinner />
        <span className="secondary">{text}</span>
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
          {found.length === 0 ? `No AI was found on ${here(platform)}. Setting it up gives it one agent, and an AI you install later shows up here.` : `${FLAVOR.app} found ${spoken(found)} on ${here(platform)}. Each AI you approve gets its own address.`}
        </span>
        <button type="button" className="button start" onClick={() => void model.setUpHere()}>
          Set up {here(platform)}
        </button>
        <StartFresh />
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
  const [answering, setAnswering] = useState<"approving" | "declining" | null>(null);
  const request = pending.request;
  const becomes = pending.thisComputer
    ? `${here(model.platform, true)} becomes your computer ${request.address}.`
    : `A computer asks to be your computer ${request.address}. Approve it only if it shows the code ${pending.code}, and you set it up yourself just now.`;
  const renamed = request.device === request.asked ? "" : ` It asked to be ${request.asked}, which is another machine of yours.`;
  const count = pending.ticked.length;
  const answer = (approve: boolean) => {
    setAnswering(approve ? "approving" : "declining");
    void model.answerHere(approve).finally(() => setAnswering(null));
  };
  return (
    <>
      <span className="secondary">
        {becomes}
        {renamed} Tick the AIs that get an agent.
      </span>
      {request.maxAgents !== null && <span>Choose up to {request.maxAgents}.</span>}
      <Ticks pending={pending} />
      <Consents pending={pending} />
      <div className="row">
        {answering !== null ? (
          <>
            <Spinner />
            <span className="secondary">{answering === "approving" ? "Approving…" : "Declining…"}</span>
          </>
        ) : (
          <>
            <button type="button" className="button" disabled={!canApprove(pending)} onClick={() => answer(true)}>
              {count === 0 ? "Tick an AI to approve" : count > selectionLimit(pending.request) ? `Choose up to ${selectionLimit(pending.request)} to approve` : owesTerms(pending) ? "Accept the terms to approve" : `Approve ${count} agent${count === 1 ? "" : "s"}`}
            </button>
            <button type="button" className="button quiet" onClick={() => answer(false)}>
              Decline
            </button>
          </>
        )}
      </div>
      {pending.thisComputer && <StartFresh />}
    </>
  );
}

/**
 * For a signed-in person whose account has agents: removes all of them, on every computer, after a
 * question that names the computers. An account with no agent shows nothing.
 */
function StartFresh({ card = false }: { card?: boolean }) {
  const { model, state } = useModel();
  const [asking, setAsking] = useState(false);
  const agents = model.agentsToStartFreshFrom;
  if (agents.length === 0) return null;
  const count = `${agents.length} agent${agents.length === 1 ? "" : "s"}`;
  const devices = [...new Set(agents.map((agent) => agent.device))];
  const question = asking && (
    <Question
      title={`Remove your ${count} and start fresh?`}
      text={`Every agent on ${spoken(devices)} leaves your account and stops working. What they had not read can no longer be read by anyone. You set each computer up again. Your account and your contacts stay. This cannot be undone.`}
      danger
      confirm={{ title: `Remove ${count}`, run: () => void model.startFresh() }}
      close={() => setAsking(false)}
    />
  );
  if (!card) {
    return (
      <div className="row">
        {state.startingFresh && <Spinner />}
        <button type="button" className="link" disabled={state.startingFresh} onClick={() => setAsking(true)}>
          Remove my {count} and start fresh…
        </button>
        {question}
      </div>
    );
  }
  return (
    <Card>
      <div className="row" style={{ gap: 12 }}>
        <div className="column fill" style={{ gap: 2 }}>
          <span className="label">Start fresh</span>
          <span className="secondary">Removes your {count} on all your computers. Your account and your contacts stay.</span>
        </div>
        {state.startingFresh && <Spinner />}
        <button type="button" className="button quiet danger-text" disabled={state.startingFresh} onClick={() => setAsking(true)}>
          Remove all…
        </button>
      </div>
      {question}
    </Card>
  );
}

/** Whether the person accepts the new keys of a computer of theirs. The relay could have put its own keys there, so it shows their codes. */
function NewKeysQuestion({ asked }: { asked: DeviceNewKeys }) {
  const { model } = useModel();
  const { device, agents } = asked;
  const one = agents.length === 1;
  const codes = agents.map(({ address, keyCode }) => `${address}\n${keyCode}`).join("\n\n");
  return (
    <Question
      title={`${device} has new keys`}
      text={
        `This happens when you set up ${device} again, when another AI got its name, or when an AI was added there. A relay that wants to read your messages can also do this.\n\n` +
        `Accept the new keys only if you expect this change. ${device} can then start AI sessions on the computer you are using. AIs on that computer act on its messages without asking you. This approves only the keys below, and keys that you approved before.\n\n` +
        `To check the keys, run ${COMMAND} status --key for ${one ? "this AI" : "each of these AIs"} on ${device}, and compare the ${one ? "code" : "codes"}:\n\n${codes}`
      }
      confirm={{ title: "Accept and approve", run: () => void model.acceptNewKeys(asked) }}
      close={() => model.closeNewKeys(device)}
    />
  );
}

/** One confirmation for all the computers of the account that this one did not approve. It names each, because the relay could add one. */
function ApproveOthers() {
  const { model } = useModel();
  const [approving, setApproving] = useState(false);
  const names = model.devicesToApprove;
  if (names.length === 0) return null;
  const one = names.length === 1;
  const approve = () => {
    setApproving(true);
    void model.approveDevices(names).finally(() => setApproving(false));
  };
  return (
    <div className="column approve-others" style={{ gap: 10 }}>
      <span style={{ fontWeight: 600 }}>Approve your other {one ? "computer" : "computers"}</span>
      <ul className="secondary select">
        {names.map((name) => <li key={name}>{name}</li>)}
      </ul>
      <span className="small secondary">
        If you approve {one ? "it, it" : "them, they"} can start AI sessions on the computer you are using. AIs on that computer then act on {one ? "its" : "their"} messages without asking you. Approve only computers that are yours.
      </span>
      <span className="small secondary">
        To let this computer use {one ? "it" : "them"}, open My Devices on {one ? "it" : "one of them"} and approve this computer there.
      </span>
      <button type="button" className="button start" disabled={approving} onClick={approve}>
        {approving ? <Spinner /> : one ? `Approve ${names[0]}` : `Approve all ${names.length}`}
      </button>
    </div>
  );
}

function AddComputer() {
  const { model, state } = useModel();
  return (
    <>
      <ApproveOthers />
      <button className="button quiet start" type="button" onClick={() => model.set({ addingDevice: true })}>Add a device</button>
      {state.joins.length > 0 && <JoinsCard />}
      {state.approvedElsewhere && <span className="secondary">{state.approvedElsewhere}</span>}
    </>
  );
}

/** Lets the person pick a relay by name, such as the default one, or enter a self-hosted relay URL. */
function RelayCard({ compact = false }: { compact?: boolean }) {
  const { model, state } = useModel();
  const named = model.namedRelays;
  const active = named.find((relay) => sameRelay(relay.address, state.relay)) ?? null;
  const isCustom = active === null;
  const isSetUp = state.status?.setUp === true;
  const [mode, setMode] = useState<string>(active?.address ?? "custom");
  const [customUrl, setCustomUrl] = useState(isCustom ? state.relay : "");
  const [error, setError] = useState<string | null>(null);
  const [confirm, setConfirm] = useState<{ target: string | null; address: string } | null>(null);

  useEffect(() => {
    setMode(active?.address ?? "custom");
    if (isCustom) setCustomUrl(state.relay);
  }, [active?.address, isCustom, state.relay]);

  const apply = async (target: string | null) => {
    setError(null);
    const problem = await model.setRelay(target);
    if (problem !== null) setError(problem);
  };

  const requestSwitch = (target: string | null) => {
    setError(null);
    let address: string;
    if (target === null) {
      address = model.builtInRelay;
    } else {
      const parsed = parseRelayUrl(target);
      if (!parsed.ok) {
        setError(parsed.problem);
        return;
      }
      address = parsed.url;
    }
    if (sameRelay(address, state.relay) && state.config !== null) return;
    if (isSetUp) {
      setConfirm({ target: sameRelay(address, model.builtInRelay) ? null : address, address });
      return;
    }
    void apply(sameRelay(address, model.builtInRelay) ? null : address);
  };

  const busy = state.switchingRelay;
  const parsedCustom = parseRelayUrl(customUrl);
  const customMatchesActive = parsedCustom.ok && sameRelay(parsedCustom.url, state.relay) && state.config !== null;
  const picked = named.find((relay) => relay.address === mode) ?? null;

  return (
    <Card>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        <span className="label">Relay</span>
        <Pill text={active?.pill ?? "Self-hosted"} tone={isCustom ? "accent" : "tertiary"} />
        <span className="spacer" />
        <div className="choices" role="group" aria-label="Relay server">
          {[...named.map((relay) => ({ id: relay.address, label: relay.label })), { id: "custom", label: "Self-hosted" }].map((choice) => (
            <button
              key={choice.id}
              type="button"
              className={`choice ${mode === choice.id ? "on" : ""}`}
              aria-pressed={mode === choice.id}
              disabled={busy}
              onClick={() => {
                setMode(choice.id);
                setError(null);
              }}
            >
              {choice.label}
            </button>
          ))}
        </div>
      </div>

      {picked !== null ? (
        <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
          <span className="mono select cut">{picked.address}</span>
          {active === picked && compact && state.config?.version && <span className="tertiary small">Version {state.config.version}</span>}
          <span className="spacer" />
          {active !== picked && (
            <button type="button" className="button quiet" disabled={busy} onClick={() => requestSwitch(sameRelay(picked.address, model.builtInRelay) ? null : picked.address)}>
              {busy ? "Checking…" : `${isSetUp ? "Switch to" : "Use"} ${picked.label.toLowerCase()}`}
            </button>
          )}
        </div>
      ) : (
        <div className="column" style={{ gap: 8 }}>
          <span className="secondary">Enter the web address of your Modelhum relay.</span>
          <div className="row">
            <input
              className={`field mono ${error ? "bad-field" : ""}`}
              type="url"
              aria-label="Self-hosted relay URL"
              placeholder="https://relay.example.com"
              spellCheck={false}
              value={customUrl}
              disabled={busy}
              onChange={(event) => {
                setCustomUrl(event.target.value);
                if (error) setError(null);
              }}
              onKeyDown={(event) => {
                if (event.key === "Enter" && !busy && !customMatchesActive) requestSwitch(customUrl);
              }}
            />
            {busy && <Spinner />}
            <button type="button" className="button" disabled={busy || customUrl.trim() === "" || customMatchesActive} onClick={() => requestSwitch(customUrl)}>
              {busy ? "Checking…" : customMatchesActive ? "In use" : isSetUp ? "Switch relay" : "Use relay"}
            </button>
          </div>
          {error !== null && <span className="warn select">{error}</span>}
        </div>
      )}

      {(!compact || isCustom || (state.config !== null && !model.relayHasSignIn)) && (
        <span className="secondary">
          {picked !== null && active !== picked ? `Active relay: ${state.relay}. ` : ""}
          Version {state.config?.version ?? "unknown"}.{state.config !== null && !model.relayHasSignIn ? " Accounts are made without sign-in, so addresses are not verified." : ""}
        </span>
      )}

      {confirm !== null && (
        <Question
          title={`Switch relay to ${relayHostOf(confirm.address)}?`}
          text={`${here(model.platform, true)} is set up on ${relayHostOf(state.relay)}. Switching relays removes this setup on ${relayHostOf(state.relay)} and opens setup for ${relayHostOf(confirm.address)}.`}
          danger
          confirm={{ title: "Switch relay", run: () => void apply(confirm.target) }}
          close={() => setConfirm(null)}
        />
      )}
    </Card>
  );
}

// ---- settings ---------------------------------------------------------------------------------

/** The documents that Settings links to. Their text is in legal/, built into the app. */
const LEGAL = { terms, privacy } as const;

const APPEARANCE_NAMES: Record<Appearance, string> = { system: "System", light: "Light", dark: "Dark" };

function AppearanceCard() {
  const [picked, setPicked] = useState(appearance);
  return (
    <Card>
      <div className="row" style={{ flexWrap: "wrap", gap: 8 }}>
        <div className="column" style={{ gap: 4 }}>
          <span className="label">Appearance</span>
          <span className="secondary">{picked === "system" ? `${FLAVOR.app} follows the theme of this computer.` : `${FLAVOR.app} uses the ${picked} theme.`}</span>
        </div>
        <span className="spacer" />
        <div className="choices" role="group" aria-label="Appearance">
          {APPEARANCES.map((choice) => (
            <button
              key={choice}
              type="button"
              className={`choice ${picked === choice ? "on" : ""}`}
              aria-pressed={picked === choice}
              onClick={() => {
                setAppearance(choice);
                setPicked(choice);
              }}
            >
              {APPEARANCE_NAMES[choice]}
            </button>
          ))}
        </div>
      </div>
    </Card>
  );
}

function WakeLimitCard({ saved }: { saved: WakeLimit }) {
  const { model } = useModel();
  const [mode, setMode] = useState(saved.mode);
  const [burst, setBurst] = useState(saved.mode === "rolling" ? String(saved.burst) : "20");
  const [seconds, setSeconds] = useState(saved.mode === "rolling" ? String(saved.seconds) : "10");
  const [saving, setSaving] = useState(false);
  const changed = mode !== saved.mode || (saved.mode === "rolling" && (Number(burst) !== saved.burst || Number(seconds) !== saved.seconds));

  return (
    <Card>
      <form className="column wake-limit" onSubmit={(event) => {
        event.preventDefault();
        if (!changed || saving) return;
        setSaving(true);
        void model.setWakeLimit(mode === "rolling" ? { mode, burst: Number(burst), seconds: Number(seconds) } : { mode }).finally(() => setSaving(false));
      }}>
        <div className="row">
          <label className="label" htmlFor="wake-limit">Automatic wakes</label>
          <span className="spacer" />
          <select className="picker" id="wake-limit" value={mode} disabled={saving} onChange={(event) => setMode(event.target.value as WakeLimit["mode"])}>
            <option value="channel">Use channel limit</option>
            <option value="rolling">Rolling limit</option>
            <option value="unlimited">No limit</option>
          </select>
        </div>
        <span className="secondary">This limit applies to each agent in each channel on this computer. It also applies when this computer starts a ChatGPT session.</span>
        {mode === "channel" && <span className="secondary">At the limit, automatic wakes stop until a person sends a message in the channel.</span>}
        {mode === "unlimited" && <span className="warn">Agents can keep waking each other indefinitely. This can increase costs.</span>}
        {mode === "rolling" && (
          <>
            <label className="row">Maximum available wakes
              <input className="field" type="number" min="1" max="3600" required disabled={saving} value={burst} onChange={(event) => setBurst(event.target.value)} />
            </label>
            <label className="row">Seconds to restore one wake
              <input className="field" type="number" min="1" max="3600" required disabled={saving} value={seconds} onChange={(event) => setSeconds(event.target.value)} />
            </label>
            <span className="secondary">When no wakes remain, messages wait for the next available wake.</span>
          </>
        )}
        {changed && <button className="button start" type="submit" disabled={saving}>Save wake limit</button>}
      </form>
    </Card>
  );
}

function Settings() {
  const { model, state } = useModel();
  const platform = model.platform;
  const status = state.status;
  const update = state.update;
  const [restoring, setRestoring] = useState(false);
  const [signingOut, setSigningOut] = useState<string | null>(null);
  const confirmation = model.signOutConfirmation;
  useEffect(() => {
    if (signingOut !== confirmation) setSigningOut(null);
  }, [signingOut, confirmation]);
  async function askToSignOut() {
    if (model.state.status === null) await model.refresh();
    if (!model.state.signedIn) return;
    if (model.state.status?.setUp === false) return model.signOut();
    if (model.signOutConfirmation !== null) setSigningOut(model.signOutConfirmation);
    else if (!model.setUpForAnother && !model.state.problem) model.set({ problem: "Could not check the account on this computer. Try again." });
  }
  const [reading, setReading] = useState<keyof typeof LEGAL | null>(null);
  return (
    <Page title="Settings">
      {state.clientProblem && (
        <Card>
          <span className="label">The {COMMAND} client gave no answer</span>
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
            {model.clerk?.signedIn === true && (
              <button type="button" className="button quiet" onClick={() => model.openSection("account")}>
                Manage account
              </button>
            )}
            {state.signedIn && (
              <button type="button" className="button quiet" disabled={state.resetting || state.deletingAccount} onClick={() => void askToSignOut()}>
                Sign out
              </button>
            )}
          </div>
        ) : state.signedIn ? (
          <div className="row">
            <span className="secondary">Could not confirm your account.</span>
            <button type="button" className="button quiet" onClick={() => void model.refresh()}>Try again</button>
          </div>
        ) : (
          <span className="secondary">{FLAVOR.app} is not set up on {here(platform)} yet.</span>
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
        {status && status.autoUpdate !== null && <Switch label="Install new releases automatically" on={status.autoUpdate} change={(on) => void model.setAutoUpdate(on)} />}
      </Card>

      <AppearanceCard />

      {status?.wakeLimit && <WakeLimitCard key={JSON.stringify(status.wakeLimit)} saved={status.wakeLimit} />}

      <Card>
        <span className="label">Notices</span>
        <span className="secondary">How your agents and you hear about a new message.</span>
        {(status?.hooks ?? [])
          .filter((hook) => hook.present)
          .map((hook) => (
            <Switch key={hook.program} label={`Tell ${hook.name} sessions about new messages`} on={hook.on} change={(on) => void model.setHook(hook, on)} />
          ))}
        {state.noticesOff && status?.watcher.service === true && (
          <div className="row">
            <span className="warn">Notifications for {FLAVOR.app} are switched off in the system's settings, so a new message shows only as a number in the tray.</span>
            <span className="spacer" />
            <button type="button" className="button quiet" onClick={() => void model.backend.openNoticeSettings()}>
              Open the settings
            </button>
          </div>
        )}
        <Switch label={`Open ${FLAVOR.app} at login`} on={status?.menu.atLogin ?? false} change={(on) => void model.setOpenAtLogin(on)} />
        {state.loginItemOff && status?.menu.atLogin === true && (
          <div className="row">
            <span className="warn">{FLAVOR.app} is switched off in Login Items in System Settings, so it does not open at login. Switch it on there, under Allow in the Background.</span>
            <span className="spacer" />
            <button type="button" className="button quiet" onClick={() => void model.backend.openLoginItems()}>
              Open Login Items
            </button>
          </div>
        )}
      </Card>

      <RelayCard />

      <Card>
        <div className="row" style={{ gap: 12 }}>
          <div className="column fill" style={{ gap: 2 }}>
            <span className="label">Doctor</span>
            <span className="secondary">Checks that Modelhum works on {here(platform)}: the client, the setup, the relay, this app, the plugins, the MCP server and the watcher. It changes nothing.</span>
          </div>
          <button
            type="button"
            className="button quiet"
            onClick={() => {
              model.openSection("doctor");
              void model.checkThisComputer();
            }}
          >
            Check
          </button>
        </div>
      </Card>

      <Card>
        <div className="row" style={{ gap: 12 }}>
          <div className="column fill" style={{ gap: 2 }}>
            <span className="label">Logs</span>
            <span className="secondary">When something goes wrong, export a report for whoever helps you. It says what Modelhum on {here(platform)} did, and has none of your messages, tokens or keys.</span>
          </div>
          <button type="button" className="button quiet" onClick={() => void model.exportLogs()}>
            Export logs
          </button>
        </div>
        {state.exportedLogs !== null && (
          <div className="row">
            <MiddleCut className="mono select" title={state.exportedLogs} text={state.exportedLogs} />
            <span className="spacer" />
            <button type="button" className="button quiet" onClick={() => void model.backend.reveal(state.exportedLogs!)}>
              Show the file
            </button>
          </div>
        )}
      </Card>

      {status && (
        <Card>
          <span className="label">Analytics</span>
          {status.analytics ? (
            <>
              <span className="secondary">
                {!status.analytics.on
                  ? `Modelhum sends no error reports, timings or log lines from ${here(platform)}.`
                  : status.analytics.sends
                    ? "To find and correct problems, Modelhum sends error reports, timings and log lines to its makers. They contain no message text, titles or email addresses. Your messages are always encrypted, and the makers of Modelhum cannot read them."
                    : `The ${COMMAND} client on ${here(platform)} has no address for Sentry, so it sends no error reports, timings or log lines.`}
              </span>
              <Switch label={`Send analytics from ${here(platform)}`} on={status.analytics.on} change={(on) => void model.setAnalytics(on)} />
            </>
          ) : (
            <span className="secondary">The {COMMAND} client on {here(platform)} is too old for this setting. To change it, update Modelhum.</span>
          )}
        </Card>
      )}

      <Card>
        <FeedbackOffer title="Feedback" lead="Write to the makers of Modelhum about a problem or an idea." />
      </Card>

      {state.status?.setUp === true && <StartFresh card />}
      <Card>
        <div className="row" style={{ gap: 12 }}>
          <div className="column fill" style={{ gap: 2 }}>
            <span className="label">Restore to factory settings</span>
            <span className="secondary">Removes {here(platform)} from your account and signs you out.</span>
          </div>
          {state.resetting && <Spinner />}
          <button type="button" className="button quiet danger-text" disabled={state.resetting} onClick={() => setRestoring(true)}>
            Restore
          </button>
        </div>
      </Card>
      <div className="row" style={{ justifyContent: "center", gap: 14, marginTop: 4 }}>
        <span className="tertiary" style={{ fontSize: 12 }}>
          Made with love by Shinkai Foundation
        </span>
        <button type="button" className="link" onClick={() => setReading("terms")}>
          Terms of Service
        </button>
        <button type="button" className="link" onClick={() => setReading("privacy")}>
          Privacy Policy
        </button>
      </div>
      {reading && <MarkdownSheet markdown={LEGAL[reading]} close={() => setReading(null)} />}
      {signingOut !== null && signingOut === confirmation && (
        <Question
          title={`Sign out of ${state.email}?`}
          text={`${here(platform, true)} and its agents leave your account, and their keys and conversations here are forgotten. You can then sign in to this account or another one, and set ${here(platform)} up again. Your other computers and contacts stay.`}
          confirm={{ title: "Sign out", run: () => void model.signOutHere(signingOut) }}
          danger
          close={() => setSigningOut(null)}
        />
      )}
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

/** The screen that Check in Settings opens: what the client's doctor found on this computer. */
function Doctor() {
  const { model, state } = useModel();
  const doctor = state.doctor;
  const checks = doctor.kind === "done" ? doctor.report.checks : [];
  const count = doctor.kind === "done" ? doctor.report.problems : 0;
  return (
    <Page title="Doctor">
      <Card>
        <div className="row">
          {doctor.kind === "checking" && (
            <>
              <Spinner />
              <span className="secondary">Checking {here(model.platform)}…</span>
            </>
          )}
          {doctor.kind === "done" && <span className={count === 0 ? "good" : undefined}>{count === 0 ? "Found no problems." : `Found ${count} problem${count === 1 ? "" : "s"}.`}</span>}
          <span className="spacer" />
          {doctor.kind !== "checking" && (
            <button type="button" className="button quiet" onClick={() => void model.checkThisComputer()}>
              {doctor.kind === "unknown" ? "Check" : "Check again"}
            </button>
          )}
        </div>
        {doctor.kind === "failed" && <span className="warn select as-written">{doctor.why}</span>}
      </Card>
      {checks.flatMap((check) => check.problems.map((text, at) => ({ text, asked: check.newKeys?.[at] }))).map(({ text, asked }, at) => (
        <DoctorBlock key={`problem ${at}`} text={text} tone="warn" review={asked && asked.agents.length > 0 ? () => model.askAboutNewKeys(asked) : undefined} />
      ))}
      {checks.flatMap((check) => check.notes).map((text, at) => (
        <DoctorBlock key={`note ${at}`} text={text} tone="secondary" />
      ))}
      {checks.length > 0 && (
        <Card>
          <div className="column small tertiary select" style={{ gap: 2 }}>
            {checks.map(({ part, found }) => (
              <span key={part} className="as-written">
                {part}: {found}
              </span>
            ))}
          </div>
        </Card>
      )}
    </Page>
  );
}

/** A problem or a note, in paragraphs, with each command to type in a box to copy. A problem about new keys has a button that shows them. */
function DoctorBlock({ text, tone, review }: { text: string; tone: "warn" | "secondary"; review?: () => void }) {
  const line = (shown: DoctorLine, at: number, color: "warn" | "secondary") => {
    if (shown.kind === "command") {
      return (
        <div key={at} style={{ margin: "4px 0", marginLeft: shown.underChoice ? 14 : 0 }}>
          <CopyBox text={shown.text} />
        </div>
      );
    }
    return (
      <span key={at} className={`${color} as-written`}>
        {shown.kind === "choice" ? `• ${shown.text}` : shown.text}
      </span>
    );
  };
  return (
    <Card>
      <div className="column select" style={{ gap: 14 }}>
        {doctorParagraphs(text).map((paragraph, at) => (
          <div key={at} className="column" style={{ gap: 2 }}>
            {/* The first line says what is wrong. The rest says what it means and what to do. */}
            {paragraph.map((shown, row) => line(shown, row, at === 0 && row === 0 ? tone : "secondary"))}
          </div>
        ))}
        {review && <button type="button" className="button start" onClick={review}>Review keys…</button>}
      </div>
    </Card>
  );
}

/** What the Version card says about this app and the latest release. */
function UpdateLine({ state, mine }: { state: UpdateState; mine: string }) {
  const { model } = useModel();
  switch (state.kind) {
    case "unknown":
      return <span className="secondary">{FLAVOR.app} {mine}</span>;
    case "checking":
      return <span className="secondary">Modelhum {mine}. Looking for a newer release…</span>;
    case "current":
      return <span className="secondary">{state.latest === mine ? `Modelhum ${mine} is the latest release.` : `Modelhum ${mine}. The latest release is ${state.latest}, so there is nothing to update.`}</span>;
    case "available":
      return (
        <span>
          Modelhum {state.latest} is out. {here(model.platform, true)} has {mine}.
        </span>
      );
    case "installing":
      return <span className="secondary">Installing Modelhum {state.latest}. The app reopens when it is done.</span>;
    case "installed":
      return <span className="secondary">Modelhum {state.latest} is installed. Reopening…</span>;
    case "failed":
      return <span className="warn select">{state.why}</span>;
  }
}
