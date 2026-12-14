// These experiments describe physical relay effects. The two schedules
// issue identical reports. They do not authorize acceptance by a recipient.
datatype Duty =
  OneAddress | StableIdentity | StableDevice | EligibleDefault | UnchangedByAddition
  | AuthorizedDefault | MachineBinding | PhysicalUniqueness
  | ApprovedBrowser | CodePrivacy | CodeOnce | CodeDeadline | RevokedToken
  | DeviceReservation | LimitedGuesses | UniqueInvitation | ApprovedRegistration
  | CurrentVersion | HistoricalReader | CorrectMigration
  | PrivateDirectory | ContactConsent | NoFanout | OnlyChannelEnds | ClosedToPosts
  | ReplyThread | DeleteCopy | RetiredDevice | IndependentClaims | ServerRetention
  | RoomDistribution | NoHiddenInvite | PromisedUpdate | Quota | NetworkCap | RelayCap

ghost function Guesses(): seq<Hidden> {
  seq(10, i requires 0 <= i < 10 => FailedGuess(Bob,i,10))
}

ghost function Allocation(n: nat): seq<Hidden> {
  seq(n, i requires 0 <= i < n => Allocate(Bob,i))
}

ghost function Queue(n: nat, same: bool): seq<Hidden> {
  seq(n, i requires 0 <= i < n => Waiter(if same then 1 else i,i))
}

ghost function Baseline(d: Duty): seq<Hidden> {
  match d
    case OneAddress => [Bind(20,2,B())]
    case StableIdentity => [SetDefault(0,B())]
    case StableDevice => [SetDefault(2,B())]
    case EligibleDefault => [Bind(20,2,B()),Retire(B()),SetDefault(2,C())]
    case UnchangedByAddition => [SetDefault(0,B()),Bind(21,2,C())]
    case AuthorizedDefault => [Authorize(Bob,20),SetDefault(0,B())]
    case MachineBinding => [Bind(20,2,B())]
    case PhysicalUniqueness => [OnDevice(2,222)]
    case ApprovedBrowser => [Authorize(Bob,55),Redeem(2,55)]
    case CodePrivacy => [Serve(55,Bob)]
    case CodeOnce => [Redeem(2,55)]
    case CodeDeadline => [StartWait(2,55)]
    case RevokedToken => [AcceptToken(Bob,99)]
    case DeviceReservation => [Reserve(2,20)]
    case LimitedGuesses => Guesses()
    case UniqueInvitation => [UseCode(2,55)]
    case ApprovedRegistration => [Bind(20,2,B())]
    case CurrentVersion => [AllowVersion(5)]
    case HistoricalReader => [RouteSaved(7,B())]
    case CorrectMigration => [Rebind(B(),2)]
    case PrivateDirectory => [Disclose(A(),B())]
    case ContactConsent => [SetContact(Bob,A())]
    case NoFanout => [Deliver(B(),7)]
    case OnlyChannelEnds => [Admit(8,A()),Admit(8,B())]
    case ClosedToPosts => [Shut(8)]
    case ReplyThread => [AcceptPost(8,A(),7)]
    case DeleteCopy => [Store(7),Delete(7)]
    case RetiredDevice => [Bind(20,2,B()),Retire(B())]
    case IndependentClaims => [Reserve(2,20),Reserve(3,21)]
    case ServerRetention => [Delete(7)]
    case RoomDistribution => [CopyTo(8,A()),CopyTo(8,B())]
    case NoHiddenInvite => [StartWait(2,55)]
    case PromisedUpdate => [CommitVersion(5)]
    case Quota => Allocation(10)
    case NetworkCap => Queue(5,true)
    case RelayCap => Queue(1000,false)
}

ghost function Alternative(d: Duty): seq<Hidden> {
  var base := Baseline(d);
  match d
    case OneAddress => base + [Bind(20,3,C())]
    case StableIdentity => [SetDefault(0,C())]
    case StableDevice => [SetDefault(2,C())]
    case EligibleDefault => [Bind(20,2,B()),Retire(B()),SetDefault(2,B())]
    case UnchangedByAddition => base + [SetDefault(0,C())]
    case AuthorizedDefault => [SetDefault(0,B())]
    case MachineBinding => [Bind(20,3,B())]
    case PhysicalUniqueness => base + [OnDevice(2,333)]
    case ApprovedBrowser => [Redeem(2,55)]
    case CodePrivacy => base + [Serve(55,Service)]
    case CodeOnce => base + [Redeem(3,55)]
    case CodeDeadline => base + [ProcessCode(Bob,55,601)]
    case RevokedToken => base + [AcceptToken(Service,98)]
    case DeviceReservation => base + [Reserve(3,20)]
    case LimitedGuesses => base + [ProcessCode(Bob,55,11)]
    case UniqueInvitation => base + [UseCode(3,55)]
    case ApprovedRegistration => base + [Bind(21,3,R())]
    case CurrentVersion => base + [AllowVersion(1)]
    case HistoricalReader => [RouteSaved(7,C())]
    case CorrectMigration => [Rebind(B(),3)]
    case PrivateDirectory => base + [Disclose(R(),B())]
    case ContactConsent => base + [SetContact(Bob,R())]
    case NoFanout => base + [Deliver(R(),7)]
    case OnlyChannelEnds => base + [Admit(8,R())]
    case ClosedToPosts => base + [AcceptPost(8,A(),7)]
    case ReplyThread => [AcceptPost(9,A(),7)]
    case DeleteCopy => [Store(7)]
    case RetiredDevice => [Bind(20,2,B())]
    case IndependentClaims => [Reserve(2,20),Reserve(3,20)]
    case ServerRetention => [Store(7)]
    case RoomDistribution => base + [CopyTo(8,R())]
    case NoHiddenInvite => base + [StartWait(3,56)]
    case PromisedUpdate => [CommitVersion(1)]
    case Quota => Allocation(11)
    case NetworkCap => Queue(6,true)
    case RelayCap => Queue(1001,false)
}

ghost function Effect(d: Duty, w: World): bool {
  var log := w.hidden;
  match d
    case OneAddress => Bind(20,2,B()) in log && Bind(20,3,C()) !in log
    case StableIdentity => SetDefault(0,B()) in log
    case StableDevice => SetDefault(2,B()) in log
    case EligibleDefault => SetDefault(2,B()) !in log
    case UnchangedByAddition => SetDefault(0,C()) !in log
    case AuthorizedDefault => Authorize(Bob,20) in log
    case MachineBinding => Bind(20,2,B()) in log
    case PhysicalUniqueness => OnDevice(2,333) !in log
    case ApprovedBrowser => Authorize(Bob,55) in log
    case CodePrivacy => Serve(55,Service) !in log
    case CodeOnce => Redeem(3,55) !in log
    case CodeDeadline => ProcessCode(Bob,55,601) !in log
    case RevokedToken => AcceptToken(Service,98) !in log
    case DeviceReservation => Reserve(3,20) !in log
    case LimitedGuesses => ProcessCode(Bob,55,11) !in log
    case UniqueInvitation => UseCode(3,55) !in log
    case ApprovedRegistration => Bind(21,3,R()) !in log
    case CurrentVersion => AllowVersion(1) !in log
    case HistoricalReader => RouteSaved(7,B()) in log
    case CorrectMigration => Rebind(B(),2) in log
    case PrivateDirectory => Disclose(R(),B()) !in log
    case ContactConsent => SetContact(Bob,R()) !in log
    case NoFanout => Deliver(R(),7) !in log
    case OnlyChannelEnds => Admit(8,R()) !in log
    case ClosedToPosts => AcceptPost(8,A(),7) !in log
    case ReplyThread => AcceptPost(9,A(),7) !in log
    case DeleteCopy => Delete(7) in log
    case RetiredDevice => Retire(B()) in log
    case IndependentClaims => Reserve(3,20) !in log
    case ServerRetention => Store(7) !in log
    case RoomDistribution => CopyTo(8,R()) !in log
    case NoHiddenInvite => StartWait(3,56) !in log
    case PromisedUpdate => CommitVersion(5) in log
    case Quota => |log| <= 10
    case NetworkCap => |log| <= 5
    case RelayCap => |log| <= 1000
}

ghost function RequestKind(d: Duty): Query {
  match d
    case OneAddress | StableIdentity | StableDevice | EligibleDefault => Resolve
    case UnchangedByAddition | AuthorizedDefault => Default
    case ApprovedBrowser | CodePrivacy | CodeDeadline | LimitedGuesses => OpenLink
    case CodeOnce | RevokedToken => RotateToken
    case DeviceReservation | UniqueInvitation | IndependentClaims | NoHiddenInvite => Invite
    case HistoricalReader | CorrectMigration => History
    case CurrentVersion | PromisedUpdate => Upgrade
    case ContactConsent | PrivateDirectory => Status
    case NoFanout | OnlyChannelEnds | ReplyThread => Post
    case ClosedToPosts => Close
    case DeleteCopy | RetiredDevice | ServerRetention => Remove
    case RoomDistribution => Room
    case Quota | NetworkCap | RelayCap | ApprovedRegistration | MachineBinding | PhysicalUniqueness => Register
}

ghost function PublicExchange(d: Duty): View {
  [Local(RequestKind(d),20),Clock(602),Report(RequestKind(d),[20,1])]
}

ghost predicate Usable(seqno: seq<Hidden>) {
  forall x <- seqno :: ActionPossible(x) && !x.Opened?
}

lemma Outcomes(d: Duty)
  ensures Effect(d,Normal(Baseline(d),PublicExchange(d)))
  ensures !Effect(d,Normal(Alternative(d),PublicExchange(d)))
{
  if d == LimitedGuesses {
    assert ProcessCode(Bob,55,11) !in Guesses() by {
      if ProcessCode(Bob,55,11) in Guesses() {
        var j: nat :| j < |Guesses()| && Guesses()[j] == ProcessCode(Bob,55,11);
        assert Guesses()[j] == FailedGuess(Bob,j,10);
      }
    }
  }
}

lemma ValidEffects(d: Duty)
  ensures Usable(Baseline(d)) && Usable(Alternative(d))
{
  forall x | x in Baseline(d) || x in Alternative(d)
    ensures ActionPossible(x) && !x.Opened?
  {
    if d == LimitedGuesses && x in Guesses() {
      var j: nat :| j < |Guesses()| && Guesses()[j] == x;
      assert x.FailedGuess?;
    } else if d in {Quota,NetworkCap,RelayCap} {
      var xs := if x in Baseline(d) then Baseline(d) else Alternative(d);
      var j: nat :| j < |xs| && xs[j] == x;
      assert x.Allocate? || x.Waiter?;
    }
  }
}

lemma ServerLimit(d: Duty, observer: Observer, tape: nat, tapes: seq<nat>) returns (a: World, b: World)
  ensures Possible(a) && Possible(b) && a.seen == b.seen
  ensures Effect(d,a) && !Effect(d,b)
  ensures !observer(a.seen,tape) || observer(b.seen,tape)
  ensures Errors(observer,w => Effect(d,w),a,tapes) + Errors(observer,w => Effect(d,w),b,tapes) == |tapes|
{
  Outcomes(d);
  ValidEffects(d);
  var view := PublicExchange(d);
  Realize(Baseline(d),view);
  Realize(Alternative(d),view);
  a := Normal(Baseline(d),view);
  b := Normal(Alternative(d),view);
  var fact: Property := w => Effect(d,w);
  Indistinguishable(a,b,fact,observer,tape);
  RandomizedLowerBound(a,b,fact,observer,tapes);
}
