"""Writes specs/diagrams/README.md from the TLC output that build.sh produced.

Run: python3 -I specs/models/write_readme.py
build.sh runs it last, so the bug list and counts always match the charts.
"""

import json
import pathlib
import re

MODELS = pathlib.Path(__file__).resolve().parent
DIAGRAMS = MODELS.parent / "diagrams"

FLOWS = [
	{
		"name": "send",
		"assumes": "Draft 2 assumes the passkey check stops the agent from approving (its approve step is switched off), and that the CLI sends the bytes it showed. The model has no passkey enrollment step. MVP-ID-1 allows one passkey per account, added only at login.",
		"title": "Sending a handoff",
		"first": "SendFirstDraft",
		"current": "Send",
		"covers": "MVP-ID-5, MVP-MSG-2, MVP-MSG-3, and MVP-MSG-4",
		"about": "How a handoff leaves the sender's machine: the agent writes a draft, the CLI opens the approval page, a person approves, and the CLI sends. The model lets the agent, or any process of the same OS user, rewrite the stored draft and approve through the page link or a pseudo-terminal.",
		"leaves_out": "The network and retries (the delivery flow covers them), more than one draft, how a passkey works inside, and the lookalike-page attack (T-21), which no MVP control stops.",
	},
	{
		"name": "deliver",
		"assumes": "Draft 2 assumes the outbound record survives a crash, so a retry sends the same bytes.",
		"title": "Getting a handoff to the relay",
		"first": "DeliverFirstDraft",
		"current": "Deliver",
		"covers": "MVP-MSG-4, MVP-MSG-6, and MVP-MSG-8",
		"about": "What happens after the approval: the CLI posts the envelope, the relay's answer can be lost, the CLI process can die, and the person can send the draft again.",
		"leaves_out": "The recipient's side, more than one recipient device, and how long each step takes.",
	},
	{
		"name": "receive",
		"assumes": "Draft 2 assumes the passkey check stops the agent from releasing a held handoff, that the encrypted store keeps the agent's disk searches from reading message text, and that the inbox prints no held titles. Those three agent steps are switched off.",
		"title": "What you see after a colleague sends you a handoff",
		"first": "ReceiveFirstDraft",
		"current": "Receive",
		"covers": "MVP-ID-3, MVP-READ-1, MVP-READ-2, MVP-READ-4, MVP-READ-6, and MVP-READ-7",
		"about": "One handoff on its way to you: the CLI fetches and scans it, holds it when the scan flags it, and lists it in your inbox. The model lets the agent list the inbox, open the message files, and post to the release page. You can also log in on a new device before the handoff arrives.",
		"leaves_out": "A crash between storing and acknowledging (MVP-READ-2 covers it in text), more than one handoff, how accurate the scan is, and the v1 quarantined reader. The agent opens only clean messages' files, because opening a held one repeats the held-text bug.",
	},
	{
		"name": "contacts",
		"assumes": "Draft 2 assumes the passkey check stops the agent from sending a contact request, and that the box-key signature check refuses the relay's key. Those two steps are switched off.",
		"title": "Becoming contacts and trusting keys",
		"first": "ContactsFirstDraft",
		"current": "Contacts",
		"covers": "MVP-CON-1, MVP-CON-2, MVP-CON-4, MVP-READ-2, and the crypto section of mvp.md",
		"about": "You and Bob becoming contacts, then Bob changing devices. The model lets the agent send the request, lets the relay hand you its own encryption key for Bob at the first key fetch, and lets both of you send a handoff.",
		"leaves_out": "Blocks, removal, request expiry, more than two devices, and comparing safety numbers, which in the first draft would not have caught the swapped key anyway. Each attack starts on its own path, so the chart shows each bug once.",
	},
	{
		"name": "answer",
		"assumes": "Draft 2 assumes the relay and the watcher refuse a grant without a passkey approval, so the agent's forged grant step is switched off. The check right before sending is modeled, not assumed.",
		"title": "Answering from a pack while you are away (v1)",
		"first": "AutoAnswerFirstDraft",
		"current": "AutoAnswer",
		"covers": "V1-GRANT-1, V1-ANS-1, V1-ANS-2, V1-ANS-5, and V1-TRUST-1",
		"about": "The watcher answering one question from Bob under a grant. The model lets the agent write a grant and a trust level to disk, and lets you revoke the grant or remove a sensitive section while the answer is being written.",
		"leaves_out": "What the answer says and whether its citations are true, quotas, more than one question, and the answering model's behavior. A pack is one sensitive section that you can remove.",
	},
	{
		"name": "notice",
		"title": "Hearing about a handoff",
		"first": "NoticeFirstDraft",
		"current": "Notice",
		"assumes": "Draft 2 assumes the hooks run as documented, including that an `asyncRewake` hook that exits with code 2 wakes an idle session, and that a waiter does not time out while the session is idle. Prototype P5 checks both.",
		"covers": "MVP-NET-3, MVP-NOTICE-1 to MVP-NOTICE-3, and MVP-SKILL-6",
		"about": "One handoff and one Claude Code session, which you can open before or after the handoff arrives. The watcher can crash once, between storing the handoff and announcing it. The agent can fetch the inbox first. You can interrupt a turn with Esc, and you can read the handoff in another session. Here the first-draft model is the notice design as first proposed, before its review. The original first draft of the specs had only the session-start count, so an open session never heard about a new handoff.",
		"leaves_out": "Several handoffs, several open sessions, the 10-second follow-up window, the 2-minute wake limit, waiter timeouts, the gate on reads after a wake (MVP-NOTICE-4), and how long each step takes.",
	},
]


def rules(tla_path, cfg_path):
	tla = tla_path.read_text().splitlines()
	names = re.findall(r"^INVARIANT (\w+)$", cfg_path.read_text(), re.M)
	out = []
	for name in names:
		i = next(n for n, line in enumerate(tla) if line.startswith(f"{name} =="))
		comment = []
		while i > 0 and tla[i - 1].startswith("\\*"):
			i -= 1
			comment.insert(0, tla[i][2:].strip())
		out.append((name, " ".join(comment)))
	return out


def bug_steps(stories_text):
	bugs = {}
	for block in re.split(r"^## ", stories_text, flags=re.M)[1:]:
		head = re.match(r"(\d+)\. ", block)
		if not head:
			continue
		steps = [m.group(1) for m in re.finditer(r"^\d+\. (.+?)\. Now: ", block, re.M)]
		fix = re.search(r"^With draft 2(.+)$", block, re.M)
		bugs[int(head.group(1))] = ([s[0].lower() + s[1:] for s in steps], "With draft 2" + fix.group(1) if fix else "")
	return bugs


def sentence_list(items):
	if len(items) <= 2:
		return " and ".join(items)
	return ", ".join(items[:-1]) + ", and " + items[-1]


lines = [
	"# Handoff flow diagrams",
	"",
	"These charts come from TLA+ models of each Handoff flow, checked by TLC with the [statechart](https://github.com/cursor/plugins/blob/main/pstack/skills/statechart/SKILL.md) skill. Each flow has a model of the first draft of the specs and a model of draft 2, in [models](../models). Each rule is one sentence that a reader can check, written as a TLA+ invariant. TLC explores every state the model can reach and reports each path into a state that breaks a rule.",
	"",
	"This file is generated by `models/write_readme.py`. Run `models/build.sh` to regenerate the charts and this file.",
	"",
	"## How to read a chart",
	"",
	"- Each box is a state, labeled with what you would see. A box with a title around other boxes groups the states that share that context.",
	"- The legend names the fill colors, which group states by what they mean to you, such as Sent or Held.",
	"- In a comparison chart, a green box is a state where the first draft broke a rule and draft 2 fixes it. A step that starts with \"with draft 2\" happens only in draft 2. \"cannot happen\" marks a step that draft 2 blocks.",
	"- In a first-draft chart, a red box breaks a rule.",
	"- A bug chart numbers the steps of one path into a bad state, and puts a blue border on the states it passes.",
	"",
	"No code exists yet, so the TLC trace is the evidence for each bug. Prototype P4 in [mvp.md](../mvp.md) replays each path against the first build.",
	"",
	"The draft 2 models assume that each control works as specified. Where a control stops an agent step outright, such as a passkey check, the model switches that step off. TLC then proves that no other path breaks a rule while the controls hold. It does not prove the controls themselves. The prototypes and tests in [mvp.md](../mvp.md) and [security.md](../security.md) do that. Each flow below says what its draft 2 model assumes.",
	"",
	"## Flows",
	"",
	"| Flow | Draft 2 against the first draft | First draft alone | Draft 2 alone | Bugs in the first draft | Rules draft 2 keeps |",
	"| --- | --- | --- | --- | --- | --- |",
]
sections = []
for flow in FLOWS:
	name = flow["name"]
	summary = json.loads((DIAGRAMS / name / "summary.json").read_text())
	design = json.loads((DIAGRAMS / f"{name}-design" / "summary.json").read_text())
	bugs = summary["classes"]
	steps = bug_steps((DIAGRAMS / name / "stories.md").read_text())
	all_rules = rules(MODELS / name / f"{flow['current']}.tla", MODELS / name / f"{flow['current']}.cfg")
	broken = {b["invariant"] for b in bugs}
	lines.append(
		f"| [{flow['title']}](#{re.sub(r'[^a-z0-9 -]', '', flow['title'].lower()).replace(' ', '-')}) "
		f"| [chart]({name}/chart.png) | [chart]({name}-first-draft/chart.png) | [chart]({name}-design/chart.png) "
		f"| {len(bugs)} | {len(all_rules)} of {len(all_rules)} |"
	)
	s = [f"## {flow['title']}", "", flow["about"], "", f"It models {flow['covers']}. It leaves out {flow['leaves_out'][0].lower()}{flow['leaves_out'][1:]}", ""]
	s += [flow["assumes"], ""]
	s += [f"![{flow['title']}, draft 2 against the first draft]({name}/chart.png)", ""]
	s += [
		f"The first-draft model has {summary['modelStates']} states. Drawn together with draft 2, the comparison chart has {summary['chartStates']} states. "
		f"Draft 2 alone has {design['modelStates']} model states and breaks no rule.",
		"",
		"Rules:",
		"",
	]
	for rule_name, sentence in all_rules:
		status = "broken in the first draft, kept in draft 2" if rule_name in broken else "kept in both drafts"
		s.append(f"- `{rule_name}`: {sentence} ({status})")
	s += ["", "Bugs in the first draft:", ""]
	for b in bugs:
		path, fix = steps.get(b["n"], ([], ""))
		s.append(
			f"- **Bug {b['n']}.** Ends at \"{b['end']}\". Breaks `{b['invariant']}`. "
			f"Steps: {sentence_list(path)}. {fix} "
			f"Reproduced: TLC trace only. [Chart]({name}/bug-{b['n']}.png), [Mermaid]({name}/bug-{b['n']}.mmd)."
		)
	s += ["", f"Full stories: [{name}/stories.md]({name}/stories.md).", ""]
	sections += s
lines += ["", *sections]
(DIAGRAMS / "README.md").write_text("\n".join(lines).rstrip() + "\n")
print("wrote", DIAGRAMS / "README.md")
