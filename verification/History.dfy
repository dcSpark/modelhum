// The sent map projects onto channels to the same signing key.
// A relay can supply any listing, including a subset of yesterday's.
// A local id is unique for a signed sender only under the entropy assumption.
// A collision suppresses more messages. It cannot release a deleted id.
datatype HistoryFile = Corrupt | HistoryFile(hidden: set<nat>)
datatype Viewer = Viewer(marked: bool, harness: bool, json: bool, terminal: bool)
datatype LocalView = LocalView(generation: nat, file: HistoryFile, mine: map<End,set<nat>>)
datatype HistoryAction =
    HideIds(who: Viewer, generation: nat, ids: set<nat>)
  | SendHere(owner: End, generation: nat, id: nat)
  | ReceiveList(ids: set<nat>) | Reopen | PassTime(delta: nat)

ghost function Visible(v: LocalView, w: Viewer, mine: nat, listing: set<nat>): set<nat> {
  if v.file.Corrupt? || v.generation != mine || !PersonView(w.marked,w.harness,w.json,w.terminal)
  then {} else listing - v.file.hidden
}

ghost function SentHere(v: LocalView, owner: End): set<nat> {
  if owner in v.mine then v.mine[owner] else {}
}

ghost function ApplyHistory(v: LocalView, a: HistoryAction): LocalView {
  match a
    case HideIds(w,g,ids) =>
      if !CanPutAway(w.marked,w.harness) || g != v.generation || v.file.Corrupt? then v
      else v.(file := HistoryFile(v.file.hidden + ids))
    case SendHere(k,g,id) =>
      if g != v.generation then v else v.(mine := v.mine[k:=SentHere(v,k)+{id}])
    case ReceiveList(_) => v
    case Reopen => v
    case PassTime(_) => v
}

ghost function Tidy(v: LocalView, ops: seq<HistoryAction>): LocalView
  decreases |ops|
{
  if |ops| == 0 then v else Tidy(ApplyHistory(v,ops[0]),ops[1..])
}

lemma NoRemoteExpiry(v: LocalView, ops: seq<HistoryAction>, owner: End)
  ensures var final := Tidy(v,ops);
    final.generation == v.generation &&
    (v.file.Corrupt? <==> final.file.Corrupt?) &&
    (v.file.HistoryFile? ==> v.file.hidden <= final.file.hidden) &&
    SentHere(v,owner) <= SentHere(final,owner)
  decreases |ops|
{
  if |ops| > 0 {
    var next := ApplyHistory(v,ops[0]);
    assert next.generation == v.generation;
    assert SentHere(v,owner) <= SentHere(next,owner);
    NoRemoteExpiry(next,ops[1..],owner);
  }
}

lemma NeverListDeleted(v: LocalView, actor: Viewer, viewer: Viewer, owner: End, ids: set<nat>,
                       later: seq<HistoryAction>, listing: set<nat>, generation: nat)
  requires CanPutAway(actor.marked,actor.harness)
  ensures var w := ApplyHistory(v,HideIds(actor,v.generation,ids));
    Visible(Tidy(w,later),viewer,generation,listing) !! ids
{
  var w := ApplyHistory(v,HideIds(actor,v.generation,ids));
  NoRemoteExpiry(w,later,owner);
}

lemma IsolatedHistory(v: LocalView, actor: Viewer, ids: set<nat>, generation: nat)
  requires actor.harness || actor.marked || generation != v.generation
  ensures Visible(v,actor,generation,ids) == {}
  ensures ApplyHistory(v,HideIds(actor,generation,ids)) == v
{}

lemma OldSelfSend(v: LocalView, owner: End, id: nat, ops: seq<HistoryAction>)
  ensures id in SentHere(Tidy(ApplyHistory(v,SendHere(owner,v.generation,id)),ops),owner)
{
  NoRemoteExpiry(ApplyHistory(v,SendHere(owner,v.generation,id)),ops,owner);
}

// Before the fix, an omitted ID was removed at the next deletion.
lemma ForgetOnOmission()
  returns (first: nat, second: nat, oldView: set<nat>, fixedView: set<nat>)
  ensures first != second && first in oldView && first !in fixedView && second !in fixedView
{
  first,second := 1,2;
  var all := {first,second};
  var omitted := {second};
  var prior := {first};
  oldView := all - ((prior * omitted) + {second});
  fixedView := all - (prior + {second});
}

type IdentityDecider = Viewer -> bool

lemma UnmarkedCallerLimit(detect: IdentityDecider, json: bool, tty: bool)
  returns (person: Viewer, indistinguishableProgram: Viewer)
  ensures person == Viewer(false,false,json,tty) == indistinguishableProgram
  ensures !detect(person) || detect(indistinguishableProgram)
{
  person := Viewer(false,false,json,tty);
  indistinguishableProgram := Viewer(false,false,json,tty);
}
