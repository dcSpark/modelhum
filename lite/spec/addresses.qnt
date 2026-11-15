// -*- mode: Bluespec; -*-
// The addresses of one identity in Handoff: which agent an address reaches, and how that
// changes as agents are set up, removed, renamed, and moved. The rules are in addresses.md, and
// each invariant below names the rule it checks.
//
// This models one identity, such as nico@example.com. Identities do not affect each other.
//
//   quint verify lite/spec/addresses.qnt --invariant=allRules --backend=tlc
//
// checks the rules in every history of the model.

module addresses {
  // An agent. A smaller id was set up earlier. `old` marks an agent from before devices, which
  // is on a device of its own name until its machine takes a name (rules A-9 and A-10).
  type Agent = { id: int, device: str, name: str, old: bool }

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

  // Small on purpose: two agent names, two machine names next to them, and a limit of 3 where
  // the relay has 10. The rules do not depend on the numbers.
  pure val NAMES = Set("claude", "codex")
  pure val DEVICES = Set("studio", "laptop").union(NAMES)
  pure val LIMIT = 3
  // How many agents are set up over the whole history, so that the histories are finite and
  // every one of them can be checked.
  pure val SETUPS = 5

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

  // No device holds two agents of one name.
  pure def namesAreFree(agents: Set[Agent]): bool =
    agents.forall(a => agents.forall(b => (a.device == b.device and a.name == b.name) implies a.id == b.id))

  // ---- what can happen ----------------------------------------------------------------------

  pure val nobody: Identity = { agents: Set(), nextId: 1, accountDefault: 0, deviceDefault: Map() }

  // A program sets up its agent. An agent from before devices was set up on a device of its
  // own name, and only the start state has those.
  pure def add(i: Identity, device: str, name: str, old: bool): Identity = {
    ...withAgents(i, i.agents.union(Set({ id: i.nextId, device: device, name: name, old: old }))),
    nextId: i.nextId + 1,
  }

  pure def canAdd(i: Identity, device: str, name: str): bool = and {
    i.agents.size() < LIMIT,
    i.nextId <= SETUPS,
    resolve(i, Full({ device: device, name: name })) == Set(),
  }

  pure def remove(i: Identity, id: int): Identity = withAgents(i, i.agents.filter(a => a.id != id))

  pure def renamed(i: Identity, id: int, name: str): Set[Agent] =
    i.agents.map(a => if (a.id == id) { ...a, name: name } else a)

  pure def deviceRenamed(i: Identity, from: str, target: str): Identity = {
    val agents = i.agents.map(a => if (a.device == from) { ...a, device: target } else a)
    // The device keeps its default under its new name.
    val was = i.deviceDefault.keys().map(d => if (d == from) target else d)
      .mapBy(d => i.deviceDefault.get(if (d == target) from else d))
    { ...i, agents: agents, deviceDefault: defaultsFor(agents, was) }
  }

  // A machine from before devices takes its name, and its agents move to that device.
  pure def moved(i: Identity, chosen: Set[int], device: str): Set[Agent] =
    i.agents.map(a => if (chosen.contains(a.id)) { ...a, device: device, old: false } else a)

  // ---- the state machine --------------------------------------------------------------------

  var identity: Identity
  // What the last step was. After an agent is set up, also the identity before that, to
  // compare the two.
  var last: str
  var before: Identity

  action init = {
    nondet names = NAMES.powerset().oneOf()
    all {
      identity' = names.fold(nobody, (i, name) => add(i, name, name, true)),
      last' = "start",
      before' = nobody,
    }
  }

  action become(after: Identity, what: str): bool = all {
    identity' = after,
    last' = what,
    before' = if (what == "add") identity else nobody,
  }

  action step = any {
    nondet device = DEVICES.oneOf()
    nondet name = NAMES.oneOf()
    all { canAdd(identity, device, name), become(add(identity, device, name, false), "add") },

    all {
      identity.agents != Set(),
      nondet id = ids(identity.agents).oneOf()
      become(remove(identity, id), "remove"),
    },

    all {
      identity.agents != Set(),
      nondet id = ids(identity.agents).oneOf()
      become({ ...identity, accountDefault: id }, "default"),
    },

    all {
      identity.agents != Set(),
      nondet agent = identity.agents.oneOf()
      become({ ...identity, deviceDefault: identity.deviceDefault.put(agent.device, agent.id) }, "device default"),
    },

    all {
      identity.agents != Set(),
      nondet id = ids(identity.agents).oneOf()
      nondet name = NAMES.oneOf()
      val agents = renamed(identity, id, name)
      all { namesAreFree(agents), become({ ...identity, agents: agents }, "rename") },
    },

    nondet from = DEVICES.oneOf()
    nondet target = DEVICES.oneOf()
    all {
      devices(identity.agents).contains(from),
      not(devices(identity.agents).contains(target)),
      become(deviceRenamed(identity, from, target), "rename device"),
    },

    nondet chosen = ids(identity.agents.filter(a => a.old)).powerset().oneOf()
    nondet device = DEVICES.oneOf()
    val agents = moved(identity, chosen, device)
    all { chosen != Set(), namesAreFree(agents), become(withAgents(identity, agents), "move") },
  }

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

  // A-6: setting up an agent does not change what any address reached before.
  val addingChangesNoAddress = last == "add" implies
    ADDRESSES.forall(a => resolve(before, a) != Set() implies resolve(identity, a) == resolve(before, a))

  // A-8: an identity holds at most the limit of agents.
  val withinTheLimit = identity.agents.size() <= LIMIT

  // A-9: an agent from before devices is reached by the two-part address it had, until its
  // machine takes a name or the person changes that device.
  val oldAddressesWorkAtFirst = last == "start" implies
    identity.agents.forall(agent => resolve(identity, Short(agent.name)) == Set(agent.id))

  val allRules = and {
    oneAgentPerAddress,
    everyAgentHasItsAddress,
    bareAddressReachesAnAgent,
    deviceAddressReachesItsDevice,
    addingChangesNoAddress,
    withinTheLimit,
    oldAddressesWorkAtFirst,
  }
}
