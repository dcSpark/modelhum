"""Require a specific failed proof for each weakened guard in a temporary copy."""
from pathlib import Path
import subprocess
import sys
import tempfile

cases = [
    ("groups/Positions", "m.positions[note.id] == note.seqno", "true", "PositionStep"),
    ("Admission", "r.wireId == q.nonce", "true", "AdmitSelected"),
    ("RoomDelivery", "k.sign == p.keys.sign || k.box == p.keys.box", "k.sign == p.keys.sign", "RoomHold"),
    ("Expiry", "(l.device == 0 || l.device == device)", "true", "ClaimEligibility"),
    ("History", "case ReceiveList(_) => v", "case ReceiveList(ids) => if v.file.Corrupt? then v else v.(file:=HistoryFile(v.file.hidden*ids))", "NoRemoteExpiry"),
    ("JoinOwnership", "if Owns(s,p) then Enrollment", "if s.configured.NoWork? then Enrollment", "EnrollmentStep"),
    ("directory/Link", "Position(request,a.agent) > previous", "Position(request,a.agent) >= previous", "Subsequence"),
    ("limits/Experiments", "issued := a.issued + {AtAddress", "seen := a.seen+[Clock(13)],issued := a.issued + {AtAddress", "FreshStatementPair"),
    ("wire/Strings", "b == 34 || b == 92", "b == 34", "OneByte"),
    ("Locks", "CanRecover(k in s.exited)", "true", "LockStep"),
    ("Locks", "k in s.observed && s.marker == k then", "k in s.observed then", "LockStep"),
    ("Types", "expected.sign == offered.sign", "true", "RequestOrigin"),
    ("Types", "expected.box == offered.box", "true", "RequestOrigin"),
    ("Types", "other && compared && age", "other && age", "Preservation"),
    ("Types", "!sender && !w.silent", "!w.silent", "Preservation"),
    ("Pairing", "&& !Used(t,a.req.ticket)", "", "Preservation"),
    ("Knowledge", "{e.offered.box}", "{e.offered.box,Foreign(0)}", "Preservation"),
    ("Protocol", "&& ExtendsViews(t,p,h)", "", "LocalRollback"),
]

# Only load a changed proof and its dependencies for a negative run. The
# positive build already verified the whole program, including witnesses.
core = ["Boundary", "Encoding", "Knowledge", "Pairing", "Protocol", "Rooms", "Security", "Trust", "Types"]

for name, before, after, proof in cases:
    with tempfile.TemporaryDirectory() as tmp:
        original = Path(name + ".dfy")
        text = original.read_text()
        assert text.count(before) == 1, before
        changed = Path(tmp) / original.name
        changed.write_text(text.replace(before, after))
        modules = {
            "groups/Positions": [name],
            "Admission": [*core, "RoomPackets", "Lifecycle", name],
            "RoomDelivery": [f.stem for f in sorted(Path(".").glob("*.dfy"))],
            "Locks": ["Locks"], "Expiry": ["Types", "Expiry", "JoinCodec"] + [m for m in core if m != "Types"],
            "History": [*core, "History"], "JoinOwnership": [*core, "JoinCodec", "JoinOwnership"],
            "directory/Link": [name], "limits/Experiments": ["limits/Observation", name], "wire/Strings": [name],
        }.get(name, core)
        assert name in modules
        files = [str(changed) if f == name else f + ".dfy" for f in modules]
        result = subprocess.run(
            ["dafny", "verify", "--cores", "2", "--verification-time-limit", "30",
             "--filter-symbol=" + proof, *files],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        log = result.stdout
        failure = any(s in log for s in ("postcondition could not be proved", "assertion might not hold",
                                         "precondition for this call could not be proved"))
        if result.returncode != 4 or not failure or "timed out" in log or "inconclusive" in log:
            raise SystemExit(f"Unexpected result for {before!r} ({result.returncode})\n{log}")
        print(f"{proof} rejected mutation of {before!r}", flush=True)

# A translation or parse failure is not a successful negative test.
# Require the verifier to reject exactly the affected postconditions.
source_tests = [
    (".", ["SourceStart", "SourceKeyMatch", "SourceSignedRequestId", "SourceSight", "SourceSender", "SourceDirectInstruction", "SourceRoomInstruction",
           "SourceComparedChannelPeer", "SourceHideTrustOffer", "SourceRejectHeldEnd"]),
    ("directory", ["SourceContactDecision"]),
    ("wire", ["KeyDocUnique", "ApprovalDocUnique", "PetitionDocUnique"]),
    ("flows", ["SourceAlphabet"]),
    ("local", ["SourceAutoUpdate"]),
    ("groups", ["SourceWake"]),
    ("service", ["SourceReply", "SourceForgetAnswer"]),
    ("authority", ["SourceRelease"]),
]
for directory, claims in source_tests:
    root = Path(directory)
    with tempfile.TemporaryDirectory() as tmp:
        source = subprocess.check_output(["node", str(root / "source.mjs"), "--negative"], text=True)
        changed = Path(tmp) / "Changed.dfy"
        changed.write_text(source)
        check = subprocess.run(
            ["dafny", "verify", "--cores", "2", "--verification-time-limit", "30",
             "--filter-position=Changed.dfy", *sorted(root.glob("*.dfy")), str(changed)],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        log = check.stdout
        if (check.returncode != 4 or f", {len(claims)} error" not in log
                or "timed out" in log or "inconclusive" in log):
            raise SystemExit(log)
        for name in claims:
            start = source.index("lemma " + name + "(")
            line = source.count("\n", 0, source.index("\n{", start)) + 2
            if f"Changed.dfy({line},0): Error: a postcondition could not be proved" not in log:
                raise SystemExit(log)
            print(f"{name} rejected TypeScript mutation", flush=True)

# Mutate dependencies at the boundaries of the combined execution.
# The positive build verifies all modules without any symbol filters.
assembled = Path(sys.argv[1])
system = assembled / "Composition.dfy"
boundaries = [
    ("PrintedBinding", "a[..20] == b[..20] ==> l.maker.sign+l.maker.box == l.answer.sign+l.answer.box", "true"),
    ("DecodedRequest", "M.Serialize(M.RequestDoc(packet.original)) == M.Serialize(M.RequestDoc(packet.received))", "true"),
    ("SameDocuments", "x.keys == Written(f,p.keys)\n}", "x.keys.sign == Written(f,p.keys).sign\n}"),
    ("BeforeExec", "==> StartRequest(m) in s.log.committed", "==> true"),
    ("RecordRelease", "  W.Apply(a.host,W.Release(q,a.worker))\n}", "  a.host\n}"),
    ("Opening", "C.LocalOnly(c.recipients) && Opaque(c,x) && Opaque(c,y)", "Opaque(c,x) && Opaque(c,y)"),
    ("SameReport", "e.Relay? || PrivateStep(e,who)", "e.Relay?"),
    ("Routed", "n.mark.epoch == |view| && G.Valid(n.mark)", "G.Valid(n.mark)"),
]
for proof, original, weaker in boundaries:
    with tempfile.TemporaryDirectory() as tmp:
        source = system.read_text()
        assert source.count(original) == 1
        changed = Path(tmp) / "Weakened.dfy"
        changed.write_text(source.replace(original, weaker))
        dependencies = sorted(p for p in assembled.glob("*.dfy") if p != system)
        result = subprocess.run(
            ["dafny", "verify", "--cores", "2", "--verification-time-limit", "30",
             "--filter-symbol=" + proof, *dependencies, str(changed)],
            stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
        )
        log = result.stdout
        failed = any(text in log for text in ("postcondition could not be proved",
                     "precondition for this call could not be proved", "assertion might not hold"))
        if (result.returncode != 4 or "Weakened.dfy(" not in log or not failed
                or "timed out" in log or "inconclusive" in log):
            raise SystemExit(f"Unexpected result for {proof}\n{log}")
        print(f"{proof} rejected composition mutation",flush=True)
