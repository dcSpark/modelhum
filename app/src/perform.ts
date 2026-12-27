// `Modelhum --do <action> [<value>...]` does what a button in the window does, through the same
// code the button runs, and prints what the app then knows as JSON. This is how the buttons are
// checked without a person at the window. The client refuses an approval, and trust in a contact,
// from such a run, because an AI can start one. The tests press those buttons in the window's mode.
//
//   show
//   accept | decline | connect | remove-contact <email>
//   add-agent <program>                           gives an AI on this computer its agent
//   add-to-claude-chats                           opens Modelhum's extension in Claude Desktop
//   open-claude-chat                              opens a new chat there, which checks for messages
//   set-up                                        sets this computer up, as the person approves it on the page
//   set-up-here                                   asks to set this computer up, and shows the request to approve in the app
//   approve-here [<agent>...] | decline-here      answers this computer's request in the app, with these agents or all
//   review-code <code>                            shows another computer's request in the app, to approve
//   approve-code <code> [<agent>...]              approves another computer's request in the app
//   open-code <code>                              opens the page that approves another computer's code
//   open-waiting                                  opens the page for this computer's request that waits
//   rename-agent <device>/<agent> <new name>
//   remove-agent <device>/<agent>
//   default-agent <device>/<agent>                the person's email now reaches it
//   device-default <device>/<agent>               its device's address now reaches it
//   rename-device <device> <new name>
//   remove-device <device>
//   hook <program> on|off, open-at-login on|off, analytics on|off, auto-update on|off
//   check-updates, update
//   export-logs                                   has the client write `modelhum logs` into a file
//   doctor                                        has the client's doctor check this computer, as Check again on the Doctor screen does
//   open-feedback                                 opens the feedback form, in an app that can send it
//   feedback <message> [<email>]                  opens the feedback form, types in it, and presses Send
//   thread <thread-id>                            shows a channel
//   mark-read <thread-id>|<message-id>            marks what this computer's agents have not read of it as read
//   delete <thread-id>|<message-id>               removes it from this computer, as the person confirmed it
//   close-channel <channel-id> [<when>]           closes or leaves a channel, now or at <when>: 1h, 1d, or 2026-11-20T18:00
//   factory-reset                                 Restore to factory settings, as the person confirmed it
//   delete-account                                deletes the person's account, as the person confirmed it
//   finish-onboarding                             leaves the setup screen for Devices
//   close-notice                                  closes the notice under One more step
//   open-add-device                               opens Add device, in Devices
//   open-add-ai                                   opens Add an AI, for the computer on show
//   make-ai-code <minutes>|never [--ai-name <name>] [--computer-name <name>]
//                                                 makes the invite for Add an AI's line, lasting that long,
//                                                 with the names typed in its fields
//   cancel-codes                                  cancels every invite code that waits to be used
//   approve-join | decline-join <join-id>         answers a computer that asks to join, as its card in Devices does
//   approve-device <device>...                    approves other computers of the person, as Approve in Devices does
//   accept-new-keys <device>                      approves another computer again, and accepts its new keys when the app asks
//   sign-in                                       opens the sign-in screen
//   sign-out                                      signs the person out, also of a token given from outside
//   set-relay default|<url>                       switches between the default relay and a self-hosted relay URL
//
// The exit code is 3 when the action left a problem for the person, and 1 when the action or
// what it names is unknown.

import { counterpart, findChannel, linkCode, menuLines, nameProblem, onDevice, problemText, routeLine, routes, updateSummary, type AppModel } from "./model.ts";
import type { Message } from "./types.ts";

/** What a run with --do ends with. */
export interface Performed {
  code: number;
  out: string;
  err: string;
}

/** Does one action. Returns the exit code, and what went to standard error when the action or what it names is unknown. */
export async function perform(model: AppModel, action: string, values: string[]): Promise<{ code: number; err: string }> {
  const value = (index: number) => values[index] ?? "";
  const unknown = (what: string) => ({ code: 1, err: `${what}\n` });
  const agent = () => model.agentRows.find((row) => onDevice(row) === value(0));
  switch (action) {
    case "show":
      break;
    case "accept":
    case "decline":
      await model.answer(value(0), action === "accept");
      break;
    case "connect":
      await model.connect(value(0));
      break;
    case "remove-contact":
      await model.remove(value(0));
      break;
    case "add-agent":
      await model.addAgent(value(0));
      break;
    case "add-to-claude-chats":
      await model.addToClaudeChats();
      break;
    case "open-claude-chat":
      await model.openClaudeChat();
      break;
    case "set-up":
      await model.setUpInBrowser();
      break;
    case "set-up-here":
      await model.setUpHere();
      break;
    case "approve-here":
    case "decline-here":
      if (model.state.approval === null) await model.reviewWaitingRequest();
      if (model.state.approval === null) return unknown(`no request of this computer waits`);
      if (values.length > 0) model.set({ approval: { ...model.state.approval, ticked: [...values] } });
      await model.answerHere(action === "approve-here");
      break;
    case "review-code":
    case "approve-code":
    case "open-code": {
      const code = linkCode(value(0));
      if (code === null) return unknown(`not a code: ${value(0)}`);
      if (action === "open-code") {
        model.approveCode(code);
        break;
      }
      await model.reviewCode(code);
      if (action === "approve-code" && model.state.approval !== null) {
        if (values.length > 1) model.set({ approval: { ...model.state.approval, ticked: values.slice(1) } });
        await model.answerHere(true);
      }
      break;
    }
    case "open-waiting":
      model.openWaitingRequest();
      break;
    case "rename-agent":
    case "remove-agent":
    case "default-agent":
    case "device-default": {
      const row = agent();
      if (!row) return unknown(`no agent ${value(0)}`);
      if (action === "rename-agent") await model.renameAgent(row, value(1));
      else if (action === "remove-agent") await model.removeAgent(row);
      else await model.makeDefault(row, action === "default-agent" ? "identity" : "device");
      break;
    }
    case "rename-device":
      await model.renameDevice(value(0), value(1));
      break;
    case "remove-device":
      await model.removeDevice(value(0));
      break;
    case "hook": {
      const hook = model.state.status?.hooks.find((h) => h.program === value(0));
      if (!hook) return unknown(`no hook for ${value(0)}`);
      await model.setHook(hook, value(1) === "on");
      break;
    }
    case "open-at-login":
      await model.setOpenAtLogin(value(0) === "on");
      break;
    case "analytics":
      await model.setAnalytics(value(0) === "on");
      break;
    case "auto-update":
      await model.setAutoUpdate(value(0) === "on");
      break;
    case "check-updates":
      await model.checkForUpdates();
      break;
    // The person looks for a newer release and has it installed.
    case "update":
      await model.checkForUpdates();
      await model.installUpdate();
      break;
    case "thread":
      await model.select(value(0));
      break;
    case "mark-read":
      await model.markRead(value(0));
      break;
    case "delete":
      await model.deleteHere(value(0));
      break;
    case "close-channel":
      await model.closeChannel(value(0), values.length > 1 ? value(1) : null);
      break;
    case "factory-reset":
      await model.factoryReset();
      break;
    case "delete-account":
      await model.deleteAccount();
      break;
    case "export-logs":
      await model.exportLogs();
      break;
    case "doctor":
      await model.checkThisComputer();
      break;
    case "open-feedback":
    case "feedback":
      model.openFeedback();
      if (action === "feedback" && model.state.feedback !== null) {
        model.set({ feedback: { ...model.state.feedback, message: value(0), email: value(1) } });
        await model.sendFeedback();
      }
      break;
    case "close-notice":
      await model.closeNotice();
      break;
    case "finish-onboarding":
      model.finishOnboarding();
      break;
    case "open-add-device":
      model.set({ addingDevice: true });
      break;
    case "open-add-ai":
      model.set({ addingAI: true });
      break;
    case "make-ai-code": {
      const minutes = Number(value(0));
      if (value(0) !== "never" && !(Number.isInteger(minutes) && minutes > 0)) return unknown(`make-ai-code takes minutes or never, not ${value(0)}`);
      // The names as the person types them, a good one or not.
      for (let at = 1; at < values.length; at += 2) {
        const [field, typed] = [values[at], values[at + 1]];
        if (typed === undefined || (field !== "--ai-name" && field !== "--computer-name")) return unknown(`make-ai-code takes --ai-name <name> and --computer-name <name>, not ${field}`);
        model.set(field === "--ai-name" ? { aiLineAgent: typed } : { aiLineDevice: typed });
      }
      await model.setCodeLifetime(value(0) === "never" ? null : minutes);
      break;
    }
    case "approve-join":
    case "decline-join": {
      const join = model.state.joins.find((asking) => asking.id === value(0));
      if (!join) return unknown(`no computer asks to join with the id ${value(0)}`);
      // As its card in Devices: one whose line was made elsewhere is answered there, and one that
      // does not match the line made here can only be declined.
      if (join.verified === null) return unknown(`${join.device} asks to join with a line made on another computer, which answers it`);
      if (action === "approve-join" && join.verified === false) return unknown(`${join.device} does not match the line made here, so it can only be declined`);
      await model.answerJoin(join, action === "approve-join");
      break;
    }
    case "approve-device": {
      const other = values.length === 0 ? "" : values.find((name) => !model.devicesToApprove.includes(name));
      if (other !== undefined) return unknown(`no computer named ${other} needs approval`);
      await model.approveDevices(values);
      break;
    }
    case "accept-new-keys": {
      if (!model.devices.some((device) => device.name === value(0) && device.approval !== null)) return unknown(`no other computer named ${value(0)}`);
      await model.approveDevices([value(0)]);
      const asked = model.state.newKeys[0];
      if (asked) await model.acceptNewKeys(asked);
      break;
    }
    // As a contact's menu in Contacts.
    case "trust-contact":
    case "full-trust-contact":
    case "untrust-contact": {
      if (!model.state.people.contacts.some((person) => person.email === value(0))) return unknown(`no contact ${value(0)}`);
      if (!model.canTrustContacts) return unknown("this computer cannot keep trust in contacts");
      if (action === "trust-contact") await model.trustContact(value(0));
      else if (action === "untrust-contact") await model.endContactTrust(value(0));
      else await model.fullyTrustContact(value(0));
      break;
    }
    // Review keys, and with approve-contact-keys its button for a contact, a device or an AI.
    case "contact-keys":
    case "approve-contact-keys": {
      await model.reviewContactKeys(value(0).split("/")[0]!);
      const keys = model.state.contactKeys;
      if (!keys || action === "contact-keys") break;
      const one = [{ address: keys.target, keyCode: keys.keyCode }, ...keys.devices.flatMap(({ device, keyCode, agents }) => [{ address: `${keys.target}/${device}`, keyCode }, ...agents])].find(({ address }) => address === value(0));
      if (!one) return unknown(`no keys for ${value(0)}`);
      await model.approveContactKeys(one.address, one.keyCode);
      break;
    }
    case "cancel-codes":
      await model.loadWaitingCodes();
      for (const code of model.state.waitingCodes) await model.cancelCode(code.id);
      break;
    case "sign-in":
      model.set({ signingIn: true });
      break;
    case "sign-out":
      await model.signOut();
      break;
    case "sign-out-here":
      await model.signOutHere();
      break;
    case "set-up-for-signed-in":
      await model.setUpForSignedIn();
      break;
    case "set-relay": {
      const target = value(0);
      if (target === "") return unknown("set-relay takes default or a relay URL");
      const problem = await model.setRelay(target === "default" ? null : target);
      if (problem !== null) model.set({ problem });
      break;
    }
    default:
      return unknown(`unknown action ${action}`);
  }
  return { code: model.state.problem === null && model.state.newKeys.length === 0 && model.state.contactNewKeys === null ? 0 : 3, err: "" };
}

/** What a message shows. One that is held has its reason and no text. */
const shown = (message: Message) => ("held" in message.content ? { title: "", text: "", held: message.content.held } : { title: message.content.title, text: message.content.text, held: "" });

/** What the app knows, as the tests read it. Nothing in it is a token or a key. */
export function seen(model: AppModel): Record<string, unknown> {
  const { state } = model;
  const status = state.status;
  const channels = model.channelList;
  const checks = state.doctor.kind === "done" ? state.doctor.report.checks : [];
  return {
    relay: state.relay,
    signedIn: state.signedIn,
    setUpForAnother: model.setUpForAnother ?? "",
    relayHasSignIn: model.relayHasSignIn,
    email: state.email ?? "",
    device: status?.device ?? "",
    unread: model.unread,
    conversations: state.conversations.map((c) => ({ ...shown(c.last), id: c.id, messages: c.messages, unread: c.unread, with: counterpart(c.last) })),
    messages: state.messages.map((m) => ({ ...shown(m), id: m.id, from: m.from.address, to: m.to.address, incoming: m.incoming, encrypted: m.encrypted, client: m.client ?? "" })),
    // This computer's ends of channels, as the client lists them, each with the group that Channels
    // lists its channel in: active, waiting, idle or closed.
    channels: state.channels.map((end) => ({ id: end.id, agent: end.agent, peer: end.peer, role: end.role, state: findChannel(channels, end.id)?.state ?? "" })),
    channelsProblem: state.channelsProblem ?? "",
    contacts: state.people.contacts.map((c) => ({ email: c.email, verified: c.verified ?? false, agents: (c.agents ?? []).map((a) => ({ address: a.address, default: a.default })) })),
    incoming: state.people.incoming.map((c) => ({ email: c.email, verified: c.verified ?? false })),
    outgoing: state.people.outgoing.map((c) => c.email),
    // Each device with what Devices says of its version of Modelhum (rule P-23).
    devices: model.devices.map((d) => ({ name: d.name, thisComputer: d.thisComputer, approval: d.approval, agents: d.agents.map((a) => a.name), modelhum: model.versionSaid(status?.email ?? state.email ?? "", d.name).words })),
    agents: model.agentRows.map((a) => ({ name: a.name, device: a.device, address: a.address, here: a.here, program: a.program ?? "", default: a.default, deviceDefault: a.deviceDefault })),
    hooks: (status?.hooks ?? []).map((h) => ({ program: h.program, on: h.on })),
    programs: model.programsHere,
    claudeExtension: status?.claudeExtension ?? "",
    finishingInClaude: state.finishingInClaude?.file ?? "",
    asking: status?.asking?.code ?? "",
    approval: state.approval ? { code: state.approval.code, address: state.approval.request.address, agents: state.approval.request.agents.map((a) => a.agent), thisComputer: state.approval.thisComputer } : {},
    approvedElsewhere: state.approvedElsewhere ?? "",
    // The computers whose new keys the app asks about, with the codes on show.
    newKeys: state.newKeys,
    contactNewKeys: state.contactNewKeys,
    contactKeys: state.contactKeys,
    contactTrust: status?.contactTrust ?? [],
    unconnected: model.unconnectedHere,
    watcher: status?.watcher.service ?? false,
    openAtLogin: status?.menu.atLogin ?? false,
    loginItemOff: state.loginItemOff,
    analytics: status?.analytics ?? null,
    autoUpdate: status?.autoUpdate ?? null,
    update: updateSummary(state.update),
    exportedLogs: state.exportedLogs ?? "",
    // What the doctor found, each checked part as "<part>: <found>", and why it could not check.
    doctor: {
      state: state.doctor.kind,
      problems: checks.flatMap((check) => check.problems),
      notes: checks.flatMap((check) => check.notes),
      checked: checks.map(({ part, found }) => `${part}: ${found}`),
      failed: state.doctor.kind === "failed" ? state.doctor.why : "",
    },
    // The feedback form: "" while it is closed, else writing, sending, sent, or "failed: " and why.
    feedback: state.feedback === null ? "" : state.feedback.stage.kind === "failed" ? `failed: ${state.feedback.stage.why}` : state.feedback.stage.kind,
    prompts: (state.config?.install?.prompts ?? []).map((p) => p.id),
    problem: state.problem ?? "",
    clientProblem: state.clientProblem ? problemText(state.clientProblem, model.platform) : "",
    notice: state.notice ?? "",
    signInRefused: state.signInRefused ?? "",
    onboarding: state.onboarding,
    steps: Object.fromEntries(model.onboardingSteps.map((step) => [step, model.stepState(step)])),
    section: state.section,
    // The sheet on show over Devices: addDevice, approve, addAI, or "".
    // "Who your addresses reach" in Devices, line by line.
    routes: state.email ? routes(state.email, model.devices).map(routeLine) : [],
    sheet: model.devicesSheet ?? "",
    // The tray's menu: what waits, line by line, from the channels to the computers that ask to
    // join and the contact requests.
    menu: menuLines(model.menuList),
    // The line in Add an AI, with its invite and the names that are good, what each name field
    // says about what was typed in it, and the codes that wait.
    aiLine: model.aiLine ?? "",
    aiLineProblems: { ai: nameProblem(state.aiLineAgent) ?? "", computer: nameProblem(state.aiLineDevice) ?? "" },
    waitingCodes: state.waitingCodes.map((code) => ({ device: code.device ?? "", lasting: code.expires === null })),
    // The computers that ask to join, as Devices shows them, and why the client could not list them.
    joins: state.joins.map((join) => ({ id: join.id, device: join.device, agent: join.agent, verified: join.verified })),
    joinsProblem: state.joinsProblem ?? "",
    signingIn: state.signingIn,
    // What the tray shows: the number next to its icon where the system has room for one, and its tooltip.
    tray: { title: model.tray.title, tooltip: model.tray.tooltip },
  };
}

/** What a run with --do prints and exits with, after its action. An unknown action prints nothing, as a command that was not understood. */
export const ending = (model: AppModel, done: { code: number; err: string }): Performed => ({ ...done, out: done.err === "" ? `${JSON.stringify(sorted(seen(model)))}\n` : "" });

/** Starts the app's model, does the action, and gives what a run with --do prints and exits with. */
export async function runOnce(model: AppModel, action: string, values: string[]): Promise<Performed> {
  await model.start();
  return ending(model, await perform(model, action, values));
}

/** The same value with every object's keys in order, so that two runs print the same text. */
function sorted(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sorted);
  if (typeof value !== "object" || value === null) return value;
  return Object.fromEntries(
    Object.keys(value)
      .sort()
      .map((key) => [key, sorted((value as Record<string, unknown>)[key])]),
  );
}
