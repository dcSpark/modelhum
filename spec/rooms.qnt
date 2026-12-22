// -*- mode: Bluespec; -*-

// Unified multi-agent channels (rooms) matching client/src/rooms.ts.
// Three own-email agents ("c1", "c2", "x1"), one external contact ("ext"), and an adversarial
// relay ("relay") that tries to forge joins and tamper with membership epochs.

module rooms {
  pure val OWN_AGENTS = Set("c1", "c2", "x1")
  pure val EXT_AGENT = "ext"
  pure val RELAY = "relay"
  pure val VALID_AGENTS = OWN_AGENTS.union(Set(EXT_AGENT))
  pure val MEMBER_ORDER = List("c1", "c2", "x1", "ext")
  pure val MODES = Set("direct", "mention", "coordinator", "pipeline")
  pure val MESSAGE_KINDS = Set("message", "fyi", "handoff", "control")
  pure val MAX_AUTO_TURNS_CHOICES = Set(1, 2)
  pure val INVITE_MAX_USES = 2
  // TLC verifies every history up to STEPS steps in seconds; anyLength is used for longer MBT replay traces.
  pure val STEPS = 4

  type EpochEntry = {
    epoch: int,
    prevEpoch: int,
    prevHashOk: bool,
    op: str,
    actor: str,
    actorSigValid: bool,
    hasInviteSig: bool,
    members: Set[str],
    roles: str -> str,
    mode: str,
    maxAutoTurns: int,
    closed: bool,
    forged: bool,
  }

  type WakeDecision = {
    wake: bool,
    nextAutoTurns: int,
    reason: str,
  }

  type WakeOutcome = {
    active: bool,
    msgEpoch: int,
    sender: str,
    human: bool,
    kind: str,
    mentions: Set[str],
    nextTarget: str,
    autoTurnsBefore: int,
    woken: Set[str],
  }

  pure val NO_WAKE: WakeOutcome = {
    active: false,
    msgEpoch: 0,
    sender: "",
    human: false,
    kind: "",
    mentions: Set(),
    nextTarget: "",
    autoTurnsBefore: 0,
    woken: Set(),
  }

  var epoch: int
  var watermarkEpoch: int
  var members: Set[str]
  var roles: str -> str
  var mode: str
  var closed: bool
  var maxAutoTurns: int
  var autoTurns: int
  var inviteIssued: bool
  var inviteIssuer: str
  var inviteAutoEmail: str
  var inviteRole: str
  var inviteUsesLeft: int
  var revokedInviteIssuer: str
  var pendingJoin: str
  var localFullTrust: bool
  var lastWake: WakeOutcome
  var relayTampered: bool
  var lastOutcome: str
  var chain: List[EpochEntry]
  var steps: int

  pure def emailOf(a: str): str =
    if (OWN_AGENTS.contains(a)) "own"
    else if (a == EXT_AGENT) "far"
    else "relay"

  pure def firstMember(ms: Set[str]): str =
    MEMBER_ORDER.foldl("", (acc, a) => if (acc != "") acc else if (ms.contains(a)) a else "")

  pure def withAdminSuccession(ms: Set[str], rs: str -> str): str -> str = {
    val kept = ms.mapBy(a => rs.get(a))
    if (ms.size() > 0 and not(ms.exists(a => kept.get(a) == "admin")))
      kept.set(firstMember(ms), "admin")
    else kept
  }

  // The case where the person gave full trust to the contact by name is not in this model.
  // test/rooms-core.test.ts checks it.
  pure def effectiveFullTrustOf(localFT: bool, ms: Set[str]): bool =
    localFT and ms.size() > 0 and ms.forall(m => emailOf(m) == "own")

  pure def isAdminIn(ms: Set[str], rs: str -> str, a: str): bool =
    ms.contains(a) and rs.get(a) == "admin"

  pure def hasAdminIn(ms: Set[str], rs: str -> str): bool =
    ms.exists(a => rs.get(a) == "admin")

  pure def adminsOf(ms: Set[str], rs: str -> str): Set[str] =
    ms.filter(a => rs.get(a) == "admin")

  pure def verifyInviteGrant(
    curMembers: Set[str],
    curRoles: str -> str,
    issuer: str,
    autoEmail: str
  ): bool = and {
    isAdminIn(curMembers, curRoles, issuer),
    autoEmail == "" or autoEmail == emailOf(issuer),
  }

  pure def verifyPromotionAgainstPeer(
    me: str,
    expectedPeer: str,
    cand: EpochEntry,
    keysMatch: bool
  ): bool = and {
    expectedPeer != "",
    cand.op == "promote",
    cand.actor == me or cand.actor == expectedPeer,
    cand.members == Set(me, expectedPeer),
    keysMatch,
  }

  pure def verifyNoRollback(
    curWatermark: int,
    candEpoch: int,
    watermarkHashMatches: bool
  ): bool =
    if (curWatermark <= 0) true
    else candEpoch >= curWatermark and watermarkHashMatches

  pure def verifyMessageEpoch(
    activeEpoch: int,
    msgEpoch: int,
    curMembers: Set[str],
    sender: str
  ): bool = and {
    activeEpoch >= 1,
    msgEpoch == activeEpoch,
    curMembers.contains(sender),
  }

  pure def verifyCandidate(
    curEpoch: int,
    curMembers: Set[str],
    curRoles: str -> str,
    curMode: str,
    curMaxAutoTurns: int,
    curClosed: bool,
    hasInvite: bool,
    invIssuer: str,
    invAutoEmail: str,
    invRole: str,
    invUsesLeft: int,
    cand: EpochEntry
  ): bool = {
    val basicOk = and {
      cand.actorSigValid,
      MODES.contains(cand.mode),
      cand.maxAutoTurns >= 0,
      not(cand.mode == "direct" and cand.members.size() >= 3),
      cand.roles.keys() == cand.members,
    }
    if (not(basicOk)) false
    else if (curEpoch == 0) and {
      cand.epoch == 1,
      cand.prevEpoch == 0,
      cand.prevHashOk,
      cand.op == "create" or cand.op == "promote",
      cand.members.size() >= 1,
      not(cand.closed),
      isAdminIn(cand.members, cand.roles, cand.actor),
    }
    else {
      val linkOk = and {
        cand.epoch == curEpoch + 1,
        cand.prevEpoch == curEpoch,
        cand.prevHashOk,
        cand.op != "create",
        cand.op != "promote",
        cand.op != "close" implies cand.closed == curClosed,
      }
      if (not(linkOk)) false
      else if (cand.op == "join") {
        val addedSet = cand.members.exclude(curMembers)
        val membershipDiffOk = and {
          cand.members.size() == curMembers.size() + 1,
          curMembers.subseteq(cand.members),
          curMembers.forall(m => cand.roles.get(m) == curRoles.get(m)),
          addedSet.size() == 1,
        }
        val policyOk =
          if (curMembers.size() == 2 and cand.members.size() == 3 and curMode == "direct")
            cand.mode == "mention" and cand.maxAutoTurns == curMaxAutoTurns
          else
            cand.mode == curMode and cand.maxAutoTurns == curMaxAutoTurns
        val authOk =
          if (isAdminIn(curMembers, curRoles, cand.actor)) true
          else and {
            hasInvite,
            cand.hasInviteSig,
            invUsesLeft > 0,
            invAutoEmail != "",
            verifyInviteGrant(curMembers, curRoles, invIssuer, invAutoEmail),
            emailOf(cand.actor) == invAutoEmail,
            addedSet == Set(cand.actor),
            cand.roles.get(cand.actor) == invRole,
          }
        and { membershipDiffOk, policyOk, authOk }
      }
      else if (cand.op == "leave") and {
        cand.mode == curMode,
        cand.maxAutoTurns == curMaxAutoTurns,
        curMembers.contains(cand.actor),
        cand.members == curMembers.exclude(Set(cand.actor)),
        cand.roles == withAdminSuccession(cand.members, curRoles),
      }
      else if (cand.op == "remove") and {
        isAdminIn(curMembers, curRoles, cand.actor),
        cand.mode == curMode,
        cand.maxAutoTurns == curMaxAutoTurns,
        cand.members.size() == curMembers.size() - 1,
        cand.members.subseteq(curMembers),
        cand.roles == withAdminSuccession(cand.members, curRoles),
      }
      else if (cand.op == "policy") and {
        isAdminIn(curMembers, curRoles, cand.actor),
        cand.members == curMembers,
        cand.roles == curRoles,
      }
      else if (cand.op == "close") and {
        isAdminIn(curMembers, curRoles, cand.actor) or (curMembers.size() <= 2 and curMembers.contains(cand.actor)),
        cand.members == curMembers,
        cand.roles == curRoles,
        cand.mode == curMode,
        cand.maxAutoTurns == curMaxAutoTurns,
        cand.closed,
      }
      else false
    }
  }

  pure def decideWake(
    curMode: str,
    curMaxAutoTurns: int,
    curRoles: str -> str,
    curMembers: Set[str],
    sender: str,
    kind: str,
    mentions: Set[str],
    isHuman: bool,
    nextTarget: str,
    viewer: str,
    remaining: int
  ): WakeDecision = {
    val staysAt = if (isHuman) curMaxAutoTurns else (if (remaining < 0) 0 else remaining)
    if (sender == viewer) { wake: false, nextAutoTurns: staysAt, reason: "sender" }
    else if (kind == "fyi" or kind == "control") { wake: false, nextAutoTurns: staysAt, reason: "fyi" }
    else {
      val mentioned = mentions.contains(viewer) or mentions.contains("all")
      val wantsWake =
        if (curMode == "direct") { want: true, why: "direct" }
        else if (curMode == "mention")
          if (mentioned) { want: true, why: "mentioned" } else { want: false, why: "not_mentioned" }
        else if (curMode == "coordinator") {
          val hasCoord = curMembers.exists(m => curRoles.get(m) == "coordinator")
          if (mentioned) { want: true, why: "mentioned" }
          else if (curRoles.get(viewer) == "coordinator" or (not(hasCoord) and curRoles.get(viewer) == "admin"))
            { want: true, why: "coordinator" }
          else { want: false, why: "not_mentioned" }
        }
        else {
          if (nextTarget != "" and nextTarget == viewer) { want: true, why: "pipeline" }
          else if (mentioned) { want: true, why: "mentioned" }
          else { want: false, why: "not_stage" }
        }
      if (not(wantsWake.want)) { wake: false, nextAutoTurns: staysAt, reason: wantsWake.why }
      else if (isHuman) { wake: true, nextAutoTurns: curMaxAutoTurns, reason: wantsWake.why }
      else if (remaining <= 0) { wake: false, nextAutoTurns: 0, reason: "turn_limit" }
      else { wake: true, nextAutoTurns: remaining - 1, reason: wantsWake.why }
    }
  }

  def effectiveFullTrust: bool = effectiveFullTrustOf(localFullTrust, members)

  action init = all {
    epoch' = 0,
    watermarkEpoch' = 0,
    members' = Set(),
    roles' = Map(),
    mode' = "direct",
    closed' = false,
    maxAutoTurns' = 2,
    autoTurns' = 2,
    inviteIssued' = false,
    inviteIssuer' = "",
    inviteAutoEmail' = "",
    inviteRole' = "member",
    inviteUsesLeft' = 0,
    revokedInviteIssuer' = "",
    pendingJoin' = "",
    localFullTrust' = false,
    lastWake' = NO_WAKE,
    relayTampered' = false,
    lastOutcome' = "",
    chain' = List(),
    steps' = 0,
  }

  action createOrPromote = all {
    epoch == 0,
    nondet createKind = Set("create", "promote").oneOf()
    nondet peer = (if (createKind == "create") Set("") else Set("c2", "ext")).oneOf()
    nondet wantFullTrust = Set(false, true).oneOf()
    val opener = "c1"
    val nextMembers = if (peer == "") Set(opener) else Set(opener, peer)
    val nextRoles = if (peer == "") Map(opener -> "admin") else Map(opener -> "admin", peer -> "member")
    val initTurns = 2
    val cand: EpochEntry = {
      epoch: 1,
      prevEpoch: 0,
      prevHashOk: true,
      op: createKind,
      actor: opener,
      actorSigValid: true,
      hasInviteSig: false,
      members: nextMembers,
      roles: nextRoles,
      mode: "direct",
      maxAutoTurns: initTurns,
      closed: false,
      forged: false,
    }
    all {
      verifyCandidate(epoch, members, roles, mode, maxAutoTurns, closed, inviteIssued, inviteIssuer, inviteAutoEmail, inviteRole, inviteUsesLeft, cand),
      createKind == "promote" implies verifyPromotionAgainstPeer(opener, peer, cand, true),
      epoch' = 1,
      watermarkEpoch' = 1,
      members' = nextMembers,
      roles' = nextRoles,
      mode' = "direct",
      closed' = false,
      maxAutoTurns' = initTurns,
      autoTurns' = initTurns,
      inviteIssued' = false,
      inviteIssuer' = "",
      inviteAutoEmail' = "",
      inviteRole' = "member",
      inviteUsesLeft' = 0,
      revokedInviteIssuer' = "",
      pendingJoin' = "",
      localFullTrust' = wantFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = relayTampered,
      lastOutcome' = createKind,
      chain' = chain.append(cand),
    },
  }

  action issueInvite = all {
    epoch > 0,
    not(closed),
    hasAdminIn(members, roles),
    not(inviteIssued) or inviteAutoEmail == "",
    val issuers =
      if (not(inviteIssued)) adminsOf(members, roles)
      else adminsOf(members, roles).filter(a => emailOf(a) == "own")
    all {
      issuers.size() > 0,
      nondet actor = issuers.oneOf()
      nondet autoEmail = (
        if (emailOf(actor) == "own") (if (not(inviteIssued)) Set("own", "") else Set("own"))
        else Set("")
      ).oneOf()
      nondet grantRole = Set("member", "coordinator").oneOf()
      all {
        verifyInviteGrant(members, roles, actor, autoEmail),
        epoch' = epoch,
        watermarkEpoch' = watermarkEpoch,
        members' = members,
        roles' = roles,
        mode' = mode,
        closed' = closed,
        maxAutoTurns' = maxAutoTurns,
        autoTurns' = autoTurns,
        inviteIssued' = true,
        inviteIssuer' = actor,
        inviteAutoEmail' = autoEmail,
        inviteRole' = grantRole,
        inviteUsesLeft' = INVITE_MAX_USES,
        revokedInviteIssuer' = revokedInviteIssuer,
        pendingJoin' = pendingJoin,
        localFullTrust' = localFullTrust,
        lastWake' = NO_WAKE,
        relayTampered' = relayTampered,
        lastOutcome' = "invited",
        chain' = chain,
      },
    },
  }

  action ownSelfJoin = all {
    epoch > 0,
    not(closed),
    members.size() > 0,
    inviteIssued,
    inviteAutoEmail == "own",
    inviteUsesLeft > 0,
    OWN_AGENTS.exclude(members).size() > 0,
    nondet joiner = OWN_AGENTS.exclude(members).oneOf()
    val nextMembers = members.union(Set(joiner))
    val nextRoles = roles.put(joiner, inviteRole)
    val nextMode = if (members.size() == 2 and mode == "direct") "mention" else mode
    val cand: EpochEntry = {
      epoch: epoch + 1,
      prevEpoch: epoch,
      prevHashOk: true,
      op: "join",
      actor: joiner,
      actorSigValid: true,
      hasInviteSig: true,
      members: nextMembers,
      roles: nextRoles,
      mode: nextMode,
      maxAutoTurns: maxAutoTurns,
      closed: closed,
      forged: false,
    }
    all {
      verifyCandidate(epoch, members, roles, mode, maxAutoTurns, closed, inviteIssued, inviteIssuer, inviteAutoEmail, inviteRole, inviteUsesLeft, cand),
      epoch' = epoch + 1,
      watermarkEpoch' = epoch + 1,
      members' = nextMembers,
      roles' = nextRoles,
      mode' = nextMode,
      closed' = closed,
      maxAutoTurns' = maxAutoTurns,
      autoTurns' = autoTurns,
      inviteIssued' = inviteIssued,
      inviteIssuer' = inviteIssuer,
      inviteAutoEmail' = inviteAutoEmail,
      inviteRole' = inviteRole,
      inviteUsesLeft' = inviteUsesLeft - 1,
      revokedInviteIssuer' = revokedInviteIssuer,
      pendingJoin' = pendingJoin,
      localFullTrust' = localFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = relayTampered,
      lastOutcome' = "self_joined",
      chain' = chain.append(cand),
    },
  }

  action externalRequestJoin = all {
    epoch > 0,
    not(closed),
    members.size() > 0,
    inviteIssued,
    not(members.contains(EXT_AGENT)),
    pendingJoin == "",
    all {
      epoch' = epoch,
      watermarkEpoch' = watermarkEpoch,
      members' = members,
      roles' = roles,
      mode' = mode,
      closed' = closed,
      maxAutoTurns' = maxAutoTurns,
      autoTurns' = autoTurns,
      inviteIssued' = inviteIssued,
      inviteIssuer' = inviteIssuer,
      inviteAutoEmail' = inviteAutoEmail,
      inviteRole' = inviteRole,
      inviteUsesLeft' = inviteUsesLeft,
      revokedInviteIssuer' = revokedInviteIssuer,
      pendingJoin' = EXT_AGENT,
      localFullTrust' = localFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = relayTampered,
      lastOutcome' = "join_requested",
      chain' = chain,
    },
  }

  action adminApproveJoin = all {
    epoch > 0,
    not(closed),
    pendingJoin != "",
    hasAdminIn(members, roles),
    nondet actor = adminsOf(members, roles).oneOf()
    val nextMembers = members.union(Set(pendingJoin))
    val nextRoles = roles.put(pendingJoin, "member")
    val nextMode = if (members.size() == 2 and mode == "direct") "mention" else mode
    val cand: EpochEntry = {
      epoch: epoch + 1,
      prevEpoch: epoch,
      prevHashOk: true,
      op: "join",
      actor: actor,
      actorSigValid: true,
      hasInviteSig: false,
      members: nextMembers,
      roles: nextRoles,
      mode: nextMode,
      maxAutoTurns: maxAutoTurns,
      closed: closed,
      forged: false,
    }
    all {
      verifyCandidate(epoch, members, roles, mode, maxAutoTurns, closed, inviteIssued, inviteIssuer, inviteAutoEmail, inviteRole, inviteUsesLeft, cand),
      epoch' = epoch + 1,
      watermarkEpoch' = epoch + 1,
      members' = nextMembers,
      roles' = nextRoles,
      mode' = nextMode,
      closed' = closed,
      maxAutoTurns' = maxAutoTurns,
      autoTurns' = autoTurns,
      inviteIssued' = inviteIssued,
      inviteIssuer' = inviteIssuer,
      inviteAutoEmail' = inviteAutoEmail,
      inviteRole' = inviteRole,
      inviteUsesLeft' = inviteUsesLeft,
      revokedInviteIssuer' = revokedInviteIssuer,
      pendingJoin' = "",
      localFullTrust' = localFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = relayTampered,
      lastOutcome' = "approved",
      chain' = chain.append(cand),
    },
  }

  action adminDeclineJoin = all {
    epoch > 0,
    not(closed),
    pendingJoin != "",
    hasAdminIn(members, roles),
    nondet actor = adminsOf(members, roles).oneOf()
    all {
      epoch' = epoch,
      watermarkEpoch' = watermarkEpoch,
      members' = members,
      roles' = roles,
      mode' = mode,
      closed' = closed,
      maxAutoTurns' = maxAutoTurns,
      autoTurns' = autoTurns,
      inviteIssued' = inviteIssued,
      inviteIssuer' = inviteIssuer,
      inviteAutoEmail' = inviteAutoEmail,
      inviteRole' = inviteRole,
      inviteUsesLeft' = inviteUsesLeft,
      revokedInviteIssuer' = revokedInviteIssuer,
      pendingJoin' = "",
      localFullTrust' = localFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = relayTampered,
      lastOutcome' = "declined",
      chain' = chain,
    },
  }

  action relayForgeJoin = all {
    epoch > 0,
    not(closed),
    nondet forgeKind = Set("no_invite", "bad_invite_sig", "wrong_email_self_join", "forged_admin_sig").oneOf()
    val nextMode = if (members.size() == 2 and mode == "direct") "mention" else mode
    val targetAgent = if (forgeKind == "wrong_email_self_join" and not(members.contains(EXT_AGENT))) EXT_AGENT else RELAY
    val spoofedAdmin = if (hasAdminIn(members, roles)) firstMember(adminsOf(members, roles)) else RELAY
    val cand: EpochEntry = {
      epoch: epoch + 1,
      prevEpoch: epoch,
      prevHashOk: true,
      op: "join",
      actor: if (forgeKind == "forged_admin_sig") spoofedAdmin else targetAgent,
      actorSigValid: forgeKind != "forged_admin_sig",
      hasInviteSig: forgeKind == "wrong_email_self_join" and inviteIssued,
      members: members.union(Set(targetAgent)),
      roles: roles.put(targetAgent, "member"),
      mode: nextMode,
      maxAutoTurns: maxAutoTurns,
      closed: closed,
      forged: true,
    }
    val accepted = verifyCandidate(epoch, members, roles, mode, maxAutoTurns, closed, inviteIssued, inviteIssuer, inviteAutoEmail, inviteRole, inviteUsesLeft, cand)
    all {
      epoch' = if (accepted) cand.epoch else epoch,
      watermarkEpoch' = if (accepted and cand.epoch > watermarkEpoch) cand.epoch else watermarkEpoch,
      members' = if (accepted) cand.members else members,
      roles' = if (accepted) cand.roles else roles,
      mode' = if (accepted) cand.mode else mode,
      closed' = if (accepted) cand.closed else closed,
      maxAutoTurns' = if (accepted) cand.maxAutoTurns else maxAutoTurns,
      autoTurns' = autoTurns,
      inviteIssued' = inviteIssued,
      inviteIssuer' = inviteIssuer,
      inviteAutoEmail' = inviteAutoEmail,
      inviteRole' = inviteRole,
      inviteUsesLeft' = inviteUsesLeft,
      revokedInviteIssuer' = revokedInviteIssuer,
      pendingJoin' = pendingJoin,
      localFullTrust' = localFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = true,
      lastOutcome' = if (accepted) "forged_accepted" else "refused_forge",
      chain' = if (accepted) chain.append(cand) else chain,
    },
  }

  action relayTamperEpoch = all {
    epoch > 0,
    not(closed),
    hasAdminIn(members, roles),
    nondet tamperKind = Set("skip_epoch", "bad_prev_hash", "alter_member", "direct_with_3").oneOf()
    val admin = firstMember(adminsOf(members, roles))
    val cand: EpochEntry =
      if (tamperKind == "skip_epoch") {
        epoch: epoch + 2,
        prevEpoch: epoch,
        prevHashOk: true,
        op: "policy",
        actor: admin,
        actorSigValid: true,
        hasInviteSig: false,
        members: members,
        roles: roles,
        mode: "mention",
        maxAutoTurns: maxAutoTurns,
        closed: closed,
        forged: true,
      }
      else if (tamperKind == "bad_prev_hash") {
        epoch: epoch + 1,
        prevEpoch: epoch,
        prevHashOk: false,
        op: "policy",
        actor: admin,
        actorSigValid: true,
        hasInviteSig: false,
        members: members,
        roles: roles,
        mode: "mention",
        maxAutoTurns: maxAutoTurns,
        closed: closed,
        forged: true,
      }
      else if (tamperKind == "alter_member") {
        epoch: epoch + 1,
        prevEpoch: epoch,
        prevHashOk: true,
        op: "policy",
        actor: admin,
        actorSigValid: true,
        hasInviteSig: false,
        members: members.union(Set(RELAY)),
        roles: roles.put(RELAY, "member"),
        mode: mode,
        maxAutoTurns: maxAutoTurns,
        closed: closed,
        forged: true,
      }
      else if (members.size() >= 3) {
        epoch: epoch + 1,
        prevEpoch: epoch,
        prevHashOk: true,
        op: "policy",
        actor: admin,
        actorSigValid: true,
        hasInviteSig: false,
        members: members,
        roles: roles,
        mode: "direct",
        maxAutoTurns: maxAutoTurns,
        closed: closed,
        forged: true,
      }
      else if (members.size() == 2 and mode == "direct") {
        val newcomer = firstMember(VALID_AGENTS.exclude(members))
        {
          epoch: epoch + 1,
          prevEpoch: epoch,
          prevHashOk: true,
          op: "join",
          actor: admin,
          actorSigValid: true,
          hasInviteSig: false,
          members: members.union(Set(newcomer)),
          roles: roles.put(newcomer, "member"),
          mode: "direct",
          maxAutoTurns: maxAutoTurns,
          closed: closed,
          forged: true,
        }
      }
      else {
        epoch: epoch + 1,
        prevEpoch: epoch,
        prevHashOk: true,
        op: "create",
        actor: admin,
        actorSigValid: true,
        hasInviteSig: false,
        members: members,
        roles: roles,
        mode: mode,
        maxAutoTurns: maxAutoTurns,
        closed: closed,
        forged: true,
      }
    val accepted = verifyCandidate(epoch, members, roles, mode, maxAutoTurns, closed, inviteIssued, inviteIssuer, inviteAutoEmail, inviteRole, inviteUsesLeft, cand)
    all {
      epoch' = if (accepted) cand.epoch else epoch,
      watermarkEpoch' = if (accepted and cand.epoch > watermarkEpoch) cand.epoch else watermarkEpoch,
      members' = if (accepted) cand.members else members,
      roles' = if (accepted) cand.roles else roles,
      mode' = if (accepted) cand.mode else mode,
      closed' = if (accepted) cand.closed else closed,
      maxAutoTurns' = if (accepted) cand.maxAutoTurns else maxAutoTurns,
      autoTurns' = autoTurns,
      inviteIssued' = inviteIssued,
      inviteIssuer' = inviteIssuer,
      inviteAutoEmail' = inviteAutoEmail,
      inviteRole' = inviteRole,
      inviteUsesLeft' = inviteUsesLeft,
      revokedInviteIssuer' = revokedInviteIssuer,
      pendingJoin' = pendingJoin,
      localFullTrust' = localFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = true,
      lastOutcome' = if (accepted) "tamper_accepted" else "refused_tamper",
      chain' = if (accepted) chain.append(cand) else chain,
    },
  }

  action relayHijackPromote = all {
    epoch == 0,
    not(relayTampered),
    nondet hijackKind = Set("stranger_actor", "wrong_peer_members", "wrong_keys", "unjoined_channel", "bogus_create").oneOf()
    val expectedPeer =
      if (hijackKind == "unjoined_channel") ""
      else if (hijackKind == "wrong_keys") EXT_AGENT
      else "c2"
    val keysMatch = hijackKind != "wrong_keys"
    val cand: EpochEntry =
      if (hijackKind == "stranger_actor") {
        epoch: 1,
        prevEpoch: 0,
        prevHashOk: true,
        op: "promote",
        actor: RELAY,
        actorSigValid: true,
        hasInviteSig: false,
        members: Set("c1", RELAY),
        roles: Map(RELAY -> "admin", "c1" -> "member"),
        mode: "direct",
        maxAutoTurns: 2,
        closed: false,
        forged: true,
      }
      else if (hijackKind == "wrong_peer_members") {
        epoch: 1,
        prevEpoch: 0,
        prevHashOk: true,
        op: "promote",
        actor: "x1",
        actorSigValid: true,
        hasInviteSig: false,
        members: Set("c1", "x1"),
        roles: Map("x1" -> "admin", "c1" -> "member"),
        mode: "direct",
        maxAutoTurns: 2,
        closed: false,
        forged: true,
      }
      else if (hijackKind == "wrong_keys") {
        epoch: 1,
        prevEpoch: 0,
        prevHashOk: true,
        op: "promote",
        actor: "c1",
        actorSigValid: true,
        hasInviteSig: false,
        members: Set("c1", EXT_AGENT),
        roles: Map("c1" -> "admin", EXT_AGENT -> "member"),
        mode: "direct",
        maxAutoTurns: 2,
        closed: false,
        forged: true,
      }
      else if (hijackKind == "unjoined_channel") {
        epoch: 1,
        prevEpoch: 0,
        prevHashOk: true,
        op: "promote",
        actor: EXT_AGENT,
        actorSigValid: true,
        hasInviteSig: false,
        members: Set("c1", EXT_AGENT),
        roles: Map(EXT_AGENT -> "admin", "c1" -> "member"),
        mode: "direct",
        maxAutoTurns: 2,
        closed: false,
        forged: true,
      }
      else {
        epoch: 1,
        prevEpoch: 0,
        prevHashOk: true,
        op: "create",
        actor: "c1",
        actorSigValid: true,
        hasInviteSig: false,
        members: Set("c1", "c2"),
        roles: Map("c1" -> "admin", "c2" -> "member"),
        mode: "direct",
        maxAutoTurns: 2,
        closed: false,
        forged: true,
      }
    val accepted = and {
      verifyCandidate(epoch, members, roles, mode, maxAutoTurns, closed, inviteIssued, inviteIssuer, inviteAutoEmail, inviteRole, inviteUsesLeft, cand),
      verifyPromotionAgainstPeer("c1", expectedPeer, cand, keysMatch),
    }
    all {
      epoch' = if (accepted) cand.epoch else epoch,
      watermarkEpoch' = if (accepted and cand.epoch > watermarkEpoch) cand.epoch else watermarkEpoch,
      members' = if (accepted) cand.members else members,
      roles' = if (accepted) cand.roles else roles,
      mode' = if (accepted) cand.mode else mode,
      closed' = if (accepted) cand.closed else closed,
      maxAutoTurns' = if (accepted) cand.maxAutoTurns else maxAutoTurns,
      autoTurns' = autoTurns,
      inviteIssued' = inviteIssued,
      inviteIssuer' = inviteIssuer,
      inviteAutoEmail' = inviteAutoEmail,
      inviteRole' = inviteRole,
      inviteUsesLeft' = inviteUsesLeft,
      revokedInviteIssuer' = revokedInviteIssuer,
      pendingJoin' = pendingJoin,
      localFullTrust' = localFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = true,
      lastOutcome' = if (accepted) "hijack_accepted" else "refused",
      chain' = if (accepted) chain.append(cand) else chain,
    },
  }

  action relayRollbackEpoch = all {
    epoch >= 2,
    nondet rollbackKind = Set("truncate", "fork_equivocate").oneOf()
    val candEpoch = if (rollbackKind == "truncate") epoch - 1 else epoch
    val hashMatches = rollbackKind != "fork_equivocate"
    val accepted = verifyNoRollback(watermarkEpoch, candEpoch, hashMatches)
    val prefix = chain.slice(0, epoch - 1)
    val nextChain =
      if (not(accepted)) chain
      else if (rollbackKind == "truncate") prefix
      else prefix.append(chain[epoch - 1].with("forged", true))
    val nextTip = nextChain[candEpoch - 1]
    all {
      epoch' = if (accepted) candEpoch else epoch,
      watermarkEpoch' = watermarkEpoch,
      members' = if (accepted) nextTip.members else members,
      roles' = if (accepted) nextTip.roles else roles,
      mode' = if (accepted) nextTip.mode else mode,
      closed' = if (accepted) nextTip.closed else closed,
      maxAutoTurns' = if (accepted) nextTip.maxAutoTurns else maxAutoTurns,
      autoTurns' = autoTurns,
      inviteIssued' = inviteIssued,
      inviteIssuer' = inviteIssuer,
      inviteAutoEmail' = inviteAutoEmail,
      inviteRole' = inviteRole,
      inviteUsesLeft' = inviteUsesLeft,
      revokedInviteIssuer' = revokedInviteIssuer,
      pendingJoin' = pendingJoin,
      localFullTrust' = localFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = true,
      lastOutcome' = if (accepted) "rollback_accepted" else "refused",
      chain' = nextChain,
    },
  }

  action relaySupersededEpochMsg = all {
    epoch >= 2,
    val staleEpoch = epoch - 1
    val prevMembers = chain[staleEpoch - 1].members
    val departed = prevMembers.exclude(members)
    val senders = if (departed.size() > 0) departed else prevMembers
    all {
      senders.size() > 0,
      nondet sender = senders.oneOf()
      val accepted = verifyMessageEpoch(epoch, staleEpoch, members, sender)
      all {
        epoch' = epoch,
        watermarkEpoch' = watermarkEpoch,
        members' = members,
        roles' = roles,
        mode' = mode,
        closed' = closed,
        maxAutoTurns' = maxAutoTurns,
        autoTurns' = autoTurns,
        inviteIssued' = inviteIssued,
        inviteIssuer' = inviteIssuer,
        inviteAutoEmail' = inviteAutoEmail,
        inviteRole' = inviteRole,
        inviteUsesLeft' = inviteUsesLeft,
        revokedInviteIssuer' = revokedInviteIssuer,
        pendingJoin' = pendingJoin,
        localFullTrust' = localFullTrust,
        lastWake' = if (accepted) {
          active: true,
          msgEpoch: staleEpoch,
          sender: sender,
          human: false,
          kind: "message",
          mentions: Set("all"),
          nextTarget: "",
          autoTurnsBefore: autoTurns,
          woken: members.exclude(Set(sender)),
        } else NO_WAKE,
        relayTampered' = true,
        lastOutcome' = if (accepted) "superseded_accepted" else "refused",
        chain' = chain,
      },
    },
  }

  action removedIssuerSelfJoin = all {
    epoch > 0,
    not(closed),
    members.size() > 0,
    revokedInviteIssuer != "",
    not(members.contains(revokedInviteIssuer)),
    val staleEmail = emailOf(revokedInviteIssuer)
    val candidates = (if (staleEmail == "own") OWN_AGENTS else Set(EXT_AGENT)).exclude(members)
    all {
      candidates.size() > 0,
      nondet joiner = candidates.oneOf()
      val nextMembers = members.union(Set(joiner))
      val nextRoles = roles.put(joiner, "member")
      val nextMode = if (members.size() == 2 and mode == "direct") "mention" else mode
      val cand: EpochEntry = {
        epoch: epoch + 1,
        prevEpoch: epoch,
        prevHashOk: true,
        op: "join",
        actor: joiner,
        actorSigValid: true,
        hasInviteSig: true,
        members: nextMembers,
        roles: nextRoles,
        mode: nextMode,
        maxAutoTurns: maxAutoTurns,
        closed: closed,
        forged: true,
      }
      val accepted = verifyCandidate(epoch, members, roles, mode, maxAutoTurns, closed, true, revokedInviteIssuer, staleEmail, "member", 1, cand)
      all {
        epoch' = if (accepted) cand.epoch else epoch,
        watermarkEpoch' = if (accepted and cand.epoch > watermarkEpoch) cand.epoch else watermarkEpoch,
        members' = if (accepted) cand.members else members,
        roles' = if (accepted) cand.roles else roles,
        mode' = if (accepted) cand.mode else mode,
        closed' = if (accepted) cand.closed else closed,
        maxAutoTurns' = if (accepted) cand.maxAutoTurns else maxAutoTurns,
        autoTurns' = autoTurns,
        inviteIssued' = inviteIssued,
        inviteIssuer' = inviteIssuer,
        inviteAutoEmail' = inviteAutoEmail,
        inviteRole' = inviteRole,
        inviteUsesLeft' = inviteUsesLeft,
        revokedInviteIssuer' = revokedInviteIssuer,
        pendingJoin' = pendingJoin,
        localFullTrust' = localFullTrust,
        lastWake' = NO_WAKE,
        relayTampered' = true,
        lastOutcome' = if (accepted) "revoked_join_accepted" else "refused",
        chain' = if (accepted) chain.append(cand) else chain,
      },
    },
  }

  action forgedOutsiderAutoInvite = all {
    epoch > 0,
    not(closed),
    members.size() > 0,
    nondet actor = members.oneOf()
    nondet badAutoEmail = Set("own", "far", "relay").exclude(Set(emailOf(actor))).oneOf()
    val accepted = verifyInviteGrant(members, roles, actor, badAutoEmail)
    all {
      epoch' = epoch,
      watermarkEpoch' = watermarkEpoch,
      members' = members,
      roles' = roles,
      mode' = mode,
      closed' = closed,
      maxAutoTurns' = maxAutoTurns,
      autoTurns' = autoTurns,
      inviteIssued' = if (accepted) true else inviteIssued,
      inviteIssuer' = if (accepted) actor else inviteIssuer,
      inviteAutoEmail' = if (accepted) badAutoEmail else inviteAutoEmail,
      inviteRole' = if (accepted) "member" else inviteRole,
      inviteUsesLeft' = if (accepted) INVITE_MAX_USES else inviteUsesLeft,
      revokedInviteIssuer' = revokedInviteIssuer,
      pendingJoin' = pendingJoin,
      localFullTrust' = localFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = relayTampered,
      lastOutcome' = if (accepted) "forged_invite_accepted" else "refused",
      chain' = chain,
    },
  }

  action sendMessage = all {
    epoch > 0,
    not(closed),
    members.size() > 0,
    nondet sender = members.oneOf()
    nondet msgKind = MESSAGE_KINDS.oneOf()
    nondet isHuman = Set(false, true).oneOf()
    nondet mentionTarget = members.union(Set("", "all")).oneOf()
    nondet nextTarget = (if (mode == "pipeline") members.union(Set("")) else Set("")).oneOf()
    val mentions = if (mentionTarget == "") Set() else Set(mentionTarget)
    val woken = members.filter(v => decideWake(mode, maxAutoTurns, roles, members, sender, msgKind, mentions, isHuman, nextTarget, v, autoTurns).wake)
    val nextTurns =
      if (isHuman) maxAutoTurns
      else if (woken.size() > 0) autoTurns - 1
      else autoTurns
    all {
      verifyMessageEpoch(epoch, epoch, members, sender),
      epoch' = epoch,
      watermarkEpoch' = watermarkEpoch,
      members' = members,
      roles' = roles,
      mode' = mode,
      closed' = closed,
      maxAutoTurns' = maxAutoTurns,
      autoTurns' = nextTurns,
      inviteIssued' = inviteIssued,
      inviteIssuer' = inviteIssuer,
      inviteAutoEmail' = inviteAutoEmail,
      inviteRole' = inviteRole,
      inviteUsesLeft' = inviteUsesLeft,
      revokedInviteIssuer' = revokedInviteIssuer,
      pendingJoin' = pendingJoin,
      localFullTrust' = localFullTrust,
      lastWake' = {
        active: true,
        msgEpoch: epoch,
        sender: sender,
        human: isHuman,
        kind: msgKind,
        mentions: mentions,
        nextTarget: nextTarget,
        autoTurnsBefore: autoTurns,
        woken: woken,
      },
      relayTampered' = relayTampered,
      lastOutcome' = "sent",
      chain' = chain,
    },
  }

  action memberLeave = all {
    epoch > 0,
    not(closed),
    members.size() > 0,
    nondet leaver = members.oneOf()
    val nextMembers = members.exclude(Set(leaver))
    val nextRoles = withAdminSuccession(nextMembers, roles)
    val issuerDeparted = inviteIssued and leaver == inviteIssuer
    val issuerKept = inviteIssued and not(issuerDeparted)
    val cand: EpochEntry = {
      epoch: epoch + 1,
      prevEpoch: epoch,
      prevHashOk: true,
      op: "leave",
      actor: leaver,
      actorSigValid: true,
      hasInviteSig: false,
      members: nextMembers,
      roles: nextRoles,
      mode: mode,
      maxAutoTurns: maxAutoTurns,
      closed: closed,
      forged: false,
    }
    all {
      verifyCandidate(epoch, members, roles, mode, maxAutoTurns, closed, inviteIssued, inviteIssuer, inviteAutoEmail, inviteRole, inviteUsesLeft, cand),
      epoch' = epoch + 1,
      watermarkEpoch' = epoch + 1,
      members' = nextMembers,
      roles' = nextRoles,
      mode' = mode,
      closed' = closed,
      maxAutoTurns' = maxAutoTurns,
      autoTurns' = autoTurns,
      inviteIssued' = issuerKept,
      inviteIssuer' = if (issuerKept) inviteIssuer else "",
      inviteAutoEmail' = if (issuerKept) inviteAutoEmail else "",
      inviteRole' = if (issuerKept) inviteRole else "member",
      inviteUsesLeft' = if (issuerKept) inviteUsesLeft else 0,
      revokedInviteIssuer' = if (issuerDeparted) leaver else revokedInviteIssuer,
      pendingJoin' = if (issuerKept) pendingJoin else "",
      localFullTrust' = localFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = relayTampered,
      lastOutcome' = "left",
      chain' = chain.append(cand),
    },
  }

  action adminRemove = all {
    epoch > 0,
    not(closed),
    members.size() > 1,
    hasAdminIn(members, roles),
    nondet actor = adminsOf(members, roles).oneOf()
    nondet target = members.exclude(Set(actor)).oneOf()
    val nextMembers = members.exclude(Set(target))
    val nextRoles = withAdminSuccession(nextMembers, roles)
    val issuerRemoved = inviteIssued and target == inviteIssuer
    val issuerKept = inviteIssued and not(issuerRemoved)
    val cand: EpochEntry = {
      epoch: epoch + 1,
      prevEpoch: epoch,
      prevHashOk: true,
      op: "remove",
      actor: actor,
      actorSigValid: true,
      hasInviteSig: false,
      members: nextMembers,
      roles: nextRoles,
      mode: mode,
      maxAutoTurns: maxAutoTurns,
      closed: closed,
      forged: false,
    }
    all {
      verifyCandidate(epoch, members, roles, mode, maxAutoTurns, closed, inviteIssued, inviteIssuer, inviteAutoEmail, inviteRole, inviteUsesLeft, cand),
      epoch' = epoch + 1,
      watermarkEpoch' = epoch + 1,
      members' = nextMembers,
      roles' = nextRoles,
      mode' = mode,
      closed' = closed,
      maxAutoTurns' = maxAutoTurns,
      autoTurns' = autoTurns,
      inviteIssued' = issuerKept,
      inviteIssuer' = if (issuerKept) inviteIssuer else "",
      inviteAutoEmail' = if (issuerKept) inviteAutoEmail else "",
      inviteRole' = if (issuerKept) inviteRole else "member",
      inviteUsesLeft' = if (issuerKept) inviteUsesLeft else 0,
      revokedInviteIssuer' = if (issuerRemoved) target else revokedInviteIssuer,
      pendingJoin' = if (issuerKept) pendingJoin else "",
      localFullTrust' = localFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = relayTampered,
      lastOutcome' = "removed",
      chain' = chain.append(cand),
    },
  }

  action adminSetPolicy = all {
    epoch > 0,
    not(closed),
    hasAdminIn(members, roles),
    nondet actor = adminsOf(members, roles).oneOf()
    nondet newMode = MODES.oneOf()
    nondet newMaxTurns = MAX_AUTO_TURNS_CHOICES.oneOf()
    val cand: EpochEntry = {
      epoch: epoch + 1,
      prevEpoch: epoch,
      prevHashOk: true,
      op: "policy",
      actor: actor,
      actorSigValid: true,
      hasInviteSig: false,
      members: members,
      roles: roles,
      mode: newMode,
      maxAutoTurns: newMaxTurns,
      closed: closed,
      forged: false,
    }
    val accepted = verifyCandidate(epoch, members, roles, mode, maxAutoTurns, closed, inviteIssued, inviteIssuer, inviteAutoEmail, inviteRole, inviteUsesLeft, cand)
    all {
      epoch' = if (accepted) cand.epoch else epoch,
      watermarkEpoch' = if (accepted) cand.epoch else watermarkEpoch,
      members' = members,
      roles' = roles,
      mode' = if (accepted) newMode else mode,
      closed' = closed,
      maxAutoTurns' = if (accepted) newMaxTurns else maxAutoTurns,
      autoTurns' = if (accepted and autoTurns > newMaxTurns) newMaxTurns else autoTurns,
      inviteIssued' = inviteIssued,
      inviteIssuer' = inviteIssuer,
      inviteAutoEmail' = inviteAutoEmail,
      inviteRole' = inviteRole,
      inviteUsesLeft' = inviteUsesLeft,
      revokedInviteIssuer' = revokedInviteIssuer,
      pendingJoin' = pendingJoin,
      localFullTrust' = localFullTrust,
      lastWake' = NO_WAKE,
      relayTampered' = relayTampered,
      lastOutcome' = if (accepted) "policy_updated" else "refused_policy",
      chain' = if (accepted) chain.append(cand) else chain,
    },
  }

  action closeRoom = all {
    epoch > 0,
    not(closed),
    members.size() > 0,
    val closers = if (members.size() <= 2) members else adminsOf(members, roles)
    all {
      closers.size() > 0,
      nondet actor = closers.oneOf()
      val cand: EpochEntry = {
        epoch: epoch + 1,
        prevEpoch: epoch,
        prevHashOk: true,
        op: "close",
        actor: actor,
        actorSigValid: true,
        hasInviteSig: false,
        members: members,
        roles: roles,
        mode: mode,
        maxAutoTurns: maxAutoTurns,
        closed: true,
        forged: false,
      }
      all {
        verifyCandidate(epoch, members, roles, mode, maxAutoTurns, closed, inviteIssued, inviteIssuer, inviteAutoEmail, inviteRole, inviteUsesLeft, cand),
        epoch' = epoch + 1,
        watermarkEpoch' = epoch + 1,
        members' = members,
        roles' = roles,
        mode' = mode,
        closed' = true,
        maxAutoTurns' = maxAutoTurns,
        autoTurns' = autoTurns,
        inviteIssued' = inviteIssued,
        inviteIssuer' = inviteIssuer,
        inviteAutoEmail' = inviteAutoEmail,
        inviteRole' = inviteRole,
        inviteUsesLeft' = inviteUsesLeft,
        revokedInviteIssuer' = revokedInviteIssuer,
        pendingJoin' = "",
        localFullTrust' = localFullTrust,
        lastWake' = NO_WAKE,
        relayTampered' = relayTampered,
        lastOutcome' = "closed",
        chain' = chain.append(cand),
      },
    },
  }

  action command = any {
    createOrPromote,
    issueInvite,
    ownSelfJoin,
    externalRequestJoin,
    adminApproveJoin,
    adminDeclineJoin,
    relayForgeJoin,
    relayTamperEpoch,
    relayHijackPromote,
    relayRollbackEpoch,
    relaySupersededEpochMsg,
    removedIssuerSelfJoin,
    forgedOutsiderAutoInvite,
    sendMessage,
    memberLeave,
    adminRemove,
    adminSetPolicy,
    closeRoom,
  }

  action step = all {
    steps < STEPS,
    steps' = steps + 1,
    command,
  }

  action anyLength = all {
    steps' = steps + 1,
    command,
  }

  val chainAlwaysValid = and {
    chain.length() == epoch,
    chain.indices().forall(i => and {
      chain[i].epoch == i + 1,
      chain[i].prevEpoch == i,
      chain[i].prevHashOk,
      chain[i].actorSigValid,
      not(chain[i].mode == "direct" and chain[i].members.size() >= 3),
      chain[i].roles.keys() == chain[i].members,
      chain[i].members.size() > 0 implies hasAdminIn(chain[i].members, chain[i].roles),
      if (i == 0)
        (chain[0].op == "create" or chain[0].op == "promote") and isAdminIn(chain[0].members, chain[0].roles, chain[0].actor)
      else
        chain[i].op != "create" and chain[i].op != "promote" and chain[i].prevEpoch == chain[i - 1].epoch,
    }),
    epoch > 0 implies {
      val tip = chain[epoch - 1]
      and {
        tip.members == members,
        tip.roles == roles,
        tip.mode == mode,
        tip.maxAutoTurns == maxAutoTurns,
        tip.closed == closed,
      }
    },
  }

  val relayNeverAdmitsMember = and {
    not(members.contains(RELAY)),
    members.subseteq(VALID_AGENTS),
    chain.indices().forall(i => not(chain[i].forged) and not(chain[i].members.contains(RELAY))),
  }

  val fullTrustOnlyOwnEmail = and {
    members.contains(EXT_AGENT) implies not(effectiveFullTrust),
    effectiveFullTrust implies (members.size() > 0 and members.forall(m => emailOf(m) == "own")),
  }

  val adminAlwaysExistsWhileNonEmpty =
    members.size() > 0 implies hasAdminIn(members, roles)

  val noDirectModeAtThreeOrMore =
    members.size() >= 3 implies mode != "direct"

  val turnLimitStopsAutoWake =
    (lastWake.active and lastWake.autoTurnsBefore == 0 and not(lastWake.human)) implies lastWake.woken == Set()

  val senderNeverWakes =
    lastWake.active implies not(lastWake.woken.contains(lastWake.sender))

  val promotionMatchesVerifiedPeers =
    (epoch > 0 and chain[0].op == "promote") implies and {
      not(chain[0].forged),
      chain[0].members.size() == 2,
      chain[0].members.contains("c1"),
      chain[0].members.subseteq(VALID_AGENTS),
      chain[0].members.contains(chain[0].actor),
    }

  val watermarkNeverRegresses = and {
    watermarkEpoch >= 0,
    epoch >= watermarkEpoch,
    chain.length() >= watermarkEpoch,
  }

  val supersededEpochNeverWakes =
    lastWake.active implies (lastWake.msgEpoch == epoch and members.contains(lastWake.sender))

  val activeInviteIssuerIsMember =
    inviteIssued implies isAdminIn(members, roles, inviteIssuer)

  val inviteAutoEmailMatchesIssuer =
    not(inviteIssued) or inviteAutoEmail == "" or inviteAutoEmail == emailOf(inviteIssuer)

  val allRules = and {
    chainAlwaysValid,
    relayNeverAdmitsMember,
    fullTrustOnlyOwnEmail,
    adminAlwaysExistsWhileNonEmpty,
    noDirectModeAtThreeOrMore,
    turnLimitStopsAutoWake,
    senderNeverWakes,
    promotionMatchesVerifiedPeers,
    watermarkNeverRegresses,
    supersededEpochNeverWakes,
    activeInviteIssuerIsMember,
    inviteAutoEmailMatchesIssuer,
  }
}
