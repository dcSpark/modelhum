ghost predicate AdminPresent(c: Change) {
  |c.roster| == 0 || exists x <- c.roster.Keys :: c.roster[x] == Admin
}

lemma AdminSuccession(t: Trace, h: Chain, i: nat)
  requires Checked(t,h) && i < |h|
  ensures AdminPresent(h[i])
  decreases i
{
  var c := h[i];
  assert ValidChange(t,h[..i],c);
  if i == 0 {
    assert HasRole(c,c.actor,Admin);
  } else {
    var a := h[i-1];
    assert Last(h[..i]) == a;
    AdminSuccession(t,h,i-1);
    if c.action == Add {
      var x :| x in a.roster && a.roster[x] == Admin;
      assert x != c.subject && c.roster[x] == Admin;
    }
    if (c.action == Remove || c.action == Leave) && |c.roster| > 0 {
      assert Removal(a,c);
      if exists x <- c.roster.Keys :: a.roster[x] == Admin {
        var x :| x in c.roster && a.roster[x] == Admin;
        assert c.roster[x] == Admin;
      }
    }
  }
}

lemma NoRollbackAtWake(t: Trace, i: nat, j: nat)
  requires Run(t) && i < j < |t| && t[i].Adopt? && t[j].Notify?
  requires t[i].p == t[j].side.self && |t[i].history| > 0 && |t[j].localView| > 0
  requires Last(t[i].history).room == Last(t[j].localView).room
  ensures t[i].history <= t[j].localView
  ensures |t[j].post.view| == |t[j].localView|
  ensures SameEpoch(t[j].post,t[j].localView)
  ensures t[j].side in Last(t[j].post.view).roster && t[j].post.writer in Last(t[j].post.view).roster
  ensures |t[j].post.view| <= |t[i].history| ==> SameEpoch(t[j].post,t[i].history)
{
  AtStep(t,j);
  var h := t[j].localView;
  assert Current(t[..j],t[i].p,h);
  assert t[..j][i] == t[i];
  assert t[i].history <= h;
  var n := |t[j].post.view|;
  if n <= |t[i].history| {
    assert t[i].history[n-1] == h[n-1];
  }
}

lemma ClosingTime(t: Trace, h: Chain, i: nat, j: nat)
  requires Checked(t,h) && i <= j < |h|
  requires h[i].action == Close
  requires forall k: nat :: i < k <= j ==> h[k].action != Close
  ensures h[j].closes == h[i].closes && h[i].closes.AtTime?
  decreases j-i
{
  assert ValidChange(t,h[..j],h[j]);
  if j > i {
    ClosingTime(t,h,i,j-1);
    assert h[j].action != Close;
    assert Last(h[..j]) == h[j-1];
  }
}

lemma NoLateBroadcast(t: Trace, index: nat, k: nat)
  requires Run(t) && index < |t| && t[index].Broadcast?
  requires k < |t[index].post.view| && t[index].post.view[k].action == Close
  requires forall j: nat :: k < j < |t[index].post.view| ==> t[index].post.view[j].action != Close
  ensures t[index].post.view[k].closes.AtTime?
  ensures (t[index].post.checkedAt as real) < t[index].post.view[k].closes.at
{
  AtStep(t,index);
  var h := t[index].post.view;
  ClosingTime(t[..index],h,k,|h|-1);
}

lemma ApprovalOnce(t: Trace, i: nat, j: nat)
  requires Run(t) && i < j < |t| && t[i].Publish? && t[j].Publish?
  ensures t[i].approval.req.ticket != t[j].approval.req.ticket
{
  AtStep(t,i);
  AtStep(t,j);
  var a := t[i].approval;
  var b := t[j].approval;
  var x := Origin(t[..i],PinBeforeSend(a));
  var y := Origin(t[..j],PinBeforeSend(b));
  assert t[x] == PinBeforeSend(a) && t[y] == PinBeforeSend(b);
  if x == y {
    assert t[..j][i] == Publish(b);
    assert Publish(b) in t[..j];
  } else if x < y {
    AtStep(t,y);
    assert t[..y][x] == PinBeforeSend(a);
    assert PinBeforeSend(a) in t[..y];
    assert !Used(t[..y],b.req.ticket);
  } else {
    AtStep(t,x);
    assert t[..x][y] == PinBeforeSend(b);
    assert PinBeforeSend(b) in t[..x];
    assert !Used(t[..x],a.req.ticket);
  }
}

lemma NoRelayAuthority(t: Trace, i: nat)
  requires Run(t) && i < |t| && t[i].Launch?
  ensures Send(t[i].letter) in t[..i]
  ensures exists j: nat :: j < i && PairEvidence(t[j],t[i].letter.dest,t[i].letter.from) && (t[j].Compare? || t[j].PinBeforeSend? || t[j].Finish?)
{
  AtStep(t,i);
  var m := t[i].letter;
  TrustOrigin(t[..i],m.dest,m.from);
  var j: nat :| j < i && PairEvidence(t[..i][j],m.dest,m.from);
  assert t[j] == t[..i][j];
}

lemma AddressPolicy(asked: Address, depth: nat, offered: Address, signed: bool,
                    writer: bool, known: bool, currentTime: bool, blocked: bool, occupied: bool,
                    left: bool, first: bool)
  requires MayPlace(Reaches(asked,depth,offered),signed,writer,known,currentTime,blocked,occupied,left,first)
  ensures signed && writer && asked.account == offered.account
  ensures depth == 3 ==> offered == asked
  ensures known ==> currentTime && !blocked
  ensures !known ==> first
  ensures occupied ==> left
{
}
