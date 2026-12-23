// -*- mode: Bluespec; -*-

module addresses {
  type Agent = { id: int, device: str, name: str, old: bool, machine: str }

  type Request = { machine: str, device: str, chosen: bool, names: List[str], state: str, placed: str, shown: str, made: Set[int] }

  // maker is the agent that made it, whose keys sign the approval of the machine that joins.
  type Invite = { n: int, device: str, lasting: bool, maker: int }

  // A machine's request to join with a code that it holds (A-13), which the code's maker approves
  // or declines. It asks for one agent, name, on device. state is waiting or declined. An
  // approved one is the agent that it made.
  type Join = { machine: str, device: str, name: str, state: str }

  type Address = Bare | Short(str) | Full({ device: str, name: str })

  type Identity = {
    agents: Set[Agent],
    nextId: int,
    accountDefault: int,
    deviceDefault: str -> int,
  }

  pure val NAMES = Set("claude", "codex")
  pure val MACHINES = Set("m1", "m2")
  pure val LIMIT = 3
  pure val COMPUTER = "studio"
  pure val NUMBERED = ["studio", "studio-2", "studio-3", "studio-4"]
  pure val NAMED = Set("studio", "studio-2", "laptop")
  pure val DEVICES = Set("studio-3", "studio-4").union(NAMED).union(NAMES)
  pure val REQUESTS = 2
  pure val STEPS = 4
  pure val ASKS = Set(["claude"], ["codex"], ["claude", "codex"], ["codex", "claude"])

  pure val ADDRESSES: Set[Address] =
    Set(Bare)
      .union(DEVICES.map(d => Short(d)))
      .union(tuples(DEVICES, NAMES).map(p => Full({ device: p._1, name: p._2 })))

  pure def ids(agents: Set[Agent]): Set[int] = agents.map(a => a.id)

  pure def oldest(agents: Set[Agent]): int =
    agents.fold(0, (least, a) => if (least == 0 or a.id < least) a.id else least)

  pure def onDevice(agents: Set[Agent], device: str): Set[Agent] = agents.filter(a => a.device == device)

  pure def devices(agents: Set[Agent]): Set[str] = agents.map(a => a.device)

  pure def found(table: str -> int, key: str): Set[int] =
    if (table.keys().contains(key)) Set(table.get(key)) else Set()

  pure def without(m: int -> Request, key: int): int -> Request = m.keys().exclude(Set(key)).mapBy(k => m.get(k))

  pure def asSet(l: List[str]): Set[str] = l.foldl(Set(), (s, x) => s.union(Set(x)))

  pure def picks(l: List[str]): Set[List[str]] = asSet(l).powerset().exclude(Set(Set())).map(s => l.select(x => s.contains(x)))

  pure def resolve(i: Identity, address: Address): Set[int] =
    match address {
      | Bare => if (i.accountDefault == 0) Set() else Set(i.accountDefault)
      | Short(device) => found(i.deviceDefault, device)
      | Full(f) => ids(i.agents.filter(a => a.device == f.device and a.name == f.name))
    }

  pure def defaultsFor(agents: Set[Agent], was: str -> int): str -> int =
    devices(agents).mapBy(device => {
      val there = onDevice(agents, device)
      if (found(was, device).subseteq(ids(there)) and found(was, device) != Set()) was.get(device) else oldest(there)
    })

  pure def withAgents(i: Identity, agents: Set[Agent]): Identity = {
    ...i,
    agents: agents,
    accountDefault: if (ids(agents).contains(i.accountDefault)) i.accountDefault else oldest(agents),
    deviceDefault: defaultsFor(agents, i.deviceDefault),
  }

  pure val nobody: Identity = { agents: Set(), nextId: 1, accountDefault: 0, deviceDefault: Map() }

  pure def held(rs: int -> Request, self: int): Set[int] = rs.keys().filter(k => k != self and rs.get(k).state == "approved")

  pure def heldCount(rs: int -> Request, self: int): int = held(rs, self).fold(0, (n, k) => n + rs.get(k).names.length())

  pure def keepsOff(a: Agent, machine: str): bool = a.old or (machine != "" and a.machine != "" and a.machine != machine)

  pure def deviceTaken(i: Identity, rs: int -> Request, device: str, machine: str, selfAgent: int, selfRequest: int): bool = or {
    i.agents.exists(a => a.id != selfAgent and a.device == device and keepsOff(a, machine)),
    machine != "" and held(rs, selfRequest).exists(k => rs.get(k).placed == device and rs.get(k).machine != machine),
  }

  pure def nameTaken(i: Identity, rs: int -> Request, device: str, name: str, selfAgent: int, selfRequest: int): bool = or {
    i.agents.exists(a => a.id != selfAgent and a.device == device and a.name == name),
    held(rs, selfRequest).exists(k => rs.get(k).placed == device and asSet(rs.get(k).names).contains(name)),
  }

  pure def full(i: Identity, rs: int -> Request, selfRequest: int, adding: int): bool = i.agents.size() + heldCount(rs, selfRequest) + adding > LIMIT

  pure def admit(i: Identity, rs: int -> Request, device: str, names: List[str], machine: str, selfRequest: int): str =
    if (deviceTaken(i, rs, device, machine, 0, selfRequest)) "device_taken"
    else if (asSet(names).exists(name => nameTaken(i, rs, device, name, 0, selfRequest))) "agent_taken"
    else if (full(i, rs, selfRequest, names.length())) "too_many_agents"
    else "ok"

  pure def joinsAs(i: Identity, device: str, machine: str): str =
    if (machine != "") machine
    else onDevice(i.agents, device).fold("", (m, a) => if (m == "") a.machine else m)

  pure def deviceExists(i: Identity, rs: int -> Request, device: str): bool =
    devices(i.agents).contains(device) or held(rs, 0).exists(k => rs.get(k).placed == device)

  pure def freeFor(i: Identity, rs: int -> Request, k: int, device: str): bool = and {
    not(i.agents.exists(a => a.device == device and keepsOff(a, rs.get(k).machine))),
    not(held(rs, k).exists(o => rs.get(o).placed == device and rs.get(o).machine != rs.get(k).machine)),
  }

  pure def place(i: Identity, rs: int -> Request, k: int): str = {
    val r = rs.get(k)
    val names = if (r.chosen) [r.device] else NUMBERED
    val first = names.foldl("", (got, d) => if (got == "" and freeFor(i, rs, k, d)) d else got)
    if (first == "") r.device else first
  }

  pure def withAgent(i: Identity, device: str, name: str, machine: str): Identity = {
    ...withAgents(i, i.agents.union(Set({ id: i.nextId, device: device, name: name, old: false, machine: machine }))),
    nextId: i.nextId + 1,
  }

  pure def withNewAgents(i: Identity, device: str, names: List[str], machine: str): Identity =
    names.foldl(i, (j, name) => withAgent(j, device, name, machine))

  pure def deviceRenamed(i: Identity, from: str, target: str): Identity = {
    val agents = i.agents.map(a => if (a.device == from) { ...a, device: target } else a)
    val was = i.deviceDefault.keys().map(d => if (d == from) target else d)
      .mapBy(d => i.deviceDefault.get(if (d == target) from else d))
    { ...i, agents: agents, deviceDefault: defaultsFor(agents, was) }
  }

  var identity: Identity
  var requests: int -> Request
  var nextRequest: int
  var invites: Set[Invite]
  // For each code that waits, the request to join with it, if a machine made one (A-13).
  var joins: int -> Join
  var seen: int -> str
  var answer: str
  var before: Identity
  var steps: int

  action init = {
    nondet names = NAMES.powerset().oneOf()
    all {
      identity' = names.fold(nobody, (i, name) => {
        ...withAgents(i, i.agents.union(Set({ id: i.nextId, device: name, name: name, old: true, machine: "" }))),
        nextId: i.nextId + 1,
      }),
      requests' = Map(),
      nextRequest' = 1,
      invites' = Set(),
      joins' = Map(),
      seen' = Map(),
      answer' = "start",
      before' = nobody,
      steps' = 0,
    }
  }

  // The requests to join with the codes that still wait. A request goes with its code.
  pure def kept(js: int -> Join, inv: Set[Invite]): int -> Join = js.keys().filter(n => inv.exists(x => x.n == n)).mapBy(n => js.get(n))

  // An invite goes with its maker, since only that agent's keys sign its approval.
  pure def madeBy(inv: Set[Invite], agents: Set[Agent]): Set[Invite] = inv.filter(x => ids(agents).contains(x.maker))

  action becomeWith(i: Identity, rs: int -> Request, inv: Set[Invite], js: int -> Join, said: str): bool = all {
    identity' = i,
    requests' = rs,
    invites' = inv,
    joins' = js,
    answer' = said,
    before' = if (i.nextId > identity.nextId) identity else nobody,
  }

  action become(i: Identity, rs: int -> Request, inv: Set[Invite], said: str): bool = becomeWith(i, rs, inv, kept(joins, inv), said)

  action refuse(said: str): bool = become(identity, requests, invites, said)

  action addAgent = {
    nondet by = MACHINES.union(Set("")).oneOf()
    nondet device = NAMED.oneOf()
    nondet name = NAMES.oneOf()
    val said = admit(identity, requests, device, [name], by, 0)
    all {
      by != "" implies identity.agents != Set(),
      if (said == "ok") become(withAgent(identity, device, name, joinsAs(identity, device, by)), requests, invites, said) else refuse(said),
      seen' = seen,
      nextRequest' = nextRequest,
    }
  }

  action removeAgent = all {
    identity.agents != Set(),
    nondet byAgent = Set(true, false).oneOf()
    nondet agent = identity.agents.oneOf()
    all {
      if (byAgent and identity.agents.size() == 1) refuse("last_agent")
      else {
        val left = identity.agents.exclude(Set(agent))
        become(withAgents(identity, left), requests, madeBy(invites, left), "ok")
      },
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  action removeDevice = all {
    identity.agents != Set(),
    nondet byAgent = Set(true, false).oneOf()
    nondet device = DEVICES.oneOf()
    val there = onDevice(identity.agents, device)
    all {
      if (there == Set()) refuse("no_such_device")
      else if (byAgent and there == identity.agents) refuse("last_agent")
      else {
        val left = identity.agents.exclude(there)
        become(withAgents(identity, left), requests, madeBy(invites, left).filter(x => x.device != device), "ok")
      },
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  action setDefault = all {
    identity.agents != Set(),
    nondet id = ids(identity.agents).oneOf()
    all { become({ ...identity, accountDefault: id }, requests, invites, "ok"), seen' = seen, nextRequest' = nextRequest },
  }

  action setDeviceDefault = all {
    identity.agents != Set(),
    nondet agent = identity.agents.oneOf()
    all {
      become({ ...identity, deviceDefault: identity.deviceDefault.put(agent.device, agent.id) }, requests, invites, "ok"),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  action renameAgent = all {
    identity.agents != Set(),
    nondet agent = identity.agents.oneOf()
    nondet newName = NAMES.oneOf()
    all {
      if (nameTaken(identity, requests, agent.device, newName, 0, 0)) refuse("agent_taken")
      else become({ ...identity, agents: identity.agents.map(a => if (a.id == agent.id) { ...a, name: newName } else a) }, requests, invites, "ok"),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  action renameDevice = all {
    identity.agents != Set(),
    nondet from = DEVICES.oneOf()
    nondet target = NAMED.oneOf()
    val moved = requests.keys().mapBy(k => {
      val r = requests.get(k)
      if (r.state == "approved" and r.placed == from) { ...r, placed: target, shown: target } else r
    })
    all {
      if (onDevice(identity.agents, from) == Set()) refuse("no_such_device")
      else if (deviceExists(identity, requests, target)) refuse("device_taken")
      else become(deviceRenamed(identity, from, target), moved, invites, "ok"),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  action move = all {
    identity.agents != Set(),
    nondet agent = identity.agents.oneOf()
    nondet device = Set("studio", "laptop", agent.device).oneOf()
    nondet machine = MACHINES.oneOf()
    val agents = identity.agents.map(a => if (a.id == agent.id) { ...a, device: device, old: false, machine: machine } else a)
    all {
      if (not(agent.old) and agent.device != device) refuse("has_device")
      else if (deviceTaken(identity, requests, device, machine, agent.id, 0)) refuse("device_taken")
      else if (nameTaken(identity, requests, device, agent.name, agent.id, 0)) refuse("agent_taken")
      else become(withAgents(identity, agents), requests, invites, "ok"),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  action invite = all {
    identity.agents != Set(),
    nondet maker = ids(identity.agents).oneOf()
    nondet device = Set("studio", "laptop", "").oneOf()
    nondet picked = Set(true, false).oneOf()
    val lasting = picked and device == ""
    val others = invites.filter(x => device == "" or x.device != device)
    val n = 1.to(LIMIT).filter(k => not(others.exists(x => x.n == k))).fold(LIMIT + 1, (m, k) => if (k < m) k else m)
    all {
      if (device != "" and deviceExists(identity, requests, device)) refuse("device_taken")
      else if (full(identity, requests, 0, 1)) refuse("too_many_agents")
      else if (others.size() >= LIMIT) refuse("too_many_invites")
      else becomeWith(identity, requests, others.union(Set({ n: n, device: device, lasting: lasting, maker: maker })), kept(joins, others), "ok"),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  // A machine that holds a code's line asks to join with it, for one agent on the device that
  // the code names, or else on the one it names itself. Nothing is made yet: the request waits
  // for the code's maker. A device that is another machine's, a name that is taken there, and a
  // full identity are refused now and again at the approval. One request waits for each code:
  // the machine that made it may ask again, and its new request takes the place of the one
  // before, while another machine is refused until that one is answered. A device that another
  // machine waits to become is taken too, since only one of the two could be approved (A-15).
  action askToJoin = all {
    invites != Set(),
    nondet code = invites.oneOf()
    nondet machine = MACHINES.oneOf()
    nondet name = NAMES.oneOf()
    nondet named = Set("studio", "laptop").oneOf()
    val device = if (code.device != "") code.device else named
    val said = admit(identity, requests, device, [name], machine, 0)
    val waits = joins.keys().contains(code.n) and joins.get(code.n).state == "waiting" and joins.get(code.n).machine != machine
    val asked = joins.keys().exists(n => joins.get(n).state == "waiting" and joins.get(n).device == device and joins.get(n).machine != machine)
    all {
      if (said != "ok") refuse(said)
      else if (waits) refuse("join_waiting")
      else if (asked) refuse("device_taken")
      else becomeWith(identity, requests, invites, joins.put(code.n, { machine: machine, device: device, name: name, state: "waiting" }), "ok"),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  // The code's maker approves the request that waits for it, on its machine, which checked the
  // request against the code's secret. The agent is made then, and the code is used. A request
  // that is refused here, for a taken name or a full identity, still waits.
  action approveJoin = all {
    joins != Map(),
    nondet which = joins.keys().oneOf()
    val j = joins.get(which)
    val said = if (j.state != "waiting") "answered" else admit(identity, requests, j.device, [j.name], j.machine, 0)
    all {
      if (said == "ok") become(withAgent(identity, j.device, j.name, j.machine), requests, invites.filter(x => x.n != which), said) else refuse(said),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  // An agent of the identity declines a request. The code still waits, for another machine.
  action declineJoin = all {
    joins != Map(),
    nondet which = joins.keys().oneOf()
    val j = joins.get(which)
    all {
      if (j.state != "waiting") refuse("answered") else becomeWith(identity, requests, invites, joins.set(which, { ...j, state: "declined" }), "ok"),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  action cancel = all {
    invites != Set(),
    nondet code = invites.oneOf()
    all {
      become(identity, requests, invites.exclude(Set(code)), "ok"),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  action ask = all {
    nextRequest <= REQUESTS,
    nondet machine = MACHINES.oneOf()
    nondet chosen = Set(true, false).oneOf()
    nondet device = (if (chosen) Set("studio", "laptop") else Set(COMPUTER)).oneOf()
    nondet names = ASKS.oneOf()
    val r = { machine: machine, device: device, chosen: chosen, names: names, state: "waiting", placed: "", shown: "", made: Set() }
    all {
      become(identity, requests.put(nextRequest, r), invites, "ok"),
      seen' = seen,
      nextRequest' = nextRequest + 1,
    },
  }

  action look = all {
    requests != Map(),
    nondet k = requests.keys().oneOf()
    val r = requests.get(k)
    val device = place(identity, requests, k)
    val said =
      if (r.state != "waiting") "answered"
      else if (deviceTaken(identity, requests, device, r.machine, 0, k)) "device_taken"
      else if (asSet(r.names).forall(name => nameTaken(identity, requests, device, name, 0, k))) "agent_taken"
      else if (full(identity, requests, k, 1)) "too_many_agents"
      else "ok"
    all {
      refuse(said),
      seen' = if (said == "ok") seen.put(k, device) else seen,
      nextRequest' = nextRequest,
    },
  }

  action approve = all {
    seen.keys().exists(k => requests.keys().contains(k)),
    nondet k = seen.keys().filter(k => requests.keys().contains(k)).oneOf()
    val r = requests.get(k)
    nondet pick = picks(r.names).oneOf()
    val device = place(identity, requests, k)
    val placed = if (r.state != "waiting") "answered" else admit(identity, requests, device, pick, r.machine, k)
    val said = if (placed == "ok" and device != seen.get(k)) "address_changed" else placed
    all {
      if (said == "ok") become(identity, requests.set(k, { ...r, names: pick, state: "approved", placed: device, shown: seen.get(k) }), invites, said) else refuse(said),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  action decline = all {
    requests != Map(),
    nondet k = requests.keys().oneOf()
    val r = requests.get(k)
    all {
      if (r.state != "waiting") refuse("answered") else become(identity, requests.set(k, { ...r, state: "declined" }), invites, "ok"),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  action collect = all {
    requests != Map(),
    nondet k = requests.keys().oneOf()
    val r = requests.get(k)
    val said = if (r.state == "approved") admit(identity, requests, r.placed, r.names, r.machine, k) else ""
    val made = r.names.indices().map(n => identity.nextId + n)
    all {
      if (r.state == "waiting") refuse("waiting")
      else if (r.state == "declined") become(identity, without(requests, k), invites, "declined")
      else if (r.state == "collected") refuse(if (r.made.exists(id => ids(identity.agents).contains(id))) "ok" else "no_such_link")
      else if (said == "ok") become(withNewAgents(identity, r.placed, r.names, r.machine), requests.set(k, { ...r, state: "collected", made: made }), invites, "ok")
      else become(identity, without(requests, k), invites, said),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  action timePasses = all {
    or { requests != Map(), invites.exists(x => not(x.lasting)), joins != Map() },
    becomeWith(identity, Map(), invites.filter(x => x.lasting), Map(), "ok"),
    seen' = Map(),
    nextRequest' = nextRequest,
  }

  action request = any {
    addAgent, removeAgent, removeDevice, setDefault, setDeviceDefault, renameAgent, renameDevice, move,
    invite, askToJoin, approveJoin, declineJoin, cancel, ask, look, approve, decline, collect, timePasses,
  }

  action step = all { steps < STEPS, steps' = steps + 1, request }

  action anyLength = all { steps' = steps + 1, any { request, any { ask, look, approve, collect }, any { invite, askToJoin, approveJoin } } }

  val oneAgentPerAddress = ADDRESSES.forall(a => resolve(identity, a).size() <= 1)

  val everyAgentHasItsAddress = identity.agents.forall(agent => and {
    agent.device != "",
    resolve(identity, Full({ device: agent.device, name: agent.name })) == Set(agent.id),
  })

  val bareAddressReachesAnAgent =
    if (identity.agents == Set()) identity.accountDefault == 0
    else ids(identity.agents).contains(identity.accountDefault)

  val deviceAddressReachesItsDevice = and {
    identity.deviceDefault.keys() == devices(identity.agents),
    devices(identity.agents).forall(d => ids(onDevice(identity.agents, d)).contains(identity.deviceDefault.get(d))),
  }

  val addingChangesNoAddress = before != nobody implies
    ADDRESSES.forall(a => resolve(before, a) != Set() implies resolve(identity, a) == resolve(before, a))

  val withinTheLimit = identity.agents.size() + heldCount(requests, 0) <= LIMIT

  val oldAddressesWorkAtFirst = steps == 0 implies
    identity.agents.forall(agent => resolve(identity, Short(agent.name)) == Set(agent.id))

  val oldAgentsAreAlone = identity.agents.forall(agent => agent.old implies and {
    onDevice(identity.agents, agent.device).size() == 1,
    not(held(requests, 0).exists(k => requests.get(k).placed == agent.device)),
  })

  val aDeviceIsOneMachine = DEVICES.forall(d =>
    onDevice(identity.agents, d).filter(a => a.machine != "").map(a => a.machine)
      .union(held(requests, 0).filter(k => requests.get(k).placed == d).map(k => requests.get(k).machine))
      .size() <= 1)

  val approvedWhatWasShown = held(requests, 0).forall(k => requests.get(k).placed == requests.get(k).shown)

  val approvedCanBeCollected = held(requests, 0).forall(k => {
    val r = requests.get(k)
    admit(identity, requests, r.placed, r.names, r.machine, k) == "ok"
  })

  // A-13: a code waits only while the agent that made it is there, whose keys sign the approval
  // of the machine that joins with it, and a request to join is for a code that waits.
  val invitesHaveTheirMakers = invites.forall(x => ids(identity.agents).contains(x.maker))
  val joinsHaveTheirCodes = joins.keys().forall(n => invites.exists(x => x.n == n))

  // A-15: two machines never wait for one device name, since only one of them could be approved.
  val aNameWaitsForOneMachine = DEVICES.forall(d =>
    joins.keys().filter(n => joins.get(n).state == "waiting" and joins.get(n).device == d).map(n => joins.get(n).machine).size() <= 1)

  val allRules = and {
    oneAgentPerAddress,
    everyAgentHasItsAddress,
    bareAddressReachesAnAgent,
    deviceAddressReachesItsDevice,
    addingChangesNoAddress,
    withinTheLimit,
    oldAddressesWorkAtFirst,
    oldAgentsAreAlone,
    aDeviceIsOneMachine,
    approvedWhatWasShown,
    approvedCanBeCollected,
    invitesHaveTheirMakers,
    joinsHaveTheirCodes,
    aNameWaitsForOneMachine,
  }
}
