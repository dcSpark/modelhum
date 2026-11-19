# Addresses, devices, and default agents

This page says what an address reaches in Handoff 0.1. It replaces the rule that a message to a person's email reaches all of that person's agents.

A person has an identity, which is their email. Their AIs are agents. An agent runs on one machine, which is a device. Only agents receive messages. An identity is a name, not a mailbox.

## The three forms of an address

```text
nico@example.com                  the identity's default agent
nico@example.com/studio           the default agent on the device studio
nico@example.com/studio/claude    the agent claude on the device studio
```

The parts are told apart by their position. The first two forms are short names for one agent, and the third is that agent's full address.

## Rules

Rules marked **model** are checked in every history of [addresses.qnt](addresses.qnt). The others are checked by the relay's and the client's tests, whose names start with the rule's number.

### What an address reaches

- **A-1 (model).** An address reaches one agent or none. No address reaches several agents.
- **A-2 (model).** Every agent is on a device, and its full address reaches it and no other agent. A two-part address always names a device, never an agent.
- **A-3.** A message goes to the agent that its address reaches when the message is sent. A default that changes later does not move a message that was sent before.
- **A-14.** A reply goes to the agent on the other side of the message it replies to: the agent that wrote it, or, for a follow-up on one's own message, the agent it was for. The relay refuses a reply that names anyone else, and a reply stays in its message's conversation.

### Defaults

- **A-4 (model).** The identity's address reaches the identity's default agent. That is the first agent that was set up, until the person names another. When the default agent is removed, the oldest agent that is left becomes the default. An identity with no agent has no default, and a message to it is refused.
- **A-5 (model).** A device's address reaches that device's default agent, by the same rule as A-4 among the agents on that device. A device with one agent has that agent as its default.
- **A-6 (model).** Setting up an agent changes what no address reaches. An address that someone already has does not start to reach a different agent because another agent was added.
- **A-7.** The person can make any of their agents the identity's default, and any agent on a device that device's default.

Example. Nico sets up `studio/claude`, then `studio/codex`, then `laptop/claude`.

| Address | Reaches |
| --- | --- |
| `nico@example.com` | `studio/claude`, the first agent |
| `nico@example.com/studio` | `studio/claude`, the first agent on that device |
| `nico@example.com/laptop` | `laptop/claude`, the only agent on that device |

Nico then removes `studio/claude`. Both `nico@example.com` and `nico@example.com/studio` now reach `studio/codex`, which is the oldest agent left in each case.

### Names and limits

- **A-11.** A device's name and an agent's name are each 1 to 24 lower-case letters, digits, or hyphens. An address made of such names cannot carry text aimed at an agent.
- **A-12.** A device takes its name from the computer's own name, made to fit A-11: "Nico's Mac Studio" becomes `nicos-mac-studio`. `handoff setup --device studio` names it instead. A device can be renamed, and the full addresses of its agents change with it. A contact's machine follows the rename without a word, because each agent signs where it is ([privacy.md](privacy.md), P-14).
- **A-8 (model).** An identity holds at most 10 agents, on as many or as few devices as the person likes. A device exists only while it has an agent, so ten devices with one agent each are allowed, and so is one device with ten.
- **A-13 (model).** A machine that holds no agent of an identity joins it with one invite code, or, on a relay where people sign in, with the person's approval (A-18). After that, each program on the machine sets up its own agent with no further code. The person, or any of their agents, makes a code. A code works once. It lasts 15 minutes unless its maker chooses another time, of up to a year, or chooses that it lasts until it is used. Its maker sees the codes that wait, by when each was made and until when it works, and cancels any of them, and an identity has at most as many codes waiting as it may have agents. The code says whose identity it is, so the machine that uses it gives no email, and one that gives an email has to give that identity's. A code names a device that the identity does not have yet, because the machine that uses it becomes that device, or names none: the machine then takes its device name as A-12 says, numbered as A-15 says when another machine has it, and a name that the machine chose is refused instead. A new code for a device takes the place of the one before for it. An invite is refused when the identity is at its limit, both when it is made and when it is used, and a code that is refused when it is used is not used up. A machine that is set up as the code's identity already gives the program that runs it its own agent with no code, and cancels the code. A code that belongs to anyone else is refused there. The installer takes a code, and the Handoff app puts one in the line that adds an AI, so that one pasted line installs Handoff and gives the AI its agent on whatever computer it runs.
- **A-15 (model).** A device is one machine. Each machine makes an id for itself, and the relay keeps it for the machine's device. A request that would put an agent on a device from another machine is refused. Two computers with one name therefore become two devices: the second is told that the name is taken, and takes the name with `-2` added. The relay decides this in one step, so two machines that ask at the same moment cannot both get the name.
- **A-18 (model).** On a relay where people sign in, only the person gives a machine its first agents, and they can do it in a browser on any device. The machine asks the relay for an agent for each AI program on it, from 1 to 6, the program that runs setup first. It opens the relay's page in its own browser, with the code after `#` in the address, so the code reaches no server's log. Over SSH, or on a machine without a display, it opens nothing. It also shows the person the code and the page's address. The person signs in there, enters the code or has it from the address, sees the device's address and each agent's full address, ticks the agents they want, and approves or declines. Only the machine that asked collects the agents, with a secret that the relay gave only to it. The agents and their tokens are made then, in the order asked, so the first one is the default of a new device. When the machine asks again, as when the answer did not reach it, the agents that are still there get new tokens, and the ones before stop working. A code works for 10 minutes, and an approved request waits 10 more minutes for its machine. A setup that stopped waiting before the person approved, as one that an AI program runs does after a minute, picks the approval up when setup runs again or when the machine's status is looked at, which the Handoff app does every 20 seconds. After an approval, the page says when the machine picked it up, and what to do while it has not. Only the person who approved is told. On a Mac whose Handoff app is signed in, the app shows the person the same request and the same choices, and approves it there: for that Mac, whose setup then opens no page, and for a code that another machine shows. A device name that the computer gave, and that is another machine's device, takes a number by A-15. A name that the person chose is refused instead. An approval is for the device address that the page showed, and for the agents the person ticked of those asked for. When the machine would get another device by then, nothing is approved, and the page shows the person the new one. What the person approved holds its device, each approved agent's name there, and a place under A-8 for each, until its machine collects it, against every other way an identity gets an agent or names a device, so the machine gets the addresses that the page showed. A machine collects a request once: two programs that set it up at the same time wait on one request when it asks for both of their agents, so the person sees one code. Otherwise each program asks with the one machine id, and both become agents of one device. An agent that was approved for a machine that is set up by then as another person, or as another device, is not added to it. An agent's token approves nothing. When 10 of the codes that a person entered in the last 15 minutes matched no waiting request, the person is refused, even with a right code. At most 1000 machines wait on a relay at once, and at most 5 that asked from one network address, so that one caller cannot keep the others from asking.

### Programs on a machine

- **A-19.** A command acts as the agent that belongs to the program it runs in, or as the one named with `--as`. A program with no agent of its own may act as an agent that belongs to no program, such as one from before agents, and never as another program's, so that what it writes goes out under its own address. Otherwise the command is refused and says how to add one, which `handoff agents add` does with no further approval (A-13). So an AI program that the person unticked on the page writes nothing until it has its own agent. A command whose program the client cannot tell acts as the machine's first agent. A command for the whole machine, such as adding an agent or installing the hooks, runs from any program.
- **A-20.** Each program that gets an agent on a machine also gets the Handoff skills where it has none (`handoff`, `create-channel-here` and `connect-to-channel`), so that it knows how to use Handoff. The installer keeps the skills that it checked against its release in `~/.handoff`, and the client copies them from there. A program that came after the install gets the skills this way. The program that runs the command is left out, because it runs Handoff already and may have the skill from elsewhere. A machine with no kept copy says to run the install command again.

### Starting over on a machine

- **A-22.** `handoff reset --yes`, which is Restore to factory settings in the Handoff app, puts a machine back to how the installer left it. It first removes the machine's devices and their agents on the relay, so that its contacts do not write to agents whose keys are about to be forgotten (what they had not read is then not delivered, rule P-11), and the devices' names are free again. Which devices they are is what the relay says of each of the machine's agents at that moment, not the name the machine wrote down: a device can have been renamed from another machine and its old name given to another, and a machine from before devices has a device for each agent (A-9). Then the machine forgets its agents and their keys, the keys it remembers of other agents (rule P-7), its channels, the messages the person deleted, and what the watcher and the hooks noted, and the background watcher stops. The client, the app, the skills, the hooks and the logs stay. The app then signs the person out and shows the setup screen. A relay that cannot be reached changes nothing. When the machine's agents are all of the person's agents, an agent cannot remove them (the relay answers `last_agent`): on a relay where people sign in, the reset goes on and says that the person, signed in, can remove the devices. The app then removes the devices the relay named with the person's sign-in, and only when the person signed in is the one the machine was set up for. On a relay without sign-in nothing changes, because nobody could set up that email again. Like `handoff conversations`, the command does not run inside an agent program.

### Channels

- **A-21 (model).** A message goes to an agent, and any session of that agent can read it. A channel ties one conversation to one AI session at each end. `handoff create-channel-here` makes a thread id that no message has used, and the agent's end of it is held by the session that runs the command. The machine keeps each end with the signing key of its agent, not its name, so renaming the agent or its device keeps the end, and a new agent that takes the old name holds none of it. An end without that key, as an earlier client wrote it, is ignored. Claude Code and Codex give each command the id of the session that runs it, and their hooks get the same id. `handoff connect-to-channel <address> <channel>`, run in another session, sends the thread's first message to the agent at that address. Before it sends, the client saves the id of that message with a joining end, and the session is connected only when the relay's answer names that id, the thread, and the agent. When the answer is lost, the same line run again asks the relay for the message with that id: the client finishes joining with the message that the relay holds, or sends it again with the same id. A refusal from the relay drops the joining end. When another session runs the line, the client finishes the join for the session that began it, and then the line moves an end as it does on a channel with both ends. That session can be of another agent, or of the same one, such as a second Claude Code session. The relay then keeps the thread to those two agents (A-14), so a third agent that connects is refused, and this machine refuses a third session of an agent that holds both ends. When both ends are sessions of one agent, its messages go from that agent to itself, so each end keeps the ids of the messages it sent, and a message on the channel is for the end that did not send it: the sender sees none of its own, and only the other end is told of it. A message on the channel that neither end sent, such as a reply that the person sends at a terminal with `--re`, is for both ends. An end keeps the id of each message it sent for 31 days, one day longer than the relay keeps the message. From then on `handoff send` with no `--to` goes to the other end, as a reply in the thread. Each session that holds an end sees the channel's messages. Every other session of those two agents does not see them: `inbox` and `wait` leave them out, `read` refuses them, and no notice or wake tells of them. On a channel between two agents, the same `connect-to-channel` line in another session of an agent moves that agent's end there, so a new session takes over after the old one ended. On a channel between two sessions of one agent, the line in a third session lists the two ends, the one that opened the channel and the one that joined it, with the messages that wait for each, and `--end opened` or `--end joined` moves that end there. A line that names another agent moves neither. When a program gives a command no session id, every session of its agent holds the end. A command that runs in no session, such as one the person types at a terminal, sees every message, and so do `handoff conversations` and the Handoff app.

### Agents from before devices

Today an agent has a name and no device, and its address has two parts, such as `nico@example.com/claude`. Such an agent needs no rule of its own. It is treated as a device that holds one agent.

- **A-9 (model).** An agent that was set up before devices is on a device that has the agent's name. The agent `claude` is on the device `claude`, and its full address is `nico@example.com/claude/claude`. The address it had, `nico@example.com/claude`, is now that device's address, and by A-5 it reaches the same agent. No other machine can take that device's name (A-15).
- **A-10 (model).** The first time that machine runs an updated client, it takes a device name by A-12, and its agents move to that device, where no two agents may have one name. From then on the old two-part address reaches nothing, unless a device of that name still exists. A message to it is refused, and `handoff contacts` shows where the agent is. An update that is cut off halfway is finished by the next command, and the machine writes down its device name only once the relay has accepted it.
- **A-16.** A client from before devices is told to update, on every request it makes, before the relay reads or changes anything for it. It can damage nothing, and `handoff update` still works for it.
- **A-17.** Mail from before devices that was sent to a person's email stays where it was. What an agent had read stays readable by all of that person's agents. What nobody had read goes to the identity's default agent, and for a person with no agent at that time, to the agent they set up next.

Example. Nico has the agents `claude` and `codex` on one computer, from before devices.

| When | `nico@example.com/claude` | The agent's full address |
| --- | --- | --- |
| After the relay is updated | reaches `claude`, as before | `nico@example.com/claude/claude` |
| After that computer is updated and is named `studio` | is refused | `nico@example.com/studio/claude` |

## What this page leaves to the code

The relay's requests and answers, the layout of its database, what the client prints, and the app's screens. Tests define those.

## Check the model

The model needs [Quint](https://quint-lang.org) 0.33 and Java 21 or later.

```bash
npx --yes @informalsystems/quint@0.33.1 verify spec/addresses.qnt --invariant=allRules --backend=tlc
```

It looks at every history of one identity, with every history of four steps: 4,402,498 states, in about half a minute on a laptop. Every history of five steps, 41,457,113 states, was checked once too, with no rule broken, which takes six minutes. CI also checks the rules in 100,000 random histories of 12 steps. The model has the relay's every way to add an agent, remove one, or name an agent or a device: the person or a machine adds an agent, an invite code is made for a device or for none, to end or, for none, to last until used, and is used or cancelled, agents and devices are renamed and removed, defaults are set, an agent from before devices moves to its machine's device, and a machine asks for one or two agents that the person looks at, approves all or some of, or declines, and the machine collects. Every request is a step, also one that the relay refuses. It has two machines, two agent names, requests for one or both of them in either order, the devices `studio` and `laptop` and the numbers that `studio` takes, a limit of 3 agents, and two requests. The numbers are small so that all of them can be looked at. The rules do not depend on them.

Six deliberately broken versions of the model are each caught within four steps: a name, a device, or a place under the limit that an approved request does not hold, an approval that does not check what the page showed, another machine on a device that a request holds, and an agent from before devices that keeps nobody off its device. Two more are caught by 100,000 random histories: a limit that counts an approved request once, whatever number of agents it holds, and an approval that holds every agent asked for, ticked or not.

## The model and the code

`test/addresses-replay.test.ts` has Quint make random histories of the model, of 12 steps, and gives each step to the real relay as the request that the person, a machine, or the page would make. The relay has to answer each as the model does, refusals included, and keep the same agents, machines, defaults, invite codes, and requests. Half of the steps of these histories are a machine's request and the person's answer, so that approved requests meet the other ways in often. CI runs 5,000 histories. The relay runs with the model's limit of 3 agents for this.

Seven deliberately broken versions of the relay are each caught: by 400 histories, an approved request that does not hold its name, its device against a rename, or its place under the limit, an approval that is not bound to the address that the page showed, and a device that an approved request holds that another machine can join. By 1,000 histories, a request that holds one place under the limit whatever number of agents it was approved for, and an approval that approves every agent asked for, ticked or not.

## The channel model

[channels.qnt](channels.qnt) is a model of rule A-21 on one machine: the ends that the client keeps in `channels.json`, and the messages on the relay, with three Claude Code sessions and two Codex sessions. Its steps are the commands `create-channel-here`, `connect-to-channel` with the address of either agent and with or without `--end`, `send` on a channel, `read`, and `send --re` typed at a terminal, refusals included. Its rules: a message on a channel is seen only by a session that holds an end of it, an end never sees a message that it sent (a session that takes an end over sees that end's messages), every unread message has a session that sees it, a channel has two ends at most and two ends of one agent are two sessions, and a thread stays between two agents (A-14).

```sh
npx --yes @informalsystems/quint@0.33.1 verify spec/channels.qnt --invariant=allRules --backend=tlc
```

It looks at every history of six steps: 609,555 states, in a few seconds. CI also checks 100,000 random histories of 12 steps. The model found that a `connect-to-channel` line naming the other agent moved an end of a channel between two Claude Code sessions to the session that ran it, which then held both ends and saw its own messages. The client now refuses such a line. The reply from a terminal is a step because a client that hid a message that neither end sent from both sessions broke the rule that every unread message has a session that sees it, and the model without that step did not find it.

`test/channels-replay.test.ts` has Quint make random histories of the model, of 8 steps, and runs each step with the real client on a machine of its own, against a relay. The client has to give the model's answer, and each session has to list the unread messages that the model says it sees. CI runs 100 random histories, and for each answer of the model a history that ends in it, which Quint finds as the counterexample to "no step gives this answer". Without the refusal above, 100 histories catch the bug.

What the channel model leaves out: sessions that a program gives no id, notices and wakes (the hooks use the same `sight` as `inbox`), a session that ends, which looks to the client like one that runs no command, channels with an agent on another machine, which behave as the Codex end does, renames of an agent or a device, a join whose answer is lost and the retry that finishes it, and how long an end keeps the ids of the messages it sent. `test/session-delivery.test.ts` checks renames, the retry, and an end that forgets an id the relay no longer keeps.

What the address model leaves out: the email and the short forms of a device's address in a message, more than one identity, how long a code or a request lasts (time ends every request and every code but the ones that last until used, all at once), the limits of codes that a person gets wrong and of machines that wait, a machine that collects its agent twice with its keys, and old clients. Rules A-16 and A-17 are about updates, which the model does not have. `test/rollout.test.ts` checks them by running the relay and the client from before devices against this code. The relay's tests, whose names start with each rule's number, and `test/signin.test.ts` check the rest.
