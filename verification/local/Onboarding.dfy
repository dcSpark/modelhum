// The onboarding flow covers a new installation with available providers.
// A program can get its skill from the plugin, its own copy or the installer.
datatype SetupStage = New | Prompt | Verifying | Refused | Installed | Pending | Retry | Ready
datatype Onboarding = Onboarding(stage: SetupStage, oldProtocol: bool, skills: set<Program>,
                                  chosen: set<Program>, consent: set<Program>, agents: set<Program>)
datatype SetupEvent =
    Paste | Answer(allow: bool) | RetryPackage
  | Check(pack: Package, programs: set<Program>)
  | UpgradeRelay | Begin | SelectProgram(program: Program, checked: bool)
  | Reject | Timeout | Approve | AddProgram(program: Program, provider: Support)

function FreshSetup(oldProtocol: bool): Onboarding { Onboarding(New,oldProtocol,{},{},{},{}) }
function SetupStep(s: Onboarding, event: SetupEvent): Onboarding {
  match event
    case Paste => if s.stage.New? then s.(stage:=Prompt) else s
    case Answer(yes) => if !s.stage.Prompt? then s else s.(stage:=if yes then Verifying else New)
    case RetryPackage => if s.stage.Refused? then s.(stage:=Verifying) else s
    case Check(pack,programs) =>
      if !s.stage.Verifying? then s
      else if !pack.complete || !pack.verified then s.(stage:=Refused)
      else s.(stage:=Installed,skills:=programs)
    case UpgradeRelay => s.(oldProtocol:=false)
    case Begin =>
      if s.oldProtocol || s.stage !in {Installed,Retry} then s
      else s.(stage:=Pending,chosen:=s.skills)
    case SelectProgram(p,checked) =>
      if !s.stage.Pending? || p !in s.skills then s
      else s.(chosen:=if checked then s.chosen+{p} else s.chosen-{p})
    case Reject => if s.stage.Pending? then s.(stage:=Retry,chosen:={}) else s
    case Timeout => if s.stage.Pending? then s.(stage:=Retry,chosen:={}) else s
    case Approve =>
      if !s.stage.Pending? || s.chosen == {} then s
      else s.(stage:=Ready,agents:=s.chosen,consent:=s.chosen)
    case AddProgram(p,provider) =>
      if !s.stage.Ready? || provider.Missing? then s
      else s.(skills:=s.skills+{p},agents:=s.agents+{p},consent:=s.consent+{p})
}

predicate InSetup(s: Onboarding) {
  (s.stage in {New,Prompt,Verifying,Refused} ==> s.skills == {}) &&
  (s.stage != Ready ==> s.agents == {} && s.consent == {}) &&
  (s.oldProtocol ==> s.stage !in {Pending,Ready}) &&
  s.chosen <= s.skills && s.agents <= s.consent <= s.skills
}

lemma SetupProgress(s: Onboarding, e: SetupEvent)
  requires InSetup(s)
  ensures InSetup(SetupStep(s,e))
  ensures e.Check? && (!e.pack.complete || !e.pack.verified) ==>
    SetupStep(s,e).skills == s.skills && SetupStep(s,e).agents == s.agents
  ensures SetupStep(s,e).agents != s.agents ==>
    (e.Approve? && s.stage.Pending? && SetupStep(s,e).agents == s.chosen) ||
    (e.AddProgram? && s.stage.Ready? && SetupStep(s,e).agents == s.agents+{e.program})
  ensures e.Reject? || e.Timeout? ==> SetupStep(s,e).agents == s.agents
{
  match e {
    case Paste =>
    case Answer(_) =>
    case RetryPackage =>
    case Check(_,_) =>
    case UpgradeRelay =>
    case Begin =>
    case SelectProgram(_,_) =>
    case Reject =>
    case Timeout =>
    case Approve =>
    case AddProgram(_,_) =>
  }
}

ghost function Onboard(oldProtocol: bool, events: seq<SetupEvent>): Onboarding
  decreases |events|
{
  if |events| == 0 then FreshSetup(oldProtocol)
  else SetupStep(Onboard(oldProtocol,events[..|events|-1]),events[|events|-1])
}

lemma OnboardingSafety(oldProtocol: bool, events: seq<SetupEvent>)
  ensures InSetup(Onboard(oldProtocol,events))
  ensures var s := Onboard(oldProtocol,events);
    s.agents <= s.consent && s.agents <= s.skills && (s.oldProtocol ==> s.agents == {}) &&
    (s.stage in {New,Prompt,Verifying,Refused} ==> s.skills == {})
  decreases |events|
{
  if |events| > 0 {
    var i := |events|-1;
    OnboardingSafety(oldProtocol,events[..i]);
    SetupProgress(Onboard(oldProtocol,events[..i]),events[i]);
  }
}

lemma ApprovalSource(oldProtocol: bool, steps: seq<SetupEvent>, p: Program)
  requires p in Onboard(oldProtocol,steps).agents
  ensures exists i: nat :: (i < |steps| &&
    ((steps[i].Approve? && Onboard(oldProtocol,steps[..i]).stage.Pending? && p in Onboard(oldProtocol,steps[..i]).chosen) ||
     (steps[i].AddProgram? && steps[i].program == p && !steps[i].provider.Missing? &&
      Onboard(oldProtocol,steps[..i]).stage.Ready?)))
  decreases |steps|
{
  var i := |steps|-1;
  var t := steps[..i];
  var prev := Onboard(oldProtocol,t);
  if p in prev.agents {
    ApprovalSource(oldProtocol,t,p);
    var j :| 0 <= j < |t| &&
      ((t[j].Approve? && Onboard(oldProtocol,t[..j]).stage.Pending? && p in Onboard(oldProtocol,t[..j]).chosen) ||
       (t[j].AddProgram? && t[j].program == p && !t[j].provider.Missing? && Onboard(oldProtocol,t[..j]).stage.Ready?));
    assert steps[j] == t[j] && steps[..j] == t[..j];
  } else {
    OnboardingSafety(oldProtocol,t);
    SetupProgress(prev,steps[i]);
    assert steps[i].Approve? || steps[i].AddProgram?;
  }
}

// Same requested and returned programs in both cases. The web page belongs
// to the service and carries no independent signature of the selection.
datatype LinkView = LinkView(wanted: set<Program>, returned: set<Program>, version: nat)
type LinkJudge = LinkView -> bool
lemma HiddenBrowserSelection(judge: LinkJudge, p: Program, v: nat)
  returns (seen: LinkView, approved: set<Program>, declined: set<Program>)
  ensures seen.returned <= seen.wanted && seen.returned == {p} && seen.version == v
  ensures approved <= seen.wanted && declined <= seen.wanted && p in approved && p !in declined
  ensures judge(seen) != (seen.returned <= approved) || judge(seen) != (seen.returned <= declined)
{
  seen := LinkView({p},{p},v);
  approved,declined := {p},{};
}

lemma MissingSkill(current: map<string,nat>, here: Program)
  requires "modelhum" !in current
  ensures "modelhum" !in Give(current,Package(false,false,map[]),ProductionSkills(),here,false,false)
  ensures "modelhum" !in Give(current,Package(true,true,map[]),ProductionSkills(),here,true,false)
{}
