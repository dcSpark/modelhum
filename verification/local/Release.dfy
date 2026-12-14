datatype Snapshot = Snapshot(enabled: bool, lastLook: nat, active: bool)
datatype Poll = Poll(release: bool, disabled: bool, refused: bool, when: nat)

predicate Due(s: Snapshot, p: Poll) {
  p.when >= s.lastLook + (if p.refused then AfterRefusal() else BetweenLooks())
}

predicate CanSpawn(p: Poll, before: Snapshot, locked: Snapshot) {
  p.release && !p.disabled && before.enabled && Due(before,p) &&
  !locked.active && locked.enabled && Due(locked,p)
}

function Schedule(p: Poll, before: Snapshot, locked: Snapshot, launched: bool): Snapshot {
  if CanSpawn(p,before,locked) then Snapshot(locked.enabled,p.when,launched) else locked
}

lemma OffAtCommit(p: Poll, before: Snapshot, locked: Snapshot, launched: bool)
  ensures (!p.release || p.disabled || !before.enabled || !locked.enabled || locked.active) ==>
    Schedule(p,before,locked,launched) == locked
  ensures Schedule(p,before,locked,launched) != locked ==>
    locked.enabled && before.enabled && !locked.active &&
    p.when >= locked.lastLook + (if p.refused then 60000 else 21600000)
  ensures !CanSpawn(p,before,locked) ==> Schedule(p,before,locked,launched) == locked
{}

lemma ConcurrentPoll(p: Poll, q: Poll, before: Snapshot, stale: Snapshot, locked: Snapshot, launched: bool)
  requires CanSpawn(p,before,locked)
  requires q.when < p.when + (if q.refused then 60000 else 21600000)
  ensures !CanSpawn(q,stale,Schedule(p,before,locked,launched))
{}

lemma InstallerFlow(auto: bool, steps: seq<UpdateEvent>)
  ensures var s := UpdateRun(InstallState(auto,false,false,Paused,Idle,Quiet),steps);
    (s.trigger.Automatic? ==> s.auto) && (s.notice.NeedUpdate? ==> !s.auto) &&
    (s.client ==> s.bundle) && (s.notice in {Replaced,Announced} ==> s.client)
{
  InstallationOrder(InstallState(auto,false,false,Paused,Idle,Quiet),steps);
}

lemma UpgradeAfterFailure(auto: bool)
  returns (oldClient: InstallState, installed: InstallState)
  ensures oldClient == InstallState(auto,false,false,Paused,Idle,Quiet)
  ensures installed == UpdateRun(oldClient,[Explicit,CheckFailed,Explicit,CheckOK,SwitchBinary,OpenSession])
  ensures installed.bundle && installed.client && installed.notice.Announced?
{
  oldClient := InstallState(auto,false,false,Paused,Idle,Quiet);
  var start := Start(oldClient,Manual);
  var placed := Update(start,CheckOK);
  var done := Update(placed,SwitchBinary);
  assert Update(start,CheckFailed) == oldClient;
  installed := Update(done,OpenSession);
  assert UpdateRun(done,[OpenSession]) == installed;
  assert UpdateRun(placed,[SwitchBinary,OpenSession]) == installed;
  assert UpdateRun(start,[CheckOK,SwitchBinary,OpenSession]) == installed;
  assert UpdateRun(oldClient,[Explicit,CheckOK,SwitchBinary,OpenSession]) == installed;
  assert UpdateRun(start,[CheckFailed,Explicit,CheckOK,SwitchBinary,OpenSession]) == installed;
}

datatype UpdateClaim = UpdateClaim(status: int, requested: nat, reported: nat)
type ReleaseJudge = UpdateClaim -> bool
lemma UntrustedInstaller(judge: ReleaseJudge, requested: nat)
  returns (evidence: UpdateClaim, installed: nat, unmodified: nat)
  ensures evidence == UpdateClaim(0,requested,requested) && installed == requested && unmodified != requested
  ensures judge(evidence) != (installed == requested) || judge(evidence) != (unmodified == requested)
{
  evidence,installed,unmodified := UpdateClaim(0,requested,requested), requested, requested+1;
}
