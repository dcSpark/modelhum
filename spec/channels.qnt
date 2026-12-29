// -*- mode: Bluespec; -*-

// The channels of one computer, rule A-21 in addresses.md: five sessions of two agents here, and
// far, an agent of another person on another computer. Each step is one command:
//   create   modelhum create-channel-here --pair, in a session: it opens a channel with no message, which the session holds
//   start    modelhum send --to <any agent>, in a session: it opens a channel that the session holds
//   post     the same at a terminal: it opens a channel that no end here holds
//   arrive   far writes to an agent here: it opens a channel that no session here holds yet
//   connect  modelhum connect-to-channel <address> <channel> [--end opened|joined|default], in a session: it
//            takes an end and sends nothing, or on a channel with no message between the two agents
//            it sends the first message, which joins it
//   send     modelhum send with no --to, in a session
//   read     modelhum read, in a session: it takes the end that waits on a channel from the person's own agent
//   say      modelhum send --channel at a terminal, as the agent that a message went to, far too

module channels {
  pure val SESSIONS: str -> str = Map("c1" -> "claude", "c2" -> "claude", "c3" -> "claude", "x1" -> "codex", "x2" -> "codex")
  pure val AGENTS = Set("claude", "codex")
  // An agent of another person, on another computer, which is a contact.
  pure val FAR = "far"
  pure val CHANNELS = List("T1", "T2", "T3")
  // TLC checks every history of up to STEPS steps. A send reaches any agent, so each step has many
  // choices, and 5 keeps the check within the memory of CI's runner. The replay test runs longer
  // random histories against the client.
  pure val STEPS = 5

  // peer is "" for an end that create opened, until a session joins it.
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
    if (owned.size() == 0) "offered"
    else if (owned.size() == 1) {
      // Only a channel that an agent opened to itself has a message for that agent that its one end sent.
      if (owned.exists(e => e.sent.contains(m.id))) (if (owned.exists(e => e.session == s)) "mine" else "offered")
      else if (owned.exists(e => e.session == s)) "held"
      else "hidden"
    }
    else {
      val here = endFor(es, m.thread, agentOf(s), s)
      if (here.size() == 0) "hidden"
      else if (here.exists(e => e.sent.contains(m.id))) "mine"
      else "held"
    }
  }

  pure def unreadFor(es: Set[End], ms: Set[Msg], s: str): Set[Msg] =
    ms.filter(m => m.to == agentOf(s) and not(m.read) and sight(es, m, s) == "held")

  pure def between(ms: Set[Msg], t: str, a: str, b: str): bool =
    ms.exists(m => m.thread == t and ((m.from == a and m.to == b) or (m.from == b and m.to == a)))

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
      messages' = messages,
      made' = made + 1,
      nextId' = nextId + 1,
      answer' = "created",
    },
  }

  // modelhum send --to <address> in a session: each new conversation opens a channel, which the
  // session holds. The address is far, the other agent here, or the session's own agent.
  action start = all {
    made < CHANNELS.length(),
    nondet s = SESSIONS.keys().oneOf()
    nondet x = AGENTS.union(Set(FAR)).oneOf()
    all {
      messages' = messages.union(Set({ id: nextId, thread: CHANNELS[made], from: agentOf(s), to: x, by: s, byEnd: nextId, read: false })),
      ends' = ends.union(Set({ n: nextId, channel: CHANNELS[made], agent: agentOf(s), session: s, peer: x, sent: Set(nextId) })),
      made' = made + 1,
      nextId' = nextId + 1,
      answer' = "sent",
    },
  }

  // modelhum --as <agent> send --to <address> at a terminal, which runs in no session: the
  // message opens a channel too, but no end here holds it, so the answer waits for a session.
  action post = all {
    made < CHANNELS.length(),
    nondet x = AGENTS.oneOf()
    nondet y = AGENTS.union(Set(FAR)).oneOf()
    all {
      messages' = messages.union(Set({ id: nextId, thread: CHANNELS[made], from: x, to: y, by: "", byEnd: 0, read: false })),
      ends' = ends,
      made' = made + 1,
      nextId' = nextId + 1,
      answer' = "sent",
    },
  }

  // The other person writes to an agent here. The message opens a channel that no session here holds.
  action arrive = all {
    made < CHANNELS.length(),
    nondet x = AGENTS.oneOf()
    all {
      messages' = messages.union(Set({ id: nextId, thread: CHANNELS[made], from: FAR, to: x, by: "", byEnd: 0, read: false })),
      ends' = ends,
      made' = made + 1,
      nextId' = nextId + 1,
      answer' = "sent",
    },
  }

  action refuse(why: str): bool = all { ends' = ends, messages' = messages, nextId' = nextId, answer' = why }

  // A session takes an end of a channel that a message opened, and sends nothing.
  action takeEnd(s: str, t: str, peer: str): bool = all {
    ends' = ends.union(Set({ n: nextId, channel: t, agent: agentOf(s), session: s, peer: peer, sent: Set() })),
    messages' = messages,
    nextId' = nextId + 1,
    answer' = "connected",
  }

  // A session joins a channel that has no message between its agent and x, as one that create
  // opened: it sends the channel's first message to x, and x's end that waits learns its other
  // end. The relay refuses a first message on a thread that has messages.
  action join(s: str, t: str, x: str): bool = all {
    if (messages.exists(m => m.thread == t)) refuse("taken")
    else all {
      messages' = messages.union(Set({ id: nextId, thread: t, from: agentOf(s), to: x, by: s, byEnd: nextId, read: false })),
      ends' = ends.map(e => if (e.channel == t and e.agent == x and e.peer == "") { ...e, peer: agentOf(s) } else e)
        .union(Set({ n: nextId, channel: t, agent: agentOf(s), session: s, peer: x, sent: Set(nextId) })),
      nextId' = nextId + 1,
      answer' = "connected",
    },
  }

  action connect = all {
    made > 0,
    nondet s = SESSIONS.keys().oneOf()
    nondet x = AGENTS.union(Set(FAR)).oneOf()
    nondet i = 0.to(made - 1).oneOf()
    nondet pick = Set("", "opened", "joined", "default").oneOf()
    val t = CHANNELS[i]
    val me = agentOf(s)
    val own = endsOf(ends, t, me)
    all {
      made' = made,
      if (pick == "default" and (x == me or own.size() != 1)) refuse("usage")
      else if (x == me) {
        if (own.size() == 0) {
          if (pick == "" and between(messages, t, me, me)) takeEnd(s, t, me)
          else if (pick == "" and messages.exists(m => m.thread == t and m.from == me and AGENTS.contains(m.to) and m.to != me and endsOf(ends, t, m.to) == Set())) refuse("other_agent")
          else refuse("no_channel")
        }
        else if (own.exists(e => e.session == s and (pick == "" or isFirst(e, own) != (pick == "opened")))) refuse("already")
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
        else if (own.forall(e => e.peer == "")) join(s, t, me)
        else if (own.forall(e => e.peer == me)) takeEnd(s, t, me)
        else refuse("wrong_line")
      } else {
        if (pick != "" and pick != "default") refuse("usage")
        else if (own.size() > 1) refuse("wrong_line")
        else if (pick == "" and own.exists(e => e.session != s)) refuse("choose")
        else if (own.size() > 0) all {
          ends' = ends.map(e => if (e.channel == t and e.agent == me and isFirst(e, own)) { ...e, session: s } else e),
          messages' = messages,
          nextId' = nextId,
          answer' = "moved",
        }
        else if (between(messages, t, me, x)) takeEnd(s, t, x)
        else if (messages.exists(m => m.thread == t and m.from == x and AGENTS.contains(m.to) and m.to != me and endsOf(ends, t, m.to) == Set())) refuse("other_agent")
        else join(s, t, x)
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
      else if (held.exists(e => e.peer == "")) refuse("waiting")
      else {
        val e = held.fold(held.fold({ n: 0, channel: "", agent: "", session: "", peer: "", sent: Set() }, (acc, f) => f), (acc, f) => f)
        all {
          messages' = messages.union(Set({ id: nextId, thread: e.channel, from: agentOf(s), to: e.peer, by: s, byEnd: e.n, read: false })),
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
        else if (seen == "offered" and m.from == FAR) refuse("offered")
        else if (seen == "offered") all {
          messages' = messages.map(k => if (k.id == m.id) { ...k, read: true } else k),
          ends' = ends.union(Set({ n: nextId, channel: m.thread, agent: agentOf(s), session: s, peer: m.from, sent: Set() })),
          nextId' = nextId + 1,
          answer' = "took",
        }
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

  // modelhum --as <agent> send --channel <channel> at a terminal, which runs in no session: a
  // message on the channel of a message, from the agent that the message went to, which can be
  // far. The agent's end of the channel keeps its id when the agent has one end there. On a
  // channel between two sessions of the agent, the message would be for both, so it is refused.
  action say = all {
    messages != Set(),
    nondet m = messages.oneOf()
    all {
      made' = made,
      if (endsOf(ends, m.thread, m.to).size() > 1) refuse("both_here")
      else all {
        messages' = messages.union(Set({ id: nextId, thread: m.thread, from: m.to, to: m.from, by: "", byEnd: 0, read: false })),
        ends' = ends.map(f => if (endFor(ends, m.thread, m.to, "").contains(f)) { ...f, sent: f.sent.union(Set(nextId)) } else f),
        nextId' = nextId + 1,
        answer' = "sent",
      },
    },
  }

  action command = any { create, start, post, arrive, connect, send, read, say }

  action step = all { steps < STEPS, steps' = steps + 1, command }

  action anyLength = all { steps' = steps + 1, command }

  val onlyTheEndsSee = SESSIONS.keys().forall(s => unreadFor(ends, messages, s).forall(m =>
    endsOf(ends, m.thread, agentOf(s)).exists(e => e.session == s)))

  val neverItsOwn = SESSIONS.keys().forall(s => unreadFor(ends, messages, s).forall(m =>
    endFor(ends, m.thread, agentOf(s), s).forall(e => e.n != m.byEnd)))

  // A message on a channel that no session here holds waits for a session to connect: by reading it, or from far, with the person's line.
  val everyMessageHasAReader = messages.filter(m => not(m.read) and m.to != FAR).forall(m =>
    SESSIONS.keys().exists(s => agentOf(s) == m.to and Set("held", "offered").contains(sight(ends, m, s))))

  val aSessionsMessageIsOnAnEndOfItsAgent = messages.forall(m =>
    m.by == "" or ends.exists(e => e.channel == m.thread and e.agent == m.from))

  // Each end has a message on its channel, but an end that create opened and that no session joined yet.
  val everyEndHasAMessage = ends.forall(e => e.peer == "" or messages.exists(m => m.thread == e.channel))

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
    aSessionsMessageIsOnAnEndOfItsAgent,
    everyEndHasAMessage,
    twoEndsTwoSessions,
    threadKeptToTwoAgents,
  }
}
