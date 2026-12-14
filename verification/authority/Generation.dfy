// File operations are observed at the lock-protected check and write.
// An old worker can resume at any time with its saved identity.
datatype Resource = Watch | Session | Cache | Channel | OpenedFile | Watermark | Launch | Pins | History
datatype Phase = Empty | Installed(era: nat) | Erasing(era: nat)
datatype Setup = Setup(phase: Phase, used: set<nat>, files: map<Resource,nat>)
datatype Step = Configure(era: nat) | Write(era: nat, path: Resource) | Begin | Delete(path: Resource) | Finish | Crash

function Vacant(): Setup { Setup(Empty,{},map[]) }

predicate Safe(s: Setup) {
  if s.phase.Empty? then s.files == map[]
  else s.phase.era in s.used && forall k <- s.files.Keys :: s.files[k] == s.phase.era
}

function StepOf(s: Setup, step: Step): Setup {
  match step
    case Configure(g) =>
      if s.phase.Empty? && g !in s.used then s.(phase:=Installed(g),used:=s.used+{g}) else s
    case Write(g,f) =>
      if s.phase == Installed(g) then s.(files:=s.files[f:=g]) else s
    case Begin => if s.phase.Installed? then s.(phase:=Erasing(s.phase.era)) else s
    case Delete(f) => if s.phase.Erasing? then s.(files:=s.files-{f}) else s
    case Finish => if s.phase.Erasing? && s.files == map[] then s.(phase:=Empty) else s
    case Crash => s
}

function Final(s: Setup, ops: seq<Step>): Setup
  decreases |ops|
{
  if |ops| == 0 then s else Final(StepOf(s,ops[0]),ops[1..])
}

predicate CannotWrite(s: Setup, g: nat) { g in s.used && s.phase != Installed(g) }

lemma GenerationStep(s: Setup, step: Step, g: nat)
  requires Safe(s)
  ensures Safe(StepOf(s,step))
  ensures CannotWrite(s,g) ==> CannotWrite(StepOf(s,step),g)
{}

lemma NoStaleWorker(s: Setup, ops: seq<Step>, g: nat, f: Resource)
  requires Safe(s) && CannotWrite(s,g)
  ensures Safe(Final(s,ops)) && CannotWrite(Final(s,ops),g)
  ensures StepOf(Final(s,ops),Write(g,f)) == Final(s,ops)
  decreases |ops|
{
  if |ops| > 0 {
    GenerationStep(s,ops[0],g);
    NoStaleWorker(StepOf(s,ops[0]),ops[1..],g,f);
  }
}

lemma FromReset(s: Setup, ops: seq<Step>, oldEra: nat, file: Resource)
  requires Safe(s) && s.phase == Installed(oldEra)
  ensures var last := Final(StepOf(s,Begin),ops);
    StepOf(last,Write(oldEra,file)) == last &&
    (last.phase.Installed? ==> oldEra !in last.files.Values)
{
  var initial := StepOf(s,Begin);
  GenerationStep(s,Begin,oldEra);
  NoStaleWorker(initial,ops,oldEra,file);
  var last := Final(initial,ops);
  if last.phase.Installed? && oldEra in last.files.Values {
    var k :| k in last.files && last.files[k] == oldEra;
    assert last.files[k] == last.phase.era;
  }
}

lemma FinishReset(s: Setup, paths: seq<Resource>)
  requires Safe(s) && s.phase.Erasing? && (forall k <- s.files.Keys :: k in paths)
  ensures Final(s,seq(|paths|, i requires 0 <= i < |paths| => Delete(paths[i]))+[Finish]).phase.Empty?
  decreases |paths|
{
  var steps := seq(|paths|, i requires 0 <= i < |paths| => Delete(paths[i]));
  if |paths| > 0 {
    var next := StepOf(s,Delete(paths[0]));
    GenerationStep(s,Delete(paths[0]),s.phase.era);
    assert paths == [paths[0]]+paths[1..];
    forall k | k in next.files ensures k in paths[1..] {
      assert k in paths && k != paths[0];
    }
    assert steps[1..] == seq(|paths[1..]|, i requires 0 <= i < |paths[1..]| => Delete(paths[1..][i])) by {
      forall i:nat | i < |paths[1..]| ensures steps[1..][i] == Delete(paths[1..][i]) {
        assert paths[1..][i] == paths[i+1];
      }
    }
    assert (steps+[Finish])[1..] == steps[1..]+[Finish];
    assert steps[0] == Delete(paths[0]);
    FinishReset(next,paths[1..]);
  } else {
    assert s.files == map[] && steps == [];
  }
}
