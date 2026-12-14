// The client can see a reply and the elapsed time. It has no attestation
// for service state, the database plan or work done for another account.
datatype ServiceRule = Owners | Routing | CopyVersion | Acknowledged | TokenDecision |
                       Retry | Validation | StoredMail | Isolation | Sleep | Scan | Notification

datatype Work =
  WriteSender(owner: nat, mid: nat) | Dispatch(box: nat)
  | Copy(version: nat) | Check(token: nat) | Pending(job: nat) | Settle(job: nat)
  | ParseBody | CommitMessage(mid: nat) | WriteRow(owner: nat, mid: nat)
  | IdleTick | Lookup(mid: nat, indexed: bool) | Alert(box: nat)

datatype Audit = Audit(internal: seq<Work>, publicLog: View)

ghost function Good(): seq<Work> {
  [Check(17),ParseBody,Copy(3),Dispatch(1),WriteSender(1,7),CommitMessage(7),
   Pending(9),Dispatch(2),WriteRow(2,7),Settle(9),Lookup(7,true),Alert(2)]
}

ghost function Evidence(): View {
  Setup()+[Local(Post,7),Checked(Sent()),Clock(20),Report(Post,[7,1]),Clock(30)]
}

ghost function Violating(d: ServiceRule): seq<Work> {
  var good := Good();
  match d
    case Owners => good+[WriteSender(2,7)]
    case Routing => good+[Dispatch(3)]
    case CopyVersion => good+[Copy(1)]
    case Acknowledged => good[2:=Copy(1)]
    case TokenDecision => good[0:=Check(18)]
    case Retry => good+[Settle(9)]
    case Validation => good[1:=Dispatch(1)]
    case StoredMail => good[5:=CommitMessage(8)]
    case Isolation => good+[WriteRow(3,7)]
    case Sleep => good+[IdleTick]
    case Scan => good[10:=Lookup(7,false)]
    case Notification => good[11:=Alert(3)]
}

ghost predicate Meets(d: ServiceRule, log: seq<Work>) {
  match d
    case Owners => forall x <- log :: x.WriteSender? && x.mid == 7 ==> x.owner == 1
    case Routing => forall x <- log :: x.Dispatch? ==> x.box in {1,2}
    case CopyVersion => forall i:nat, j:nat :: i < j < |log| && log[i].Copy? && log[j].Copy? ==>
                          log[i].version <= log[j].version
    case Acknowledged => Copy(3) in log
    case TokenDecision => Check(17) in log
    case Retry => forall i:nat,j:nat :: i < j < |log| && log[i].Settle? && log[j].Settle? ==> log[i].job != log[j].job
    case Validation => ParseBody in log
    case StoredMail => CommitMessage(7) in log
    case Isolation => forall x <- log :: x.WriteRow? && x.mid == 7 ==> x.owner == 2
    case Sleep => IdleTick !in log
    case Scan => forall x <- log :: x.Lookup? ==> x.indexed
    case Notification => Alert(2) in log && Alert(3) !in log
}

lemma ExampleGood(d: ServiceRule)
  ensures Meets(d,Good())
{
  var s := Good();
  match d
    case CopyVersion =>
      forall i:nat,j:nat | i < j < |s| && s[i].Copy? && s[j].Copy?
        ensures s[i].version <= s[j].version {
        assert i == 2 && j == 2;
      }
    case Retry =>
      forall i:nat,j:nat | i < j < |s| && s[i].Settle? && s[j].Settle?
        ensures s[i].job != s[j].job {
        assert i == 9 && j == 9;
      }
    case _ =>
}

lemma ExampleBad(d: ServiceRule)
  ensures !Meets(d,Violating(d))
{
  var log := Violating(d);
  match d
    case CopyVersion => assert log[2] == Copy(3) && log[12] == Copy(1);
    case Retry => assert log[9] == Settle(9) && log[12] == Settle(9);
    case Scan => assert log[10] == Lookup(7,false); assert log[10] in log;
    case _ =>
}

lemma NoServiceAttestation(d: ServiceRule, f: Observer, tape: nat) returns (a: Audit, b: Audit)
  ensures a.publicLog == b.publicLog && Checked(Sent()) in a.publicLog
  ensures Possible(World(Keys(),Known(),[],a.publicLog))
  ensures Meets(d,a.internal) && !Meets(d,b.internal)
  ensures f(a.publicLog,tape) != Meets(d,a.internal) || f(b.publicLog,tape) != Meets(d,b.internal)
{
  ExampleGood(d);
  ExampleBad(d);
  a := Audit(Good(),Evidence());
  b := Audit(Violating(d),Evidence());
  assert Possible(World(Keys(),Known(),[],Evidence())) by {
    assert Sent() in Known() && Statement() in Known() && AtAddress(C(),21,10) in Known();
    assert forall c <- Known() :: c.key in Keys();
  }
}
