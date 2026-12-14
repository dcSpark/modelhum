"""Require a specific failed proof for each weakened guard in a temporary copy."""
from pathlib import Path
import subprocess
import tempfile

cases = [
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
        modules = ["Locks"] if name == "Locks" else core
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
# postconditions for both selected decisions, independent of the model edits.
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
    if check.returncode != 4 or "2 errors" not in check.stdout or "timed out" in check.stdout:
        raise SystemExit(check.stdout)
    for name in ("SourceStart", "SourceKeyMatch"):
        pos = source.index("lemma " + name + "(")
        line = source.count("\n", 0, source.index("{}", pos)) + 1
        if f"Changed.dfy({line},0): Error: a postcondition could not be proved" not in check.stdout:
            raise SystemExit(check.stdout)
        print(f"{name} rejected TypeScript mutation", flush=True)
