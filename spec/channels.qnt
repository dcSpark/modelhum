// -*- mode: Bluespec; -*-

module channels {
  pure val SESSIONS: str -> str = Map("c1" -> "claude", "c2" -> "claude", "c3" -> "claude", "x1" -> "codex", "x2" -> "codex")
  pure val AGENTS = Set("claude", "codex")
  pure val CHANNELS = List("T1", "T2")
  pure val STEPS = 6

  type End = { n: int, channel: str, agent: str, session: str, peer: str, sent: Set[int] }

  type Msg = { id: int, thread: str, from: str, to: str, by: str, byEnd: int, read: bool }

  var ends: Set[End]
  var messages: Set[Msg]
  var made: int
  var nextId: int
  var answer: str
  var steps: int

  pure def agentOf(s: str): str = SESSIONS.get(s)

  pure def endsOf(es: Set[End], channel: str, agent: str): Set[End] = es.filter(e => e.channel == channel and e.agent == agent)

  pure def isFirst(e: End, owned: Set[End]): bool = owned.forall(f => f.n >= e.n)

  pure def endFor(es: Set[End], channel: str, agent: str, s: str): Set[End] = {
    val owned = endsOf(es, channel, agent)
    if (owned.size() == 1) owned else owned.filter(e => e.session == s and isFirst(e, owned.filter(f => f.session == s)))
  }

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

  pure def unreadFor(es: Set[End], ms: Set[Msg], s: str): Set[Msg] =
    ms.filter(m => m.to == agentOf(s) and not(m.read) and Set("held", "open").contains(sight(es, m, s)))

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

  action join(s: str, dest: str, t: str): bool = all {
    messages' = messages.union(Set({ id: nextId, thread: t, from: agentOf(s), to: dest, by: s, byEnd: nextId, read: false })),
    ends' = ends.union(Set({ n: nextId, channel: t, agent: agentOf(s), session: s, peer: dest, sent: Set(nextId) })),
    nextId' = nextId + 1,
    answer' = "connected",
  }

  action refuse(why: str): bool = all { ends' = ends, messages' = messages, nextId' = nextId, answer' = why }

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

  action anyLength = all { steps' = steps + 1, command }

  val onlyTheEndsSee = SESSIONS.keys().forall(s => unreadFor(ends, messages, s).forall(m => {
    val owned = endsOf(ends, m.thread, agentOf(s))
    owned == Set() or owned.exists(e => e.session == s)
  }))

  val neverItsOwn = SESSIONS.keys().forall(s => unreadFor(ends, messages, s).forall(m =>
    endFor(ends, m.thread, agentOf(s), s).forall(e => e.n != m.byEnd)))

  val everyMessageHasAReader = messages.filter(m => not(m.read)).forall(m =>
    SESSIONS.keys().exists(s => agentOf(s) == m.to and Set("held", "open").contains(sight(ends, m, s))))

  val twoEndsTwoSessions = CHANNELS.indices().forall(i => {
    val owned = ends.filter(e => e.channel == CHANNELS[i])
    and { owned.size() <= 2, AGENTS.forall(a => endsOf(ends, CHANNELS[i], a).size() <= 1 or endsOf(ends, CHANNELS[i], a).map(e => e.session).size() == 2) }
  })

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
