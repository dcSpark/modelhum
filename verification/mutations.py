"""Require a specific failed proof for each weakened guard in a temporary copy."""
from pathlib import Path
import subprocess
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

# Change the TypeScript input before translation. Require failure at the exact
# postconditions for the selected decisions, independent of the model edits.
with tempfile.TemporaryDirectory() as tmp:
    source = subprocess.check_output(["node", "source.mjs", "--negative"], text=True)
    changed = Path(tmp) / "Changed.dfy"
    changed.write_text(source)
    files = [str(f) for f in sorted(Path(".").glob("*.dfy"))]
    check = subprocess.run(
        ["dafny", "verify", "--cores", "2", "--verification-time-limit", "30",
         "--filter-position=Changed.dfy", *files, str(changed)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    if check.returncode != 4 or "3 errors" not in check.stdout or "timed out" in check.stdout:
        raise SystemExit(check.stdout)
    for name in ("SourceStart", "SourceKeyMatch", "SourceSignedRequestId"):
        pos = source.index("lemma " + name + "(")
        line = source.count("\n", 0, source.index("{}", pos)) + 1
        if f"Changed.dfy({line},0): Error: a postcondition could not be proved" not in check.stdout:
            raise SystemExit(check.stdout)
        print(f"{name} rejected TypeScript mutation", flush=True)

# One mutation drops the encryption key from the MAC and a second makes
# the approval encode the agent twice. Require both non-injectivity failures.
with tempfile.TemporaryDirectory() as tmp:
    source = subprocess.check_output(["node", "wire/source.mjs", "--negative"], text=True)
    changed = Path(tmp) / "WireChanged.dfy"
    changed.write_text(source)
    check = subprocess.run(
        ["dafny", "verify", "--cores", "2", "--verification-time-limit", "30",
         "--filter-position=WireChanged.dfy", *sorted(Path("wire").glob("*.dfy")), str(changed)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    if check.returncode != 4 or "2 errors" not in check.stdout or "timed out" in check.stdout:
        raise SystemExit(check.stdout)
    for name in ("KeyDocUnique", "ApprovalDocUnique"):
        pos = source.index("lemma " + name + "(")
        line = source.count("\n", 0, source.index("{", pos)) + 1
        if f"WireChanged.dfy({line},0): Error: a postcondition could not be proved" not in check.stdout:
            raise SystemExit(check.stdout)
        print(f"{name} rejected a TypeScript field substitution", flush=True)

with tempfile.TemporaryDirectory() as tmp:
    source = subprocess.check_output(["node", "groups/source.mjs", "--negative"], text=True)
    changed = Path(tmp) / "WakeChanged.dfy"
    changed.write_text(source)
    check = subprocess.run(
        ["dafny", "verify", "--cores", "2", "--verification-time-limit", "30",
         "--filter-position=WakeChanged.dfy", *sorted(Path("groups").glob("*.dfy")), str(changed)],
        stdout=subprocess.PIPE, stderr=subprocess.STDOUT, text=True,
    )
    line = len(source.splitlines())
    if check.returncode != 4 or "1 error" not in check.stdout or "timed out" in check.stdout or (
            f"WakeChanged.dfy({line},0): Error: a postcondition could not be proved" not in check.stdout):
        raise SystemExit(check.stdout)
    print("SourceWake rejected a free automated turn", flush=True)
