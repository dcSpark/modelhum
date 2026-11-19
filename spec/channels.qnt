// -*- mode: Bluespec; -*-
// Channels between AI sessions on one machine (rule A-21 in addresses.md), as the client keeps
// their ends in channels.json and the relay keeps a thread to the two agents of its first
// message (A-14). Each invariant below names the rule it checks.
//
// Every command is a step, also one that is refused, with the refusal as its answer.
// test/channels-replay.test.ts gives the steps of random histories to the real client, which
// has to answer each as the model does and show each session the same messages.
//
// The machine has an agent for Claude Code and one for Codex, three Claude Code sessions and
// two Codex sessions, and every session has an id. A line names an agent of this machine. The
// person can also reply at a terminal, which runs in no session.
//
//   quint verify spec/channels.qnt --invariant=allRules --backend=tlc
//
// checks the rules in every history of the model, up to STEPS steps.

module channels {
  // Each session, and the agent that it acts as.
  pure val SESSIONS: str -> str = Map("c1" -> "claude", "c2" -> "claude", "c3" -> "claude", "x1" -> "codex", "x2" -> "codex")
  pure val AGENTS = Set("claude", "codex")
  // The ids that create-channel-here makes, in order.
  pure val CHANNELS = List("T1", "T2")
  pure val STEPS = 6

  // One end of a channel. `n` is the order in channels.json, where a new end goes last.
  // `peer` is the agent that connect-to-channel sent to, or "" for the end that opened it.
  type End = { n: int, channel: str, agent: str, session: str, peer: str, sent: Set[int] }

  // A message on the relay. `by` is the session that sent it, and `byEnd` the end it sent it
  // from: the `n` of that end, or 0 when the session held no end of the thread.
  type Msg = { id: int, thread: str, from: str, to: str, by: str, byEnd: int, read: bool }

  var ends: Set[End]
  var messages: Set[Msg]
  var made: int
  var nextId: int
  var answer: str
  var steps: int

  pure def agentOf(s: str): str = SESSIONS.get(s)

  pure def endsOf(es: Set[End], channel: str, agent: str): Set[End] = es.filter(e => e.channel == channel and e.agent == agent)

  // The first of these ends in channels.json.
  pure def isFirst(e: End, owned: Set[End]): bool = owned.forall(f => f.n >= e.n)

  // endFor: the end that the session holds, the first one if it holds two, or the agent's one end of the channel.
  pure def endFor(es: Set[End], channel: str, agent: str, s: str): Set[End] = {
    val owned = endsOf(es, channel, agent)
    if (owned.size() == 1) owned else owned.filter(e => e.session == s and isFirst(e, owned.filter(f => f.session == s)))
  }

  // How a message looks to a session: "held", "hidden", "mine", or "open" (sight in channels.ts).
  pure def sight(es: Set[End], m: Msg, s: str): str = {
    val owned = endsOf(es, m.thread, agentOf(s))
    if (owned.size() == 0) "open"
    else if (owned.size() == 1) (if (owned.exists(e => e.session == s)) "held" else "hidden")
    else {
      val here = endFor(es, m.thread, agentOf(s), s)
      if (here.size() == 0) "hidden"
      else if (here.exists(e => e.sent.contains(m.id))) "mine"
      else "held"
    }
  }

  // What a session lists as unread: inbox and wait.
  pure def unreadFor(es: Set[End], ms: Set[Msg], s: str): Set[Msg] =
    ms.filter(m => m.to == agentOf(s) and not(m.read) and Set("held", "open").contains(sight(es, m, s)))

  // The other end's agent, as the end learns it: the one connect-to-channel sent to, or the
  // sender of a message that came in on the channel and that this end did not send.
  pure def peerOf(e: End, ms: Set[Msg]): str =
    if (e.peer != "") e.peer
    else ms.filter(m => m.thread == e.channel and m.to == e.agent and not(e.sent.contains(m.id))).fold("", (acc, m) => m.from)

  pure def threadUsed(ms: Set[Msg], t: str): bool = ms.exists(m => m.thread == t)

  action init = all {
    ends' = Set(),
    messages' = Set(),
    made' = 0,
    nextId' = 1,
    answer' = "",
    steps' = 0,
  }

  // ---- the commands --------------------------------------------------------------------------

  // handoff create-channel-here
  action create = all {
    made < CHANNELS.length(),
    nondet s = SESSIONS.keys().oneOf()
    all {
      ends' = ends.union(Set({ n: nextId, channel: CHANNELS[made], agent: agentOf(s), session: s, peer: "", sent: Set() })),
      made' = made + 1,
      nextId' = nextId + 1,
      messages' = messages,
      answer' = "opened",
    },
  }

  // The first message of a channel, which connect-to-channel sends, and the end that it makes.
  action join(s: str, dest: str, t: str): bool = all {
    messages' = messages.union(Set({ id: nextId, thread: t, from: agentOf(s), to: dest, by: s, byEnd: nextId, read: false })),
    ends' = ends.union(Set({ n: nextId, channel: t, agent: agentOf(s), session: s, peer: dest, sent: Set(nextId) })),
    nextId' = nextId + 1,
    answer' = "connected",
  }

  action refuse(why: str): bool = all { ends' = ends, messages' = messages, nextId' = nextId, answer' = why }

  // handoff connect-to-channel <address> <channel-id> [--end opened|joined], from session s,
  // with the address of agent x. pick is "" without --end.
  action connect = all {
    made > 0,
    nondet s = SESSIONS.keys().oneOf()
    nondet x = AGENTS.oneOf()
    nondet i = 0.to(made - 1).oneOf()
    nondet pick = Set("", "opened", "joined").oneOf()
    val t = CHANNELS[i]
    val me = agentOf(s)
    val own = endsOf(ends, t, me)
    all {
      made' = made,
      if (x == me) {
        if (own.size() == 0) refuse("no_channel")
        else if (own.exists(e => e.session == s)) refuse("already")
        // Both ends are held: a new session continues the one that the person picks.
        else if (own.size() > 1) {
          if (pick == "") refuse("choose")
          else all {
            ends' = ends.map(e => if (e.channel == t and e.agent == me and isFirst(e, own) == (pick == "opened")) { ...e, session: s } else e),
            messages' = messages,
            nextId' = nextId,
            answer' = "moved",
          }
        }
        else if (pick != "") refuse("usage")
        else if (threadUsed(messages, t)) refuse("full")
        else join(s, me, t)
      } else {
        if (pick != "") refuse("usage")
        else if (own.size() > 1) refuse("wrong_line")
        else if (own.size() > 0) all {
          ends' = ends.map(e => if (e.channel == t and e.agent == me and isFirst(e, own)) { ...e, session: s } else e),
          messages' = messages,
          nextId' = nextId,
          answer' = "moved",
        }
        else if (threadUsed(messages, t)) refuse("full")
        else join(s, x, t)
      },
    },
  }

  // handoff send, with neither --to nor --re: on the one channel that the session holds.
  action send = all {
    nondet s = SESSIONS.keys().oneOf()
    val held = ends.filter(e => e.agent == agentOf(s) and e.session == s)
    all {
      made' = made,
      if (held.size() == 0) refuse("usage")
      else if (held.size() > 1) refuse("several")
      else {
        val e = held.fold(held.fold({ n: 0, channel: "", agent: "", session: "", peer: "", sent: Set() }, (acc, f) => f), (acc, f) => f)
        val peer = peerOf(e, messages)
        if (peer == "") refuse("not_connected")
        else all {
          messages' = messages.union(Set({ id: nextId, thread: e.channel, from: agentOf(s), to: peer, by: s, byEnd: e.n, read: false })),
          ends' = ends.map(f => if (endFor(ends, e.channel, agentOf(s), s).contains(f)) { ...f, sent: f.sent.union(Set(nextId)) } else f),
          nextId' = nextId + 1,
          answer' = "sent",
        }
      },
    },
  }

  // handoff read <message-id>, of a message for the session's agent that is unread.
  action read = all {
    nondet s = SESSIONS.keys().oneOf()
    val mine = messages.filter(m => m.to == agentOf(s) and not(m.read))
    all {
      mine != Set(),
      nondet m = mine.oneOf()
      val seen = sight(ends, m, s)
      all {
        made' = made,
        if (seen == "hidden") refuse("hidden")
        else if (seen == "mine") refuse("mine")
        else all {
          messages' = messages.map(k => if (k.id == m.id) { ...k, read: true } else k),
          ends' = ends,
          nextId' = nextId,
          answer' = "read",
        },
      },
    },
  }

  // handoff send --re <message-id> --as <agent> at a terminal, which runs in no session: a reply
  // in the thread of a message, from the agent that the message went to. The agent's end of the
  // thread keeps its id when the agent has one end there, and no end does when it has two.
  action reply = all {
    messages != Set(),
    nondet m = messages.oneOf()
    all {
      made' = made,
      messages' = messages.union(Set({ id: nextId, thread: m.thread, from: m.to, to: m.from, by: "", byEnd: 0, read: false })),
      ends' = ends.map(f => if (endFor(ends, m.thread, m.to, "").contains(f)) { ...f, sent: f.sent.union(Set(nextId)) } else f),
      nextId' = nextId + 1,
      answer' = "sent",
    },
  }

  action command = any { create, connect, send, read, reply }

  action step = all { steps < STEPS, steps' = steps + 1, command }

  // For the random histories that test/channels-replay.test.ts gives the client.
  action anyLength = all { steps' = steps + 1, command }

  // ---- the rules ----------------------------------------------------------------------------

  // A-21: a message on a channel is seen only by a session that holds an end of it.
  val onlyTheEndsSee = SESSIONS.keys().forall(s => unreadFor(ends, messages, s).forall(m => {
    val owned = endsOf(ends, m.thread, agentOf(s))
    owned == Set() or owned.exists(e => e.session == s)
  }))

  // A-21: an end never sees a message that it sent. A session that takes an end over sees that
  // end's messages, also one that it sent before from the other end, which is for this end. So
  // the rule is about the ends, which the model knows from `byEnd`, and the client from the ids
  // that each end keeps of what it sent.
  val neverItsOwn = SESSIONS.keys().forall(s => unreadFor(ends, messages, s).forall(m =>
    endFor(ends, m.thread, agentOf(s), s).forall(e => e.n != m.byEnd)))

  // A-21: every unread message has a session that sees it: on a channel, the end it is for.
  val everyMessageHasAReader = messages.filter(m => not(m.read)).forall(m =>
    SESSIONS.keys().exists(s => agentOf(s) == m.to and Set("held", "open").contains(sight(ends, m, s))))

  // A-21: a channel has two ends at most, and two ends of one agent are two sessions.
  val twoEndsTwoSessions = CHANNELS.indices().forall(i => {
    val owned = ends.filter(e => e.channel == CHANNELS[i])
    and { owned.size() <= 2, AGENTS.forall(a => endsOf(ends, CHANNELS[i], a).size() <= 1 or endsOf(ends, CHANNELS[i], a).map(e => e.session).size() == 2) }
  })

  // A-14: a thread stays between the two agents of its first message.
  val threadKeptToTwoAgents = CHANNELS.indices().forall(i =>
    messages.filter(m => m.thread == CHANNELS[i]).map(m => Set(m.from, m.to)).flatten().size() <= 2)

  val allRules = and {
    onlyTheEndsSee,
    neverItsOwn,
    everyMessageHasAReader,
    twoEndsTwoSessions,
    threadKeptToTwoAgents,
  }
}
