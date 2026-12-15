// One same-account room on a fresh thread. The first guest has a Codex marker.
// A Gemini marker can accompany it. Only the opener holds a seat at creation.
module handoff {
  type State = {
    phase: str, retried: bool, intact: bool, gemini: bool, registered: bool, program: str,
    request: str, task: str, first: str, second: str,
    members: Set[str], localEnd: str, connected: bool, recipients: Set[str], wake: Set[str]
  }
  var s: State
  var answer: str

  action init = all {
    s' = { phase: "start", retried: false, intact: false, gemini: false, registered: false, program: "",
      request: "", task: "", first: "", second: "", members: Set(), localEnd: "",
      connected: false, recipients: Set(), wake: Set() },
    answer' = "start",
  }

  action open = all {
    s.phase == "start",
    s' = { ...s, phase: "open", members: Set("host") },
    answer' = "open",
  }

  action copy = all {
    s.phase == "open",
    nondet guest = Set("codex", "gemini", "missing").oneOf()
    nondet complete = Set(true, false).oneOf()
    all {
      complete or guest == "codex",
      s' = { ...s, phase: "paste", intact: complete,
        gemini: guest != "codex", registered: guest != "missing" },
      answer' = "copied",
    },
  }

  // A bare line to another agent, with no previous message on this thread,
  // goes through joinChannel even though the opener holds a room.
  action connect = all {
    s.phase == "paste",
    nondet name = Set("", "review").oneOf()
    nondet title = Set("", "billing").oneOf()
    val program = if (s.gemini) "gemini" else "codex"
    val refused = program == "gemini" and not(s.registered)
    all {
      ((s.intact and not(s.retried)) or (name == "" and title == "")),
      (not(s.gemini) or title == ""),
      s' = { ...s, program: program, request: name, task: title,
        phase: if (refused) "done" else if (s.intact) "commit" else "rejected",
        members: if (s.intact and not(refused)) s.members.union(Set("guest")) else s.members },
      answer' = if (refused) "noAgent" else if (s.intact) "pending" else "needInvitation",
    },
  }

  action saveEnd = all {
    s.phase == "commit",
    s' = { ...s, phase: "ready", connected: true,
      localEnd: if (s.intact) "room" else "pair",
      first: if (s.request != "") s.request else s.task },
    answer' = if (not(s.intact)) "falseSuccess" else if (s.gemini) "geminiJoined"
      else if (s.request != "" and s.task != "") "override" else "joined",
  }

  action send = all {
    s.phase == "ready",
    s' = { ...s, phase: "sent", recipients: s.members },
    answer' = "sent",
  }

  action read = all {
    s.phase == "sent",
    s' = { ...s, phase: if (s.recipients.contains("guest")) "done" else "missing" },
    answer' = if (not(s.recipients.contains("guest"))) "missing" else if (s.retried) "retryRead" else "read",
  }

  action retry = all {
    s.phase == "rejected",
    s' = { ...s, phase: "paste", retried: true, intact: true },
    answer' = "retry",
  }

  // A second Codex guest has the same title. A conflicting explicit choice is refused.
  action reuse = all {
    s.phase == "ready", s.intact, s.first == "billing",
    nondet explicit = Set(true, false).oneOf()
    all {
      s' = if (explicit) { ...s, phase: "done" } else
        { ...s, phase: "three", members: s.members.union(Set("second")), second: "billing-2" },
      answer' = if (explicit) "duplicate" else "three",
    },
  }

  action mention = all {
    s.phase == "three",
    val seats = Map("guest" -> s.first, "second" -> s.second)
    s' = { ...s, phase: "done", wake: seats.keys().filter(k => seats.get(k) == "billing-2") },
    answer' = "mentioned",
  }

  action done = all { s.phase == "done", s' = s, answer' = answer }
  action step = any { open, copy, connect, saveEnd, send, read, retry, reuse, mention, done }

  val reportedConnectionHasMembership = not(s.connected) or s.members.contains("guest")
  val routingAndNames = and {
    s.phase != "open" or (s.members == Set("host") and s.first == "" and s.second == ""),
    s.phase != "rejected" or (s.localEnd == "" and not(s.connected) and s.members == Set("host")),
    answer != "retry" or (s.phase == "paste" and s.intact and s.localEnd == ""),
    s.program == "" or s.program == (if (s.gemini) "gemini" else "codex"),
    s.registered or (not(s.connected) and not(s.members.contains("guest"))),
    not(s.connected) or not(s.intact) or (s.localEnd == "room" and s.members.contains("guest")),
    not(s.connected) or s.first == (if (s.request == "") s.task else s.request),
    s.second == "" or (s.second != s.first and s.members == Set("host", "guest", "second")),
    answer != "duplicate" or (s.second == "" and s.members == Set("host", "guest")),
    answer != "mentioned" or s.wake == Set("second"),
    s.members.union(s.recipients) == s.members,
    not(s.intact) or s.phase != "sent" or s.recipients.contains("guest"),
  }
  val allRules = reportedConnectionHasMembership and routingAndNames
}
