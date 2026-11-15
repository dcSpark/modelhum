// -*- mode: Bluespec; -*-
// The addresses of one identity in Handoff: which agent an address reaches, and how that
// changes as agents are set up, removed, and renamed. The rules are in addresses.md, and each
// invariant below names the rule it checks.
//
// This models one identity, such as nico@example.com. Identities do not affect each other.
//
//   quint verify lite/spec/addresses.qnt --invariant=allRules --backend=tlc
//
// checks the rules in every history of the model. Without rule A-9 one address reaches two
// agents, which this shows in one step:
//
//   quint run lite/spec/addresses.qnt --invariant=allRules --step=stepWithoutA9

module addresses {
  // An agent. A smaller id was set up earlier. An agent from before devices has device "".
  type Agent = { id: int, device: str, name: str }

  // nico@example.com, nico@example.com/studio, nico@example.com/studio/claude
  type Address = Bare | Short(str) | Full({ device: str, name: str })

  type Identity = {
    agents: Set[Agent],
    nextId: int,
    // The agent the bare address reaches, or 0 when the identity has no agent.
    accountDefault: int,
    // For each device, the agent that the device's short address reaches.
    deviceDefault: str -> int,
    // The two-part addresses of agents from before devices, by the name in them.
    oldName: str -> int,
  }

  // Small on purpose: three device names, one of them also an agent's name, and a limit of 3
  // where the relay has 10. The rules do not depend on the numbers.
  pure val DEVICES = Set("studio", "laptop", "claude")
  pure val NAMES = Set("claude", "codex")
  pure val LIMIT = 3
  // How many agents are set up over the whole history, so that the histories are finite and
  // every one of them can be checked.
  pure val SETUPS = 5

  pure val ADDRESSES: Set[Address] =
    Set(Bare)
      .union(DEVICES.union(NAMES).map(x => Short(x)))
      .union(tuples(DEVICES, NAMES).map(p => Full({ device: p._1, name: p._2 })))

  pure def ids(agents: Set[Agent]): Set[int] = agents.map(a => a.id)

  // The agent that was set up first, or 0 for none.
  pure def oldest(agents: Set[Agent]): int =
    agents.fold(0, (least, a) => if (least == 0 or a.id < least) a.id else least)

  pure def on(i: Identity, device: str): Set[Agent] = i.agents.filter(a => a.device == device)

  pure def devices(i: Identity): Set[str] = i.agents.map(a => a.device).exclude(Set(""))

  pure def found(table: str -> int, key: str): Set[int] =
    if (table.keys().contains(key)) Set(table.get(key)) else Set()

  // The agents an address reaches. Rule A-1 says this is never more than one.
  pure def resolve(i: Identity, address: Address): Set[int] =
    match address {
      | Bare => if (i.accountDefault == 0) Set() else Set(i.accountDefault)
      | Short(x) => found(i.oldName, x).union(found(i.deviceDefault, x))
      | Full(f) => ids(i.agents.filter(a => a.device == f.device and a.name == f.name))
    }

  // ---- what can happen ----------------------------------------------------------------------

  pure val nobody: Identity = { agents: Set(), nextId: 1, accountDefault: 0, deviceDefault: Map(), oldName: Map() }

  // An agent from before devices. Only the start state has these.
  pure def withOld(i: Identity, name: str): Identity = {
    ...i,
    agents: i.agents.union(Set({ id: i.nextId, device: "", name: name })),
    nextId: i.nextId + 1,
    accountDefault: if (i.accountDefault == 0) i.nextId else i.accountDefault,
    oldName: i.oldName.put(name, i.nextId),
  }

  // A-9: a device's name is not the name in an old two-part address.
  pure def freeForDevice(i: Identity, device: str, a9: bool): bool =
    not(a9) or not(i.oldName.keys().contains(device))

  pure def canAdd(i: Identity, device: str, name: str, a9: bool): bool = and {
    i.agents.size() < LIMIT,
    i.nextId <= SETUPS,
    resolve(i, Full({ device: device, name: name })) == Set(),
    freeForDevice(i, device, a9),
  }

  // A program on a device sets up its agent.
  pure def add(i: Identity, device: str, name: str): Identity = {
    ...i,
    agents: i.agents.union(Set({ id: i.nextId, device: device, name: name })),
    nextId: i.nextId + 1,
    accountDefault: if (i.accountDefault == 0) i.nextId else i.accountDefault,
    deviceDefault: if (i.deviceDefault.keys().contains(device)) i.deviceDefault else i.deviceDefault.put(device, i.nextId),
  }

  pure def canClaim(i: Identity, chosen: Set[int], device: str, a9: bool): bool = and {
    chosen != Set(),
    chosen.subseteq(ids(on(i, ""))),
    not(devices(i).contains(device)),
    freeForDevice(i, device, a9),
  }

  // A machine from before devices takes its device name, and its agents move to it.
  pure def claim(i: Identity, chosen: Set[int], device: str): Identity = {
    ...i,
    agents: i.agents.map(a => if (chosen.contains(a.id)) { ...a, device: device } else a),
    deviceDefault: i.deviceDefault.put(device, oldest(i.agents.filter(a => chosen.contains(a.id)))),
  }

  pure def remove(i: Identity, id: int): Identity = {
    val gone = i.agents.filter(a => a.id == id)
    val left = i.agents.exclude(gone)
    val device = gone.fold("", (_, a) => a.device)
    val there = left.filter(a => a.device == device)
    val defaults = i.deviceDefault.keys().filter(d => d != device).mapBy(d => i.deviceDefault.get(d))
    {
      ...i,
      agents: left,
      accountDefault: if (i.accountDefault == id) oldest(left) else i.accountDefault,
      deviceDefault:
        if (device == "" or found(i.deviceDefault, device) != Set(id)) i.deviceDefault
        else if (there == Set()) defaults
        else defaults.put(device, oldest(there)),
      oldName: i.oldName.keys().filter(n => i.oldName.get(n) != id).mapBy(n => i.oldName.get(n)),
    }
  }

  pure def canRename(i: Identity, id: int, name: str): bool =
    i.agents.exists(a => a.id == id and a.device != "" and resolve(i, Full({ device: a.device, name: name })) == Set())

  pure def rename(i: Identity, id: int, name: str): Identity =
    { ...i, agents: i.agents.map(a => if (a.id == id) { ...a, name: name } else a) }

  pure def canRenameDevice(i: Identity, from: str, target: str, a9: bool): bool =
    devices(i).contains(from) and not(devices(i).contains(target)) and freeForDevice(i, target, a9)

  pure def renameDevice(i: Identity, from: str, target: str): Identity = {
    ...i,
    agents: i.agents.map(a => if (a.device == from) { ...a, device: target } else a),
    deviceDefault: i.deviceDefault.keys().map(d => if (d == from) target else d)
      .mapBy(d => i.deviceDefault.get(if (d == target) from else d)),
  }

  // ---- the state machine --------------------------------------------------------------------

  var identity: Identity
  // What the last step was. After an agent is set up, also the identity before that, to
  // compare the two.
  var last: str
  var before: Identity
  // The old two-part addresses as they were at the start.
  var atStart: str -> int

  action init = {
    nondet names = NAMES.powerset().oneOf()
    val start = names.fold(nobody, (i, name) => withOld(i, name))
    all {
      identity' = start,
      last' = "start",
      before' = nobody,
      atStart' = start.oldName,
    }
  }

  action become(after: Identity, what: str): bool = all {
    identity' = after,
    last' = what,
    before' = if (what == "add") identity else nobody,
    atStart' = atStart,
  }

  action stepWith(a9: bool): bool = any {
    nondet device = DEVICES.oneOf()
    nondet name = NAMES.oneOf()
    all { canAdd(identity, device, name, a9), become(add(identity, device, name), "add") },

    nondet chosen = ids(on(identity, "")).powerset().oneOf()
    nondet device = DEVICES.oneOf()
    all { canClaim(identity, chosen, device, a9), become(claim(identity, chosen, device), "claim") },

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

    nondet device = DEVICES.oneOf()
    all {
      on(identity, device) != Set(),
      nondet id = ids(on(identity, device)).oneOf()
      become({ ...identity, deviceDefault: identity.deviceDefault.put(device, id) }, "device default"),
    },

    all {
      identity.agents != Set(),
      nondet id = ids(identity.agents).oneOf()
      nondet name = NAMES.oneOf()
      all { canRename(identity, id, name), become(rename(identity, id, name), "rename") },
    },

    nondet from = DEVICES.oneOf()
    nondet target = DEVICES.oneOf()
    all { canRenameDevice(identity, from, target, a9), become(renameDevice(identity, from, target), "rename device") },
  }

  action step = stepWith(true)
  action stepWithoutA9 = stepWith(false)

  // ---- the rules ----------------------------------------------------------------------------

  // A-1: an address reaches one agent or none.
  val oneAgentPerAddress = ADDRESSES.forall(a => resolve(identity, a).size() <= 1)

  // A-2: every agent has an address that reaches it and no other.
  val everyAgentHasAnAddress = identity.agents.forall(agent =>
    ADDRESSES.exists(a => resolve(identity, a) == Set(agent.id)))

  // A-4: while the identity has an agent, the bare address reaches one. A default is never an
  // agent that is gone.
  val bareAddressReachesAnAgent =
    if (identity.agents == Set()) identity.accountDefault == 0
    else ids(identity.agents).contains(identity.accountDefault)

  // A-5: a device's short address reaches an agent on that device, for every device that has one.
  val deviceAddressReachesItsDevice = and {
    identity.deviceDefault.keys() == devices(identity),
    devices(identity).forall(d => ids(on(identity, d)).contains(identity.deviceDefault.get(d))),
  }

  // A-6: setting up an agent does not change what any address reached before.
  val addingChangesNoAddress = last == "add" implies
    ADDRESSES.forall(a => resolve(before, a) != Set() implies resolve(identity, a) == resolve(before, a))

  // A-8: an identity holds at most the limit of agents.
  val withinTheLimit = identity.agents.size() <= LIMIT

  // A-10: an address from before devices reaches the same agent for as long as that agent exists.
  val oldAddressesKeepTheirAgent = atStart.keys().forall(name =>
    ids(identity.agents).contains(atStart.get(name)) implies resolve(identity, Short(name)) == Set(atStart.get(name)))

  val allRules = and {
    oneAgentPerAddress,
    everyAgentHasAnAddress,
    bareAddressReachesAnAgent,
    deviceAddressReachesItsDevice,
    addingChangesNoAddress,
    withinTheLimit,
    oldAddressesKeepTheirAgent,
  }
}
