// -*- mode: Bluespec; -*-
// The addresses of one identity in Handoff, as the relay keeps them: which agent an address
// reaches, which machine each device is, and how both change with each request that adds an
// agent, removes one, or names an agent or a device. The rules are in addresses.md, and each
// invariant below names the rule it checks.
//
// Every request is a step, also one that the relay refuses, with the refusal as its answer.
// test/addresses-replay.test.ts gives the steps of random histories to the real relay, which
// has to answer each as the model does and keep the same agents, devices, and requests.
//
// This models one identity, such as nico@example.com. Identities do not affect each other.
//
//   quint verify spec/addresses.qnt --invariant=allRules --backend=tlc
//
// checks the rules in every history of the model, up to STEPS steps.

module addresses {
  // An agent. A smaller id was set up earlier. `old` marks an agent from before devices, which
  // is on a device of its own name until its machine takes a name (rules A-9 and A-10).
  // `machine` is the machine that its device is (A-15), or "" where nobody said which: for an
  // agent from before devices, and for one that the person made without naming a machine.
  type Agent = { id: int, device: str, name: str, old: bool, machine: str }

  // A machine's request for agents, one for each program on it, which the person answers in a
  // browser (A-18). names are the agents it asks for, in order, and once the person approved it
  // the ones they ticked. state is waiting, approved, declined, or collected. placed is the
  // device that the person approved it on, and shown the device that the page showed them then.
  // made is the agents it became.
  type Request = { machine: str, device: str, chosen: bool, names: List[str], state: str, placed: str, shown: str, made: Set[int] }

  // An invite code that waits to be used (A-13). n tells the codes that wait apart: the first of
  // 1, 2, ... that no code that waits has, so that two codes made in either order are the same
  // state. device is the device that
  // its machine becomes, or "" when the code names none and the machine names itself. A code
  // that is lasting never ends by time; the others do, after the minutes the person chose.
  // maker is the agent that made it, whose keys sign the approval of the machine that joins.
  type Invite = { n: int, device: str, lasting: bool, maker: int }

  // A machine's request to join with a code that it holds (A-13), which the code's maker approves
  // or declines. It asks for one agent, name, on device. state is waiting or declined. An
  // approved one is the agent that it made.
  type Join = { machine: str, device: str, name: str, state: str }

  // nico@example.com, nico@example.com/studio, nico@example.com/studio/claude
  type Address = Bare | Short(str) | Full({ device: str, name: str })

  type Identity = {
    agents: Set[Agent],
    nextId: int,
    // The agent the bare address reaches, or 0 when the identity has no agent.
    accountDefault: int,
    // For each device, the agent that the device's short address reaches.
    deviceDefault: str -> int,
  }

  // Small on purpose: two agent names, which are also the devices of agents from before
  // devices, two machines, and a limit of 3 where the relay has 10. The rules do not depend on
  // the numbers.
  pure val NAMES = Set("claude", "codex")
  pure val MACHINES = Set("m1", "m2")
  pure val LIMIT = 3
  // The name that a computer gives its device, and what the relay makes of it when that is
  // another machine's device (A-15): a number, up to one more than the limit.
  pure val COMPUTER = "studio"
  pure val NUMBERED = ["studio", "studio-2", "studio-3", "studio-4"]
  // The devices that a request names. studio-2 is there so that a name that a person gives and
  // a number that the relay gives can meet.
  pure val NAMED = Set("studio", "studio-2", "laptop")
  pure val DEVICES = Set("studio-3", "studio-4").union(NAMED).union(NAMES)
  // How many machines ask for an agent, and how many steps a history has, so that every
  // history can be checked.
  pure val REQUESTS = 2
  pure val STEPS = 4
  // What a request asks for: one agent or both, in either order, since the program that runs
  // setup comes first.
  pure val ASKS = Set(["claude"], ["codex"], ["claude", "codex"], ["codex", "claude"])

  pure val ADDRESSES: Set[Address] =
    Set(Bare)
      .union(DEVICES.map(d => Short(d)))
      .union(tuples(DEVICES, NAMES).map(p => Full({ device: p._1, name: p._2 })))

  pure def ids(agents: Set[Agent]): Set[int] = agents.map(a => a.id)

  // The agent that was set up first, or 0 for none.
  pure def oldest(agents: Set[Agent]): int =
    agents.fold(0, (least, a) => if (least == 0 or a.id < least) a.id else least)

  pure def onDevice(agents: Set[Agent], device: str): Set[Agent] = agents.filter(a => a.device == device)

  pure def devices(agents: Set[Agent]): Set[str] = agents.map(a => a.device)

  pure def found(table: str -> int, key: str): Set[int] =
    if (table.keys().contains(key)) Set(table.get(key)) else Set()

  pure def without(m: int -> Request, key: int): int -> Request = m.keys().exclude(Set(key)).mapBy(k => m.get(k))

  pure def asSet(l: List[str]): Set[str] = l.foldl(Set(), (s, x) => s.union(Set(x)))

  // What the person can approve of a request: one or more of the agents it asks for, in its order.
  pure def picks(l: List[str]): Set[List[str]] = asSet(l).powerset().exclude(Set(Set())).map(s => l.select(x => s.contains(x)))

  // The agents an address reaches. Rule A-1 says this is never more than one.
  pure def resolve(i: Identity, address: Address): Set[int] =
    match address {
      | Bare => if (i.accountDefault == 0) Set() else Set(i.accountDefault)
      | Short(device) => found(i.deviceDefault, device)
      | Full(f) => ids(i.agents.filter(a => a.device == f.device and a.name == f.name))
    }

  // The defaults after the agents changed: a default that is still on its device stays, and
  // otherwise the oldest agent that is there takes its place.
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

  // ---- what the relay checks before an agent joins a device ------------------------------------

  // The requests that the person approved and whose machines have yet to collect their agents,
  // other than `self`. Each holds its device for its machine, its names there, and a place under
  // the limit for each, as the agents it becomes will (A-18).
  pure def held(rs: int -> Request, self: int): Set[int] = rs.keys().filter(k => k != self and rs.get(k).state == "approved")

  pure def heldCount(rs: int -> Request, self: int): int = held(rs, self).fold(0, (n, k) => n + rs.get(k).names.length())

  // An agent on a device keeps `machine` off it when it is of another machine, or from before
  // devices (A-9, A-15). The person, who names no machine, is kept off only by the second.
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

  // What the relay answers when agents ask to join a device, in the order that it checks.
  pure def admit(i: Identity, rs: int -> Request, device: str, names: List[str], machine: str, selfRequest: int): str =
    if (deviceTaken(i, rs, device, machine, 0, selfRequest)) "device_taken"
    else if (asSet(names).exists(name => nameTaken(i, rs, device, name, 0, selfRequest))) "agent_taken"
    else if (full(i, rs, selfRequest, names.length())) "too_many_agents"
    else "ok"

  // The machine that an agent joins a device as: the one it names, or else the device's own.
  pure def joinsAs(i: Identity, device: str, machine: str): str =
    if (machine != "") machine
    else onDevice(i.agents, device).fold("", (m, a) => if (m == "") a.machine else m)

  pure def deviceExists(i: Identity, rs: int -> Request, device: str): bool =
    devices(i.agents).contains(device) or held(rs, 0).exists(k => rs.get(k).placed == device)

  // The device that a request's agent goes on: the one it asked for, or, when that was the
  // computer's own name and another machine has it, the first of its numbers that none has.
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

  // Agents that join a device together, in their order, so the first is the oldest of them.
  pure def withNewAgents(i: Identity, device: str, names: List[str], machine: str): Identity =
    names.foldl(i, (j, name) => withAgent(j, device, name, machine))

  pure def deviceRenamed(i: Identity, from: str, target: str): Identity = {
    val agents = i.agents.map(a => if (a.device == from) { ...a, device: target } else a)
    // The device keeps its default under its new name.
    val was = i.deviceDefault.keys().map(d => if (d == from) target else d)
      .mapBy(d => i.deviceDefault.get(if (d == target) from else d))
    { ...i, agents: agents, deviceDefault: defaultsFor(agents, was) }
  }

  // ---- the state machine --------------------------------------------------------------------

  var identity: Identity
  var requests: int -> Request
  var nextRequest: int
  // The invite codes that wait to be used (A-13).
  var invites: Set[Invite]
  // For each code that waits, the request to join with it, if a machine made one (A-13).
  var joins: int -> Join
  // For each request that the person looked at in the browser, the device that the page showed.
  var seen: int -> str
  // What the relay answered the last request: ok, or the error that it refused with.
  var answer: str
  // The identity before the last step, when that step set up an agent, to compare the two.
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

  // Each request below needs what its caller would have: an agent's token for a machine, the
  // line of an invite code, or a request that a machine made.
  action addAgent = {
    // "" is the person, signed in, who names no machine. A machine asks with one of its agents.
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

  // An agent cannot remove the last agent, which is itself. The person can.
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

  // A name that the agent has already counts as taken.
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

  // A request that the person approved on the device goes with it, and so does what they saw.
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

  // An agent's machine names its device (A-10): an agent from before devices moves to it, and
  // any other says which machine its own device is. It does not take over as the default of a
  // device that it joins.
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

  // A code for a machine that holds no agent yet (A-13), which one of the identity's agents makes.
  // It names a device that the identity does not have, or none. A new code for a device takes the
  // place of the one before for it, and so does no request to join with that one. The identity
  // has at most as many codes waiting as it has places for agents.
  action invite = all {
    identity.agents != Set(),
    nondet maker = ids(identity.agents).oneOf()
    // A device that the identity may have, one that it does not, or none. Only a code for none
    // lasts until it is used here, as the Handoff app makes them. The relay takes both kinds
    // for both, and the model is smaller.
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
  // before, while another machine is refused until that one is answered.
  action askToJoin = all {
    invites != Set(),
    nondet code = invites.oneOf()
    nondet machine = MACHINES.oneOf()
    nondet name = NAMES.oneOf()
    nondet named = Set("studio", "laptop").oneOf()
    val device = if (code.device != "") code.device else named
    val said = admit(identity, requests, device, [name], machine, 0)
    val waits = joins.keys().contains(code.n) and joins.get(code.n).state == "waiting" and joins.get(code.n).machine != machine
    all {
      if (said != "ok") refuse(said)
      else if (waits) refuse("join_waiting")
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

  // The person, or one of their agents, cancels a code that waits.
  action cancel = all {
    invites != Set(),
    nondet code = invites.oneOf()
    all {
      become(identity, requests, invites.exclude(Set(code)), "ok"),
      seen' = seen,
      nextRequest' = nextRequest,
    },
  }

  // ---- A-18: a machine asks, and the person answers in a browser ----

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

  // The page approves the device that it showed, with the agents that the person ticked, and
  // the relay approves only that.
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

  // The machine collects its agents. One that asks again, after it collected, gets new tokens
  // for the ones that are still there.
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

  // Every request ends, every request to join, which waits a day at most, and every code but the lasting ones.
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

  // For the random histories that test/addresses-replay.test.ts gives the relay, which are
  // longer than the ones the model checker goes through. A third of their steps are a machine's
  // request and the person's answer, and a third an invite and a machine that joins with it,
  // which take several steps to reach the cases that matter.
  action anyLength = all { steps' = steps + 1, any { request, any { ask, look, approve, collect }, any { invite, askToJoin, approveJoin } } }

  // ---- the rules ----------------------------------------------------------------------------

  // A-1: an address reaches one agent or none.
  val oneAgentPerAddress = ADDRESSES.forall(a => resolve(identity, a).size() <= 1)

  // A-2: every agent is on a device, and its full address reaches it and no other agent.
  val everyAgentHasItsAddress = identity.agents.forall(agent => and {
    agent.device != "",
    resolve(identity, Full({ device: agent.device, name: agent.name })) == Set(agent.id),
  })

  // A-4: while the identity has an agent, the bare address reaches one. A default is never an
  // agent that is gone.
  val bareAddressReachesAnAgent =
    if (identity.agents == Set()) identity.accountDefault == 0
    else ids(identity.agents).contains(identity.accountDefault)

  // A-5: a device's short address reaches an agent on that device, for every device that has
  // one, and a device with one agent has that agent as its default.
  val deviceAddressReachesItsDevice = and {
    identity.deviceDefault.keys() == devices(identity.agents),
    devices(identity.agents).forall(d => ids(onDevice(identity.agents, d)).contains(identity.deviceDefault.get(d))),
  }

  // A-6: setting up an agent, in any of the ways there are, does not change what any address
  // reached before.
  val addingChangesNoAddress = before != nobody implies
    ADDRESSES.forall(a => resolve(before, a) != Set() implies resolve(identity, a) == resolve(before, a))

  // A-8 and A-18: an identity holds at most the limit of agents, counting the ones that the
  // person approved and that their machines have yet to collect.
  val withinTheLimit = identity.agents.size() + heldCount(requests, 0) <= LIMIT

  // A-9: an agent from before devices is reached by the two-part address it had, until its
  // machine takes a name or the person changes that device.
  val oldAddressesWorkAtFirst = steps == 0 implies
    identity.agents.forall(agent => resolve(identity, Short(agent.name)) == Set(agent.id))

  // A-9 and A-15: no other machine joins the device of an agent from before devices.
  val oldAgentsAreAlone = identity.agents.forall(agent => agent.old implies and {
    onDevice(identity.agents, agent.device).size() == 1,
    not(held(requests, 0).exists(k => requests.get(k).placed == agent.device)),
  })

  // A-15: a device is one machine, counting the machines that the person approved for it.
  val aDeviceIsOneMachine = DEVICES.forall(d =>
    onDevice(identity.agents, d).filter(a => a.machine != "").map(a => a.machine)
      .union(held(requests, 0).filter(k => requests.get(k).placed == d).map(k => requests.get(k).machine))
      .size() <= 1)

  // A-18: what the person approved is the device that the page showed them, under its name of now.
  val approvedWhatWasShown = held(requests, 0).forall(k => requests.get(k).placed == requests.get(k).shown)

  // A-18: nothing that happens before a machine collects what the person approved keeps it from
  // getting that agent there.
  val approvedCanBeCollected = held(requests, 0).forall(k => {
    val r = requests.get(k)
    admit(identity, requests, r.placed, r.names, r.machine, k) == "ok"
  })

  // A-13: a code waits only while the agent that made it is there, whose keys sign the approval
  // of the machine that joins with it, and a request to join is for a code that waits.
  val invitesHaveTheirMakers = invites.forall(x => ids(identity.agents).contains(x.maker))
  val joinsHaveTheirCodes = joins.keys().forall(n => invites.exists(x => x.n == n))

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
  }
}
