// The random machine id is chosen on creation. Polling does not hold the
// config lock. Only transitions under that lock change the saved request.
datatype Work = Waiting(file: PendingFile) | NoWork
datatype Enrollment = Enrollment(used: set<nat>, pending: Work, configured: Work)
datatype JobStep =
  StartJob(file: PendingFile) | RetryJob(file: PendingFile, replacement: PendingFile)
  | ClearJob(file: PendingFile) | AcceptJob(file: PendingFile, approved: bool)
  | EraseSetup | InterruptJob | InstallOther(file: PendingFile)

function Generation(p: PendingFile): nat { p.mine.route.machine }

predicate Owns(s: Enrollment, p: PendingFile) {
  s.configured.NoWork? && s.pending == Waiting(p)
}

predicate UniqueGeneration(s: Enrollment) {
  (s.pending.Waiting? ==> Generation(s.pending.file) in s.used && s.configured.NoWork?) &&
  (s.configured.Waiting? ==> Generation(s.configured.file) in s.used)
}

function LiveIds(s: Enrollment): set<nat> {
  (if s.pending.Waiting? then {Generation(s.pending.file)} else {}) +
  (if s.configured.Waiting? then {Generation(s.configured.file)} else {})
}

function RetiredIds(s: Enrollment): set<nat> { s.used - LiveIds(s) }

function ApplyJob(s: Enrollment, op: JobStep): Enrollment {
  match op
    case StartJob(p) =>
      if s.configured.NoWork? && Generation(p) !in s.used
      then Enrollment(s.used + {Generation(p)},Waiting(p),NoWork)
      else s
    case RetryJob(p,q) =>
      if Owns(s,p) && Generation(q) == Generation(p) && q.mine.pair == p.mine.pair &&
        q.mine.route.invite == p.mine.route.invite && p.maker == q.maker &&
        q.mine.program == p.mine.program && q.mine.route.agent == p.mine.route.agent && p.relay == q.relay
      then s.(pending := Waiting(q)) else s
    case ClearJob(p) => if Owns(s,p) then s.(pending := NoWork) else s
    case AcceptJob(p,ok) =>
      if Owns(s,p) then Enrollment(s.used,NoWork,if ok && p.hasId then Waiting(p) else NoWork)
      else s
    case EraseSetup => Enrollment(s.used,NoWork,NoWork)
    case InterruptJob => s
    case InstallOther(p) =>
      if s.configured.NoWork? && Generation(p) !in s.used
      then Enrollment(s.used+{Generation(p)},NoWork,Waiting(p)) else s
}

lemma EnrollmentStep(s: Enrollment, op: JobStep)
  requires UniqueGeneration(s)
  ensures UniqueGeneration(ApplyJob(s,op))
  ensures RetiredIds(s) <= RetiredIds(ApplyJob(s,op))
  ensures op.EraseSetup? ==> LiveIds(s) <= RetiredIds(ApplyJob(s,op))
  ensures op.AcceptJob? && ApplyJob(s,op).configured != s.configured ==>
    op.approved && op.file.hasId && Owns(s,op.file) && ApplyJob(s,op).configured == Waiting(op.file)
  ensures (op.AcceptJob? || op.ClearJob? || op.RetryJob?) && !Owns(s,op.file) ==> ApplyJob(s,op) == s
{
  match op {
    case StartJob(p) =>
    case RetryJob(p,q) =>
    case ClearJob(p) =>
    case AcceptJob(p,ok) =>
    case EraseSetup =>
    case InterruptJob =>
    case InstallOther(p) =>
  }
}

ghost function JobsAfter(s: Enrollment, ops: seq<JobStep>): Enrollment
  decreases |ops|
{
  if |ops| == 0 then s else JobsAfter(ApplyJob(s,ops[0]),ops[1..])
}

lemma RetirementInvariant(s: Enrollment, ops: seq<JobStep>)
  requires UniqueGeneration(s)
  ensures UniqueGeneration(JobsAfter(s,ops))
  ensures RetiredIds(s) <= RetiredIds(JobsAfter(s,ops))
  decreases |ops|
{
  if |ops| != 0 {
    EnrollmentStep(s,ops[0]);
    RetirementInvariant(ApplyJob(s,ops[0]),ops[1..]);
  }
}

lemma NoReenrollment(s: Enrollment, p: PendingFile, ops: seq<JobStep>, valid: bool)
  requires UniqueGeneration(s) && Owns(s,p)
  ensures var later := JobsAfter(ApplyJob(s,EraseSetup),ops);
    !Owns(later,p) && later.configured != Waiting(p) &&
    ApplyJob(later,AcceptJob(p,valid)) == later && ApplyJob(later,ClearJob(p)) == later
{
  EnrollmentStep(s,EraseSetup);
  var cleared := ApplyJob(s,EraseSetup);
  RetirementInvariant(cleared,ops);
  var later := JobsAfter(cleared,ops);
  assert Generation(p) in RetiredIds(later);
  EnrollmentStep(later,AcceptJob(p,valid));
  EnrollmentStep(later,ClearJob(p));
}

lemma CheckedInstall(s: Enrollment, p: PendingFile, a: Approval, t: Trace, wire: Recipe)
  requires Run(t) && p.id == a.id && p.maker == a.signer.keys
  requires RequestProjection(p.mine,a.signer.addr.account) == a.req
  requires Pending(t,a) && Learn(t,wire) == Signature(a.signer.keys.sign,Publish(a))
  requires UniqueGeneration(s)
  requires ApplyJob(s,AcceptJob(p,true)).configured != s.configured
  ensures Owns(s,p) && Publish(a) in t && PinBeforeSend(a) in t && Consent(a) in t
  ensures Genuine(a.signer) && Genuine(a.req.newcomer) && p.mine.pair == a.req.newcomer.keys
{
  EnrollmentStep(s,AcceptJob(p,true));
  ResumeSigned(t,p,a,wire);
}
