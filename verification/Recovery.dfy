// Presence of each setup file at the last completed filesystem call.
// The caller supplies the deletion sequence extracted from reset.ts.
type Files = set<string>
ghost function AfterReset(files: Files, order: seq<string>, n: nat): Files
  requires n <= |order|
  decreases n
{
  if n == 0 then files else AfterReset(files,order,n-1) - {order[n-1]}
}

lemma ResetPrefix(files: Files, order: seq<string>, n: nat, path: string)
  requires n <= |order|
  ensures path in AfterReset(files,order,n) <==> path in files && path !in order[..n]
  decreases n
{
  if n > 0 {
    ResetPrefix(files,order,n-1,path);
    assert order[..n] == order[..n-1] + [order[n-1]];
  }
}

lemma RestartReset(files: Files, order: seq<string>, n: nat)
  requires n <= |order|
  ensures AfterReset(AfterReset(files,order,n),order,|order|) == AfterReset(files,order,|order|)
{
  var left := AfterReset(files,order,n);
  forall path: string
    ensures path in AfterReset(left,order,|order|) <==> path in AfterReset(files,order,|order|)
  {
    ResetPrefix(files,order,n,path);
    ResetPrefix(left,order,|order|,path);
    ResetPrefix(files,order,|order|,path);
    assert order[..|order|] == order;
  }
}

datatype Confirm = Confirm(session: nat, relay: nat, signedIn: nat, installed: nat, device: nat)
datatype Purpose = Restore | Switch | LocalReset
datatype RemoteAction = NoneNeeded | OwnAgent | PersonToken

function RemovalMethod(mode: Purpose, shown: Confirm, current: Confirm, kept: bool): RemoteAction {
  if mode == LocalReset || shown != current then NoneNeeded
  else if !kept then OwnAgent
  else if mode == Restore && shown.signedIn == shown.installed then PersonToken
  else NoneNeeded
}

lemma ResetAuthority(mode: Purpose, shown: Confirm, current: Confirm, kept: bool)
  ensures mode == LocalReset ==> RemovalMethod(mode,shown,current,kept) == NoneNeeded
  ensures mode == Switch ==> RemovalMethod(mode,shown,current,kept) != PersonToken
  ensures RemovalMethod(mode,shown,current,kept) == PersonToken ==> (shown == current &&
    current.signedIn == current.installed && mode == Restore)
  ensures shown.session != current.session ==> RemovalMethod(mode,shown,current,kept) == NoneNeeded
{
}

datatype Registration = Registration(relay: nat, name: Address, machine: nat, keys: Pair)
datatype MeReply = MeReply(name: Address, machine: nat, legacy: bool, keys: Pair)
predicate Reconfirm(saved: Registration, answer: MeReply) {
  saved.name == answer.name && saved.machine == answer.machine && !answer.legacy
}

function RetryRegistration(saved: Registration, answer: MeReply): Registration {
  // The relay can trigger another upload of the saved public keys.
  // The stored key material comes only from the local registration.
  if Reconfirm(saved,answer) then Registration(saved.relay,answer.name,answer.machine,saved.keys)
  else saved
}

lemma RecoveryBinding(saved: Registration, answer: MeReply)
  ensures RetryRegistration(saved,answer) == saved
  ensures Reconfirm(saved,answer) ==> (saved.name.account == answer.name.account &&
    saved.name.device == answer.name.device && saved.name.agent == answer.name.agent &&
    saved.machine == answer.machine && !answer.legacy)
{
}

// A relay can emit identical observations in a world that erased its records
// and one that retained them. No local classifier distinguishes the worlds.
datatype Receipt = Receipt(id: nat, status: nat, payload: seq<int>)
datatype RelayState = RelayState(kept: set<nat>, observed: seq<Receipt>)

function HandleDelete(state: RelayState, response: Receipt, erase: bool): RelayState {
  RelayState(if erase then state.kept - {response.id} else state.kept, state.observed + [response])
}

lemma RemoteDeletionLimit(classify: seq<Receipt> -> bool, state: RelayState, response: Receipt)
  requires response.id in state.kept
  ensures HandleDelete(state,response,true).observed == HandleDelete(state,response,false).observed
  ensures response.id !in HandleDelete(state,response,true).kept
  ensures response.id in HandleDelete(state,response,false).kept
  ensures classify(HandleDelete(state,response,true).observed) == classify(HandleDelete(state,response,false).observed)
{
}

lemma SignInCannotAuthorize(t: Trace, p: Peer, q: Peer, account: nat)
  requires !Matched(t,p,q)
  ensures !Matched(t+[Login(p,account)],p,q)
{
  LoginCannotCompare(t,p,q,account);
  if Distrust(p,q) in t { assert Distrust(p,q) in t+[Login(p,account)]; }
}

datatype RemotePolicy = RemotePolicy(starts: bool, wider: bool)
function ResetPolicy(keepOff: bool): RemotePolicy {
  if keepOff then RemotePolicy(false,false) else RemotePolicy(true,false)
}

lemma NoInheritedGrant(before: RemotePolicy, age: nat)
  ensures ResetPolicy(!before.starts).starts == before.starts
  ensures !ResetPolicy(!before.starts).wider
  ensures !CanStart(ResetPolicy(!before.starts).starts,ResetPolicy(!before.starts).wider,
                    true,true,true,age,true,false,0,0)
  ensures !before.starts ==> !CanStart(ResetPolicy(!before.starts).starts,false,
                                       true,true,true,age,false,false,0,0)
{}

lemma ClearKeysBeforeReservations(files: Files, order: seq<string>, n: nat)
  requires |order| >= 2 && n <= |order|
  requires order[0] == "config.json" && order[1] == "started-sessions.json"
  requires "started-sessions.json" in files && "started-sessions.json" !in AfterReset(files,order,n)
  ensures "config.json" !in AfterReset(files,order,n)
{
  ResetPrefix(files,order,n,"started-sessions.json");
  assert n > 0;
  assert order[..n][0] == "config.json";
  ResetPrefix(files,order,n,"config.json");
}
