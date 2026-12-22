// One invitation, three sessions of one agent. rooms.qnt checks signed grants.
// Here the same valid grant covers both joins. A --pair line has no grant.
module invitations {
  pure val JOINERS = Set("c2", "c3")
  var pair: bool
  var holders: List[str]
  var pending: str
  var delivered: bool
  // The sessions entitled to a seat from successful pastes, independent of local storage.
  var confirmed: Set[str]
  var answer: str

  action init = all {
    nondet singleUse = Set(true, false).oneOf()
    pair' = singleUse,
    holders' = List("c1"),
    pending' = "",
    delivered' = false,
    confirmed' = Set("c1"),
    answer' = "created",
  }

  // The attempt stopped after reserving the join. The relay may have its message.
  action interrupt = all {
    pair,
    holders.length() == 1,
    pending == "",
    nondet s = JOINERS.oneOf()
    nondet sent = Set(true, false).oneOf()
    all {
      pair' = pair,
      holders' = holders,
      pending' = s,
      delivered' = sent,
      confirmed' = confirmed,
      answer' = if (sent) "lostReceipt" else "lostRequest",
    },
  }

  action paste = {
    nondet s = JOINERS.oneOf()
    val occupied = pair and holders.length() == 2
    val already = holders.indices().exists(i => holders[i] == s)
    all {
      pair' = pair,
      pending' = "",
      delivered' = false,
      holders' = if (already or occupied) holders else holders.append(s),
      confirmed' = if (pair and confirmed.size() == 2) confirmed else confirmed.union(Set(s)),
      answer' = if (already) "already"
        else if (occupied) "choose"
        else if (pending != "" and pending != s) (if (delivered) "recoveredReceipt" else "recoveredRequest")
        else if (holders.length() == 2) "third"
        else "connected",
    }
  }

  action step = any { interrupt, paste }

  val allRules = and {
    holders[0] == "c1",
    holders.length() == confirmed.size(),
    holders.indices().map(i => holders[i]) == confirmed,
    pending == "" or (pair and holders.length() == 1),
  }
}
