import assert from "node:assert/strict";
import { mkdirSync, writeFileSync } from "node:fs";
import { join } from "node:path";
import { after, test } from "node:test";
import {
  AppModel,
  channelComputers,
  channelList,
  channelNames,
  channelTitle,
  channelLabelKey,
  messageSender,
  channelSessions,
  closeVerb,
  findChannel,
  menuLines,
  menuList,
  messageRoute,
  parseInviteLine,
} from "../app/src/model.ts";
import { channelsListed, conversationDetail, parse, Unreadable, type ChannelEnd, type Conversation, type Message, type Side } from "../app/src/types.ts";
import { FLAVOR } from "../client/src/flavor.ts";
import { newAgentKeys } from "../client/src/seal.ts";
import { standIn, windowBuilt, windowServer, type WindowServer } from "./app-backend.ts";
import { eventually, findChrome, launch, type Browser } from "./browser.ts";
import { BIN, BIN_ARGS, messageId, relayAndMachines, threadId } from "./harness.ts";

const chrome = findChrome();
const onlyWithPictures =
  process.env.MODELHUM_TEST_RELAY
    ? "needs the tests' own relay"
    : chrome === null
      ? "no Chrome on this machine"
      : !windowBuilt()
        ? "the window is not built: (cd app && npm run build)"
        : false;

let browser: Promise<Browser> | null = null;
let served: Promise<WindowServer> | null = null;
after(async () => {
  try {
    await (await browser)?.close();
  } finally {
    await (await served)?.close();
  }
});

const { machine } = relayAndMachines();
type Machine = ReturnType<typeof machine>;

const claude = (session: string) => ({ CLAUDECODE: "1", CLAUDE_CODE_SESSION_ID: session });
const codex = (session: string) => ({ CODEX_THREAD_ID: session });
const grok = (session: string) => ({ MODELHUM_HARNESS: "grok", CLAUDE_CODE_SESSION_ID: session });

const CONNECT_LINE = /modelhum connect-to-channel (\S+) (thr_[0-9A-Z]{26})(?: --full-trust)?/;
const JOIN_LINE = /modelhum connect-to-channel (\S+) (thr_[0-9A-Z]{26}) --join ([A-Za-z0-9_-]{43})(?: (--full-trust))?/;

const environment = (who: Machine, extra: Record<string, string> = {}) =>
  who.env({ MODELHUM_BIN: [BIN, ...BIN_ARGS].join("\n"), MODELHUM_SERVICE_DRY_RUN: "1", ...extra });

const SHOTS = process.env.MODELHUM_SCREENSHOTS || null;
const saveShot = async (page: { shot: () => Promise<Buffer> }, name: string) => {
  if (!SHOTS) return;
  mkdirSync(SHOTS, { recursive: true });
  writeFileSync(join(SHOTS, `${name}.png`), await page.shot());
};

test("types and model parse unified group channels without breaking 1:1 payloads", () => {
  const now = Date.UTC(2026, 10, 20, 12);
  const minute = 60_000;
  const side = (email: string, name: string | null, device: string, agent: string): Side => ({
    email,
    name,
    device,
    agent,
    address: `${email}/${device}/${agent}`,
    verified: true,
  });
  const anaClaude = side("ana@acme.test", "Ana", "studio", "claude");
  const anaCodex = side("ana@acme.test", "Ana", "studio", "codex");
  const anaGrok = side("ana@acme.test", "Ana", "studio", "grok");
  const bobMain = side("bob@partner.test", "Bob Lee", "laptop", "main");

  const oneToOne = parse(
    channelsListed,
    JSON.stringify({
      conversations: [
        {
          id: "thr_01J00000000000000000000001",
          messages: 1,
          unread: 0,
          started: now - 10 * minute,
          last: {
            id: "msg_01J00000000000000000000001",
            thread: "thr_01J00000000000000000000001",
            at: now - 10 * minute,
            state: "read",
            from: anaClaude,
            to: anaCodex,
            incoming: true,
            encrypted: true,
            client: "dev",
            title: "Direct",
            held: null,
            preview: "Hello",
          },
        },
      ],
      channels: [
        {
          id: "thr_01J00000000000000000000001",
          agent: "claude",
          address: anaClaude.address,
          peer: anaCodex.address,
          role: "opened",
          opened: now - 10 * minute,
          closesAt: null,
          closed: false,
          line: null,
          session: "Main",
          folder: "~/src/app",
        },
      ],
      clients: [],
    }),
  );
  assert.equal("isGroup" in oneToOne.channels[0]!, false);
  assert.equal("mentions" in oneToOne.conversations[0]!.last, false);
  const direct = findChannel(channelList(oneToOne.channels, oneToOne.conversations, new Map(), now), oneToOne.channels[0]!.id)!;
  direct.opener.session = "Fix the relay";
  for (const subject of ["Deploy the worker", "Review notes"]) {
    direct.conversation!.subject = subject;
    assert.equal(channelTitle(direct), subject);
  }
  direct.conversation!.subject = "\u2800\u200b";
  assert.equal(channelTitle(direct), "Fix the relay");

  const groupId = "thr_01J00000000000000000000002";
  const parsedGroup = parse(
    channelsListed,
    JSON.stringify({
      conversations: [
        {
          id: groupId,
          messages: 2,
          unread: 1,
          started: now - 5 * minute,
          last: {
            id: "msg_01J00000000000000000000002",
            thread: groupId,
            at: now - 2 * minute,
            state: "delivered",
            from: anaCodex,
            to: anaClaude,
            incoming: true,
            encrypted: true,
            client: "dev",
            title: "",
            held: null,
            preview: "@claude @grok Checking in",
            mentions: [anaClaude.address, anaGrok.address],
            kind: "message",
            seq: 4,
          },
        },
      ],
      channels: [
        {
          id: groupId,
          agent: "claude",
          address: anaClaude.address,
          peer: anaCodex.address,
          role: "opened",
          opened: now - 5 * minute,
          closesAt: null,
          closed: false,
          line: null,
          session: "Review",
          folder: "~/src/app",
          isGroup: true,
          mode: "mention",
          maxAutoTurns: 6,
          members: [
            { address: anaClaude.address, role: "admin" },
            { address: anaCodex.address, role: "member" },
            { address: anaGrok.address, role: "member" },
          ],
          pendingJoins: [{ id: "rjn_01J00000000000000000000001", address: bobMain.address, at: now - minute }],
        },
      ],
      clients: [],
    }),
  );

  const programs = new Map([
    [anaClaude.address, "claude"],
    [anaCodex.address, "codex"],
    [anaGrok.address, "grok"],
  ]);
  const list = channelList(parsedGroup.channels, parsedGroup.conversations, programs, now);
  const channel = findChannel(list, groupId)!;
  assert.equal(channel.isGroup, true);
  assert.equal(channel.mode, "mention");
  assert.equal(channel.maxAutoTurns, 6);
  assert.equal(channel.members.length, 3);
  assert.equal(channel.pendingJoins.length, 1);
  assert.equal(channel.canInvite, true);
  assert.equal(channel.canLeave, true);
  assert.equal(channel.canClose, true);
  assert.equal(closeVerb(channel), "Close");
  assert.equal(channelNames(channel), "Claude Code, Codex +1");
  assert.equal(channelComputers(channel), "studio");
  assert.equal(channelSessions(channel), null);

  const menu = menuLines(menuList(list, [], [], { kind: "unknown" }, now));
  assert.deepEqual(menu, [
    "[active] Claude Code, Codex +1 · 3 members",
    "1 join request waiting · Approve in Modelhum…",
  ]);

  const detail = parse(
    conversationDetail,
    JSON.stringify({
      messages: [
        {
          id: "msg_1",
          thread: groupId,
          at: now - 4 * minute,
          state: "read",
          from: anaClaude,
          to: anaCodex,
          incoming: false,
          encrypted: true,
          client: "dev",
          title: "",
          held: null,
          body: "Pre-promotion direct",
        },
        {
          id: "msg_2",
          thread: groupId,
          at: now - 3 * minute,
          state: "delivered",
          from: anaCodex,
          to: anaClaude,
          incoming: true,
          encrypted: true,
          client: "dev",
          title: "",
          held: null,
          body: "@claude @grok Checking in",
          mentions: [anaClaude.address, anaGrok.address],
          kind: "message",
          seq: 2,
        },
        {
          id: "msg_3",
          thread: groupId,
          at: now - 2 * minute,
          state: "read",
          from: anaGrok,
          to: anaClaude,
          incoming: true,
          encrypted: true,
          client: "dev",
          title: "",
          held: null,
          body: "Status update",
          mentions: ["all"],
          kind: "fyi",
          seq: 3,
        },
        {
          id: "msg_4",
          thread: groupId,
          at: now - minute,
          state: "read",
          from: anaClaude,
          to: anaCodex,
          incoming: false,
          encrypted: true,
          client: "dev",
          title: "",
          held: null,
          body: "Quiet note",
          mentions: [],
          kind: "fyi",
          seq: 4,
        },
      ],
    }),
  );
  const [m1, m2, m3, m4] = detail.messages as [Message, Message, Message, Message];
  assert.equal(messageRoute(m1, channel), "Claude Code → Codex");
  assert.equal(messageRoute(m2, channel), "Codex → @claude, @grok");
  assert.equal(messageRoute(m3, channel), "Grok → all (FYI)");
  assert.equal(messageRoute(m4, channel), "Claude Code (FYI)");

  const gemini = side("ana@acme.test", "Ana", "studio", "gemini");
  const room = {
    ...parsedGroup.channels[0],
    address: anaCodex.address,
    agent: "codex",
    members: [
      { address: anaCodex.address, role: "admin", localName: "planner" },
      { address: anaCodex.address, role: "member", seat: "s2", localName: "reviewer" },
      { address: gemini.address, role: "member", localName: "tests" },
    ],
  };
  const named = parse(channelsListed, JSON.stringify({
    ...parsedGroup,
    channels: [{ ...room, role: "joined", seat: "s2", session: "Review" }, { ...room, session: "Plan" }],
  }));
  const team = findChannel(channelList(named.channels, [], programs, now), groupId)!;
  assert.equal(channelNames(team), "Codex @planner, Codex @reviewer +1");
  assert.equal(channelTitle(team), "Plan");
  assert.equal(messageRoute({ ...m2, fromSeat: "s2", mentions: [anaCodex.address + "#"] }, team), "Codex @reviewer → @planner");
  assert.equal(messageRoute({ ...m2, mentions: [anaCodex.address + "#s2"] }, team), "Codex @planner → @reviewer");
  assert.equal(messageRoute({ ...m2, mentions: [anaCodex.address] }, team), "Codex @planner → @studio/codex");
  assert.equal(messageRoute({ ...m2, from: gemini, mentions: ["all"] }, team), "Gemini CLI @tests → all");

  for (const kind of ["handoff", "control"] as const) {
    const parsed = parse(
      conversationDetail,
      JSON.stringify({
        messages: [
          {
            id: `msg_${kind}`,
            thread: groupId,
            at: now - minute,
            state: "read",
            from: anaClaude,
            to: anaCodex,
            incoming: false,
            encrypted: true,
            client: "dev",
            title: "",
            held: null,
            body: kind,
            kind,
          },
        ],
      }),
    );
    assert.equal(parsed.messages[0]!.kind, kind);
  }
  assert.throws(
    () =>
      parse(
        conversationDetail,
        JSON.stringify({
          messages: [
            {
              id: "msg_invalid",
              thread: groupId,
              at: now - minute,
              state: "read",
              from: anaClaude,
              to: anaCodex,
              incoming: false,
              encrypted: true,
              client: "dev",
              title: "",
              held: null,
              body: "Invalid kind",
              kind: "bogus",
            },
          ],
        }),
      ),
    Unreadable,
  );

  const memberEnd: ChannelEnd = {
    id: groupId,
    agent: "main",
    address: bobMain.address,
    peer: anaClaude.address,
    role: "joined",
    opened: now - 5 * minute,
    closesAt: null,
    closed: false,
    line: null,
    session: "Bob",
    folder: null,
    isGroup: true,
    mode: "mention",
    maxAutoTurns: 6,
    members: [
      { address: anaClaude.address, role: "admin" },
      { address: anaCodex.address, role: "member" },
      { address: bobMain.address, role: "member", introducedBy: anaClaude.address },
    ],
    pendingJoins: [],
  };
  const bobConv: Conversation = {
    id: groupId,
    messages: 1,
    unread: 0,
    started: now - 5 * minute,
    last: m2,
  };
  const bobChannel = findChannel(channelList([memberEnd], [bobConv], new Map(), now), groupId)!;
  assert.equal(bobChannel.canLeave, true);
  assert.equal(bobChannel.canClose, false);
  assert.equal(closeVerb(bobChannel), "Leave");
  assert.equal(bobChannel.members.find((m) => m.side.address === bobMain.address)?.introducedBy, anaClaude.address);

  const { command, home } = FLAVOR;
  const line = `${command} connect-to-channel ${anaClaude.address} ${groupId} --join ABCDEFGHIJKLMNOPQRSTUVWXYZ0123456789abcdefg --full-trust  # If ${command} is not installed here, run curl -fsSL https://relay.test/install.sh | sh and follow what it prints. Then run this line with ~/${home}/bin/${command} in place of ${command}.`;
  assert.equal(parseInviteLine(JSON.stringify({ line, room: groupId })), line);
  assert.equal(parseInviteLine(`Created an invite.\n\nTo connect another AI session, paste this line:\n  ${line}\n`), line);
  for (const option of ["--normal-trust", "--full-trust=false"]) {
    const normal = line.replace("--full-trust", option);
    assert.equal(parseInviteLine(`Created an invite.\n\nTo connect another AI session, paste this line:\n  ${normal}\n`), normal);
  }
});

test("an open invitation shows only the opener until another session joins", { skip: onlyWithPictures, timeout: 60_000 }, async () => {
  const who = machine("invitation");
  const opener = codex("inviter");
  await who.ok(["setup", "--email", "invitation@acme.test", "--name", "invitation"], undefined, opener);
  await who.ok(["agents", "add"], undefined, claude("setup"));
  mkdirSync(join(who.userHome, ".codex"), { recursive: true });
  writeFileSync(join(who.userHome, ".codex", "session_index.jsonl"), JSON.stringify({ id: "inviter", thread_name: "Billing migration" }) + "\n");
  const created = await who.ok(["create-channel-here"], undefined, opener);
  const [, address, id, seed] = JOIN_LINE.exec(created)!;

  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).page(environment(who), "channels", ["show"]), { width: 940, height: 620 });
  try {
    await eventually(() => page.run<boolean>(`document.documentElement?.dataset.ready === "1" && !!document.querySelector(".channel-row")`), "open invitation");
    const row = await page.run<string>(`document.querySelector(".channel-row").innerText`);
    assert.equal(await page.run(`document.querySelector(".channel-title").innerText`), "Open invitation", row);
    assert.match(row, /Codex/);
    assert.doesNotMatch(row, /Claude Code|Billing migration|↔/);
    assert.equal(await page.run(`document.querySelector(".conversation-heading h2").innerText`), "Open invitation");
    await saveShot(page, "open-invitation");

    const project = join(who.userHome, ".claude", "projects", "billing");
    mkdirSync(project, { recursive: true });
    writeFileSync(join(project, "review.jsonl"), JSON.stringify({ type: "custom-title", customTitle: "Invoice tests" }) + "\n");
    await who.ok(["connect-to-channel", address!, id!, "--join", seed!], undefined, claude("review"));
    await page.run(`location.reload()`);
    await eventually(() => page.run<boolean>(`document.querySelector(".channel-row")?.innerText.includes("Claude Code @invoice-tests")`).catch(() => false), "the actual joining session");
    assert.equal(await page.run(`document.querySelector(".channel-title").innerText`), "Billing migration");
    assert.match(await page.run<string>(`document.querySelector(".conversation-heading").innerText`), /Codex ↔ Claude Code @invoice-tests/);
    await saveShot(page, "joined-invitation");
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});

test("unified group channel renders members, mode, mentions, invite, approve/decline, and leave end-to-end in headless Chrome", { skip: onlyWithPictures, timeout: 60_000 }, async () => {
  const ana = machine("ana-grp");
  const bob = machine("bob-grp");
  const cara = machine("cara-grp");

  await ana.ok(["setup", "--email", "ana@acme.test", "--name", "Ana"], undefined, claude("setup"));
  await ana.ok(["agents", "add"], undefined, codex("setup"));
  await ana.ok(["agents", "add", "grok", "--for", "grok"], undefined, { MODELHUM_HARNESS: "grok" });

  await bob.ok(["setup", "--email", "bob@partner.test", "--name", "Bob Lee"], undefined, claude("setup"));
  await cara.ok(["setup", "--email", "cara@other.test", "--name", "Cara"], undefined, claude("setup"));

  await ana.ok(["--as", "claude", "contacts", "add", "bob@partner.test"]);
  await bob.ok(["--as", "claude", "contacts", "accept", "ana@acme.test"]);

  const a1 = claude("grp-claude");
  const a2 = codex("grp-codex");
  const a3 = grok("grp-grok");
  const b1 = claude("grp-bob");
  const c1 = claude("grp-cara");

  const created = await ana.ok(["create-channel-here", "--pair", "--full-trust"], undefined, a1);
  const connectMatch = CONNECT_LINE.exec(created);
  assert.ok(connectMatch, created);
  const [, openerAddr, channel] = connectMatch;
  const joined2 = await ana.ok(["connect-to-channel", openerAddr!, channel!, "--full-trust"], undefined, a2);
  await ana.ok(["read", messageId(joined2)], undefined, a1);
  const preMsg = messageId(await ana.ok(["send"], "Pre-promotion direct note", a1));
  await ana.ok(["read", preMsg], undefined, a2);

  const invited = await ana.ok(["channel", "invite", channel!], undefined, a1);
  const joinMatch = JOIN_LINE.exec(invited);
  assert.ok(joinMatch, invited);
  const [, invAddr, , seed] = joinMatch;
  await ana.ok(["connect-to-channel", invAddr!, channel!, "--join", seed!, "--full-trust", "--name", "reviewer"], undefined, a3);
  await ana.ok(["send", "--channel", channel!], "@claude @reviewer Checking in after promotion!", a2);
  await ana.ok(["send", "--channel", channel!, "--fyi", "--mention", "all"], "Build finished cleanly", a3);

  await bob.ok(["connect-to-channel", invAddr!, channel!, "--join", seed!], undefined, b1);
  await cara.ok(["connect-to-channel", invAddr!, channel!, "--join", seed!], undefined, c1);

  const checkModel = new AppModel(standIn(environment(ana), { mode: "do", section: "channels", action: null }));
  await checkModel.start();
  try {
    const ch = findChannel(checkModel.channelList, channel!)!;
    assert.equal(ch.isGroup, true);
    assert.equal(ch.members.length, 3);
    assert.equal(ch.pendingJoins.length, 2);
    assert.equal(checkModel.roomJoinsWaiting, 2);
    assert.match(checkModel.tray.tooltip, /2 channel join requests waiting/);
  } finally {
    checkModel.stop();
  }

  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).page(environment(ana), "channels", ["show"]), { width: 1080, height: 760 });
  try {
    await eventually(() => page.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), "Ana's channels window", 60_000);
    assert.equal(await page.run(`document.querySelectorAll(".pending-join-row").length`), 2);
    assert.equal(await page.run(`document.querySelector(".members-grid") === null`), true);
    await page.run(`document.querySelector(".conversation-state .link").click()`);
    await eventually(
      () => page.run<boolean>(`document.querySelectorAll(".members-grid .member-card").length === 3`).catch(() => false),
      "3 member cards in group detail",
    );

    await page.run(`document.querySelector(".conversation-state .menu button").click()`);
    const initial = await page.run<{
      rowText: string;
      detailText: string;
      middleCuts: string[];
      membersCount: number;
      pendingCount: number;
      buttons: string[];
    }>(`(() => ({
      rowText: document.querySelector(".channel-row.on")?.innerText ?? "",
      detailText: document.querySelector(".detail-panel")?.innerText ?? "",
      middleCuts: [...document.querySelectorAll(".detail-panel .middle-cut")].map((el) => el.textContent ?? ""),
      membersCount: document.querySelectorAll(".members-grid .member-card").length,
      pendingCount: document.querySelectorAll(".pending-join-row").length,
      buttons: [...document.querySelectorAll(".detail-panel .actions button, .conversation-state [role=menuitem]")].map((b) => b.innerText.trim()),
    }))()`);

    assert.equal(initial.membersCount, 3);
    assert.equal(initial.pendingCount, 2);
    assert.match(initial.rowText, /3 members · mention/);
    assert.match(initial.rowText, /Approval required/);
    assert.match(initial.detailText, /2 join requests/);
    assert.doesNotMatch(initial.rowText + initial.detailText, /Needs attention|unread|Mark as read/i);
    assert.match(initial.rowText, /\+1/);

    assert.match(initial.detailText, /Members\s+3 members/);
    assert.match(initial.detailText, /Mode\s+mention/);
    assert.match(initial.detailText, /Channel default\s+20 turns/);
    assert.match(initial.detailText, /Wakes on this computer\s+Up to 20, restore 1 every 10 s/);
    assert.match(initial.detailText, /admin/);
    assert.match(initial.detailText, /member/);
    assert.match(initial.detailText, /Grok @reviewer/);
    assert.ok(initial.middleCuts.some((t) => t.startsWith("Codex → @claude, @reviewer")), JSON.stringify(initial.middleCuts));
    assert.ok(initial.middleCuts.some((t) => t.startsWith("Grok @reviewer → all (FYI)")), JSON.stringify(initial.middleCuts));
    assert.ok(initial.middleCuts.some((t) => t.startsWith("Claude Code → Codex")), JSON.stringify(initial.middleCuts));
    assert.ok(initial.middleCuts.includes("bob@partner.test/bob-grp/claude"), JSON.stringify(initial.middleCuts));
    assert.ok(initial.middleCuts.includes("cara@other.test/cara-grp/claude"), JSON.stringify(initial.middleCuts));
    assert.match(initial.detailText, /full trust turns off for this channel/);
    assert.ok(initial.buttons.includes("Invite"), `expected Invite in ${JSON.stringify(initial.buttons)}`);
    assert.ok(initial.buttons.includes("Leave channel"), `expected Leave channel in ${JSON.stringify(initial.buttons)}`);
    assert.ok(initial.buttons.includes("Close channel"), `expected Close channel in ${JSON.stringify(initial.buttons)}`);

    await page.run(`document.querySelector(".conversation-state .menu button").click()`);
    await page.run(`(() => {
      const btn = [...document.querySelectorAll(".detail-panel .actions button")].find((b) => b.innerText.trim() === "Invite");
      btn.click();
    })()`);
    const createdInvite = await eventually(
      () => page.run<string | null>(`document.querySelector(".actions + .column .copybox .said")?.textContent ?? null`).catch(() => null),
      "Invite button to produce a --join invite line",
    );
    assert.match(createdInvite!, new RegExp(`^${FLAVOR.command} connect-to-channel \\S+ ${channel} --join [A-Za-z0-9_-]{43}(?: --full-trust)?  # .+install\\.sh .+$`));
    assert.equal(await page.run<number>(`document.querySelectorAll("[role=alertdialog]").length`), 0, "no error dialog on invite");
    await saveShot(page, "group-1-pending-and-invite");

    await page.run(`(() => {
      const row = [...document.querySelectorAll(".pending-join-row")].find((r) => (r.textContent ?? "").includes("cara@other.test"));
      const btn = [...row.querySelectorAll("button")].find((b) => b.innerText.trim() === "Decline");
      btn.click();
    })()`);
    await eventually(
      () => page.run<boolean>(`document.querySelectorAll(".pending-join-row").length === 1`).catch(() => false),
      "Cara's join request to be declined",
    );

    await page.run(`(() => {
      const row = [...document.querySelectorAll(".pending-join-row")].find((r) => (r.textContent ?? "").includes("bob@partner.test"));
      const btn = [...row.querySelectorAll("button")].find((b) => b.innerText.trim() === "Approve");
      btn.click();
    })()`);
    await eventually(
      () =>
        page
          .run<boolean>(
            `document.querySelectorAll(".pending-join-row").length === 0 && document.querySelectorAll(".members-grid .member-card").length === 4`,
          )
          .catch(() => false),
      "Bob to be approved into 4-member group",
    );
    await saveShot(page, "group-2-approved-four-members");
    const afterApprove = await page.run<{ detailText: string; middleCuts: string[] }>(`(() => ({
      detailText: document.querySelector(".detail-panel")?.innerText ?? "",
      middleCuts: [...document.querySelectorAll(".detail-panel .middle-cut")].map((el) => el.textContent ?? ""),
    }))()`);
    assert.match(afterApprove.detailText, /Members\s+4 members/);
    assert.match(afterApprove.detailText, /Bob Lee/);
    assert.ok(afterApprove.middleCuts.includes("Introduced by ana@acme.test/ana-grp/claude"), JSON.stringify(afterApprove.middleCuts));

    await page.run(`document.querySelector(".conversation-state .menu button").click()`);
    await page.run(`(() => {
      const btn = [...document.querySelectorAll(".conversation-state [role=menuitem]")].find((b) => b.innerText.trim() === "Leave channel");
      btn.click();
    })()`);
    await eventually(
      () => page.run<boolean>(`document.querySelector("[role=alertdialog]")?.innerText.includes("Leave this channel?") ?? false`).catch(() => false),
      "Leave channel confirmation dialog",
    );
    await page.run(`(() => {
      const dialog = document.querySelector("[role=alertdialog]");
      const btn = [...dialog.querySelectorAll("button")].find((b) => b.innerText.trim() === "Leave channel");
      btn.click();
    })()`);
    await eventually(
      () => page.run<boolean>(`document.querySelectorAll(".members-grid .member-card").length === 3`).catch(() => false),
      "Ana's Claude to leave and 3 members to remain",
    );
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }

  await bob.ok(["connect-to-channel", invAddr!, channel!], undefined, b1);
  await ana.ok(["send", "--channel", channel!, "--mention", "all"], "New group message", a2);
  const bobPage = await (await browser).open((await served).page(environment(bob), "channels", ["show"]), { width: 1080, height: 760 });
  try {
    await eventually(() => bobPage.run<boolean>(`document.documentElement.dataset.ready === "1"`).catch(() => false), "Bob's channels window", 60_000);
    await eventually(() => bobPage.run<boolean>(`document.querySelector(".transcript")?.innerText.includes("New group message")`), "group transcript");
    assert.doesNotMatch(await bobPage.run<string>(`document.querySelector(".transcript").innerText`), /Unverified email/);
    await bobPage.run(`document.querySelector(".conversation-state .link").click()`);
    await eventually(
      () => bobPage.run<boolean>(`document.querySelectorAll(".members-grid .member-card").length === 3`).catch(() => false),
      "Bob to see 3 members",
    );
    await bobPage.run(`document.querySelector(".conversation-state .menu button").click()`);
    const bobButtons = await bobPage.run<string[]>(
      `[...document.querySelectorAll(".conversation-state [role=menuitem]")].map((b) => b.innerText.trim())`,
    );
    assert.ok(bobButtons.includes("Leave channel"), `Bob sees Leave channel: ${JSON.stringify(bobButtons)}`);
    assert.ok(!bobButtons.includes("Close channel"), `Non-admin Bob must not see Close channel: ${JSON.stringify(bobButtons)}`);

    await bobPage.run(`(() => {
      const btn = [...document.querySelectorAll(".conversation-state [role=menuitem]")].find((b) => b.innerText.trim() === "Leave channel");
      btn.click();
    })()`);
    await eventually(
      () => bobPage.run<boolean>(`document.querySelector("[role=alertdialog]")?.innerText.includes("Leave this channel?") ?? false`).catch(() => false),
      "Bob leave confirmation",
    );
    await bobPage.run(`(() => {
      const dialog = document.querySelector("[role=alertdialog]");
      const btn = [...dialog.querySelectorAll("button")].find((b) => b.innerText.trim() === "Leave channel");
      btn.click();
    })()`);
    await eventually(
      () => bobPage.run<boolean>(`document.body.innerText.includes("No channels yet")`).catch(() => false),
      "Bob's channel list to clear after leaving",
    );
    assert.deepEqual(bobPage.problems, []);
  } finally {
    await bobPage.close();
  }

  const membersAfter = JSON.parse(await ana.ok(["--as", "codex", "channel", "members", channel!, "--json"])) as {
    members: { address: string; role: string }[];
  };
  assert.equal(membersAfter.members.length, 2);
  assert.ok(membersAfter.members.some((m) => m.role === "admin"), "admin succession kept an admin in the channel");
});

test("Channels keeps two sessions of the same AI distinct in closed history", { skip: onlyWithPictures, timeout: 60_000 }, async () => {
  const who = machine("history");
  const first = claude("planning");
  const second = claude("review");
  await who.ok(["setup", "--email", "history@acme.test", "--agent", "claude"]);
  const opened = await who.ok(["create-channel-here", "--pair", "--full-trust"], undefined, first);
  const [, address, id] = CONNECT_LINE.exec(opened)!;
  await who.ok(["connect-to-channel", address!, id!, "--full-trust"], undefined, second);
  await who.ok(["send", "--title", "\u2800"], "Starting the review", first);
  await who.ok(["send", "--title", "Review the migration"], "Can we keep the existing invoices?", first);
  await who.ok(["send"], "Yes. Only new invoices use the retry queue.", second);
  await who.ok(["send", "--title", "Closed this channel"], "Keep this note inline. Neither side can send on it now.", second);
  await who.ok(["send"], "x".repeat(518) + "👋🏽" + "line\n".repeat(100) + "End of report", second);
  await who.ok(["close-channel", id!, "--at", "1h"], undefined, first);
  await who.ok(["close-channel", id!], undefined, first);
  const pending = async () => parse(channelsListed, await who.ok(["channels", "--json"])).conversations.find((c) => c.id === id)?.unread;
  const before = await pending();
  assert.ok(before);

  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).page(environment(who), "channels", ["show"]), { width: 940, height: 620 });
  try {
    const click = async (label: string) => {
      const button = `[...document.querySelectorAll("button")].find(b => b.innerText.trim() === ${JSON.stringify(label)})`;
      await eventually(() => page.run<boolean>(`!!${button}`), label);
      await page.run(`${button}.click()`);
    };
    const type = async (selector: string, value: string) => {
      await page.run(`(() => {
        const field = document.querySelector("${selector}");
        Object.getOwnPropertyDescriptor(HTMLInputElement.prototype, "value").set.call(field, ${JSON.stringify(value)});
        field.dispatchEvent(new Event("input", { bubbles: true }));
      })()`);
    };
    await eventually(
      () => page.run<boolean>(`document.documentElement?.dataset.ready === "1" && document.body.innerText.includes("No open channels")`),
      "closed history without an open channel",
    );
    await click("View closed channels (1)");
    await eventually(() => page.run<boolean>(`document.body.innerText.includes("Only new invoices")`), "readable transcript");
    const text = await page.run<string>(`document.querySelector(".detail-panel").innerText`);
    assert.match(text, /Review the migration/);
    assert.match(text, /Full trust/);
    assert.match(text, /Keep this note inline/);
    assert.ok(text.includes("x".repeat(518) + "…"));
    assert.equal(await page.run(`document.querySelectorAll(".channel-event").length`), 3);
    assert.match(text, /Session 1[\s\S]+Can we keep[\s\S]+Session 2[\s\S]+Only new invoices/);
    assert.doesNotMatch(text, /thr_|End of report|Remove from|unread|Mark as read/i);
    assert.equal(await page.run(`document.querySelector(".nav.on .count")`), null);
    assert.equal(await pending(), before);
    assert.equal(await page.run(`document.querySelector(".channel-title").innerText`), "Review the migration");
    await saveShot(page, "closed-history");
    await click("Show more");
    assert.ok(await page.run(`document.body.innerText.includes("End of report")`));
    await click("Details");
    assert.ok(await page.run(`document.querySelector(".channel-details").innerText.includes("${id}")`));
    await click("Hide details");
    await page.run(`document.querySelector(".conversation-state .menu button").click()`);
    await click("Rename channel…");
    await click("Save");
    assert.equal(await page.run(`localStorage.getItem("${channelLabelKey(id!)}")`), null);
    await page.run(`document.querySelector(".conversation-state .menu button").click()`);
    await click("Rename channel…");
    await type("[role=alertdialog] input", "Invoice history");
    await click("Save");
    await type("[type=search]", "unrelated");
    assert.ok(await page.run(`document.body.innerText.includes("No matching closed channels")`));
    await type("[type=search]", "INVOICE");
    assert.equal(await page.run(`document.querySelector(".channel-title").innerText`), "Invoice history");
    await click("New channel");
    const guide = await page.run<string>(`document.querySelector("[role=dialog]").innerText`);
    assert.match(guide, /create-channel-here/);
    assert.match(guide, /start-session-on-device/);
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});

test("Inviting another AI keeps both sessions of the original AI identifiable", { skip: !!process.env.MODELHUM_TEST_RELAY }, async () => {
  const who = machine("sessions");
  const first = claude("first");
  const second = claude("second");
  await who.ok(["setup", "--email", "sessions@acme.test", "--agent", "claude"]);
  const [, address, id] = CONNECT_LINE.exec(await who.ok(["create-channel-here", "--pair"], undefined, first))!;
  await who.ok(["connect-to-channel", address!, id!], undefined, second);
  await who.ok(["channel", "invite", id!], undefined, first);
  await who.ok(["send", "--channel", id!], "Planning", first);
  await who.ok(["send", "--channel", id!], "Review", second);
  await who.ok(["close-channel", id!], undefined, first);
  const listed = parse(channelsListed, await who.ok(["channels", "--json"]));
  const group = findChannel(channelList(listed.channels, listed.conversations, new Map(), Date.now()), id!)!;
  const { messages } = parse(conversationDetail, await who.ok(["channels", id!, "--json"]));
  assert.equal(messages.at(-1)?.event, "closing");
  const senders = messages.filter((m) => !m.event).map((m) => messageSender(m, group));
  assert.match(senders[0]!, /Session 1 → all/);
  assert.match(senders[1]!, /Session 2 → all/);
});

test("Only the held message is removed after confirmation", { skip: onlyWithPictures }, async () => {
  const ana = machine("held");
  const bob = machine("sender");
  await ana.ok(["setup", "--email", "held@acme.test", "--agent", "claude"]);
  await bob.ok(["setup", "--email", "sender@acme.test"]);
  await bob.ok(["contacts", "add", "held@acme.test"]);
  await ana.ok(["contacts", "accept", "sender@acme.test"]);
  const to = "held@acme.test/held/claude";
  const thread = threadId(await ana.ok(["send", "--to", "sender@acme.test", "--new-agent"], "Status?", claude("ask")));
  const ordinary = messageId(await bob.ok(["send", "--channel", thread], "Keep this pending"));
  const held = await bob.sendRaw("main", to, { body: "Never display this", reply: { thread, id: ordinary } }, newAgentKeys());
  const list = async () => parse(channelsListed, await ana.ok(["channels", "--json"])).conversations;
  browser ??= launch(chrome!);
  served ??= windowServer();
  const page = await (await browser).open((await served).page(environment(ana), "channels", ["thread", thread]), { width: 940, height: 620 });
  try {
    await eventually(() => page.run<boolean>(`!!document.querySelector(".entry-body .link")`), "held message removal");
    const text = await page.run<string>(`document.querySelector(".transcript").innerText`);
    assert.match(text, /can't be shown/);
    assert.match(text, /Keep this pending/);
    assert.match(text, /Unverified email/);
    assert.doesNotMatch(text, /Never display this|Mark as read/);
    await page.run(`document.querySelector(".entry-body .link").click()`);
    await eventually(() => page.run<boolean>(`document.querySelector("[role=alertdialog]")?.innerText.includes("as read")`), "removal warning");
    assert.ok((await list()).some((c) => c.last.id === held && c.unread === 2));
    await page.run(`document.querySelector("[role=alertdialog] .buttons button:last-child").click()`);
    await eventually(async () => !(await list()).some((c) => c.last.id === held), "local removal");
    assert.ok((await list()).some((c) => c.last.id === ordinary && c.unread === 1));
    assert.deepEqual(page.problems, []);
  } finally {
    await page.close();
  }
});
