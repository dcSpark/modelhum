// Paths come from the checked manifest of each flavor. Contents are
// opaque file IDs. A destination may already have a user-managed copy.
datatype Program = Claude | Codex | Grok | Muse | OpenClaw | Hermes | Antigravity
datatype Support = Plugin | Included | Missing | OwnProvider
datatype Package = Package(complete: bool, verified: bool, files: map<string,nat>)

function Give(current: map<string,nat>, pack: Package, flavor: set<string>, here: Program,
              active: bool, plugin: bool): map<string,nat> {
  if !pack.complete || !pack.verified || active || here.Codex? || (here.Claude? && plugin) then current
  else current + (map k <- pack.files | k in flavor && k !in current :: pack.files[k])
}

lemma NamesSeparate()
  ensures ProductionSkills() !! DevSkills()
  ensures |ProductionSkills()| == |DevSkills()| == ManifestCount()
  ensures "create-full-trust-channel-here" in ProductionSkills()
  ensures "modelhum-dev-create-full-trust-channel-here" in DevSkills()
{}

lemma Installation(current: map<string,nat>, pack: Package, flavor: set<string>, here: Program,
                    active: bool, plugin: bool)
  ensures var after := Give(current,pack,flavor,here,active,plugin);
    (forall k <- current :: k in after && after[k] == current[k]) &&
    (forall k <- after :: k !in current ==> k in flavor && k in pack.files && after[k] == pack.files[k]) &&
    ((!pack.complete || !pack.verified || active || here.Codex? || (here.Claude? && plugin)) ==> after == current) &&
    ((pack.complete && pack.verified && !active && !here.Codex? && !(here.Claude? && plugin)) ==>
      (flavor * pack.files.Keys) <= after.Keys)
{
  var delta := map k <- pack.files | k in flavor && k !in current :: pack.files[k];
  assert delta.Keys == (flavor * pack.files.Keys) - current.Keys;
}

lemma FlavorIsolation(current: map<string,nat>, pack: Package, here: Program, active: bool, plugin: bool)
  ensures forall k <- DevSkills() :: k !in current ==> k !in Give(current,pack,ProductionSkills(),here,active,plugin)
{
  NamesSeparate();
  Installation(current,pack,ProductionSkills(),here,active,plugin);
}

datatype Stage = Paused | Checking | AppInstalled
datatype Trigger = Idle | Manual | Automatic
datatype Told = Quiet | NeedUpdate | Replaced | Announced
datatype InstallState = InstallState(auto: bool, bundle: bool, client: bool,
                                    stage: Stage, trigger: Trigger, notice: Told)
datatype UpdateEvent = Tick(due: bool, newer: bool) | CutOff | Explicit | CheckOK | CheckFailed
                    | SwitchBinary | OpenSession | Interrupted

function Start(s: InstallState, how: Trigger): InstallState {
  s.(stage := Checking,trigger := how)
}

function Update(s: InstallState, e: UpdateEvent): InstallState {
  match e
    case Tick(due,newer) =>
      if s.stage.Paused? && s.auto && due && newer && !s.client then Start(s,Automatic) else s
    case CutOff =>
      if !s.stage.Paused? || s.client then s
      else if s.auto then Start(s,Automatic) else s.(notice := NeedUpdate)
    case Explicit => if s.stage.Paused? && !s.client then Start(s,Manual) else s
    case CheckOK => if s.stage.Checking? then s.(stage:=AppInstalled,bundle:=true) else s
    case SwitchBinary => if s.stage.AppInstalled? then s.(stage:=Paused,client:=true,notice:=Replaced,trigger:=Idle) else s
    case OpenSession => if s.notice.Replaced? then s.(notice:=Announced) else s
    case CheckFailed => s.(stage:=Paused,trigger:=Idle)
    case Interrupted => s.(stage:=Paused,trigger:=Idle)
}

predicate Consistent(s: InstallState) {
  (s.trigger.Automatic? ==> s.auto) && (s.notice.NeedUpdate? ==> !s.auto) &&
  (s.stage.Paused? <==> s.trigger.Idle?) && (s.stage.AppInstalled? ==> s.bundle) &&
  (s.client ==> s.bundle && s.stage.Paused?) &&
  (s.notice.Replaced? || s.notice.Announced? ==> s.client)
}

lemma UpdateStep(s: InstallState, e: UpdateEvent)
  requires Consistent(s)
  ensures Consistent(Update(s,e))
  ensures !s.auto ==> !Update(s,e).trigger.Automatic?
  ensures !s.client && Update(s,e).client ==> s.bundle && s.stage.AppInstalled? && e.SwitchBinary?
  ensures e.CheckFailed? || e.Interrupted? ==> Update(s,e).client == s.client
{
  match e {
    case Tick(_,_) =>
    case CutOff =>
    case Explicit =>
    case CheckOK =>
    case SwitchBinary =>
    case OpenSession =>
    case CheckFailed =>
    case Interrupted =>
  }
}

ghost function UpdateRun(s: InstallState, steps: seq<UpdateEvent>): InstallState
  decreases |steps|
{
  if |steps| == 0 then s else UpdateRun(Update(s,steps[0]),steps[1..])
}

lemma InstallationOrder(s: InstallState, steps: seq<UpdateEvent>)
  requires Consistent(s)
  ensures Consistent(UpdateRun(s,steps))
  decreases |steps|
{
  if |steps| > 0 {
    UpdateStep(s,steps[0]);
    InstallationOrder(Update(s,steps[0]),steps[1..]);
  }
}

// When a digest and a download both come from one server, a match alone
// cannot establish that a publisher approved the file.
datatype Download = Download(file: nat, digestOf: nat)
type InstallObserver = Download -> bool

lemma MissingReleaseAuthority(observer: InstallObserver, file: nat)
  returns (authorized: set<nat>, unauthorized: set<nat>, same: Download)
  ensures same.digestOf == same.file == file
  ensures file in authorized && file !in unauthorized
  ensures (observer(same) != (file in authorized)) || (observer(same) != (file in unauthorized))
{
  authorized,unauthorized,same := {file},{},Download(file,file);
}
