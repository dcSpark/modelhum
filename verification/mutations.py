"""Require a specific failed proof for each weakened guard in a temporary copy."""
from pathlib import Path
import subprocess
import tempfile

cases = [
    ("Types", "expected.sign == offered.sign", "true", "RequestOrigin"),
    ("Types", "expected.box == offered.box", "true", "RequestOrigin"),
    ("Types", "other && compared && age", "other && age", "Preservation"),
    ("Types", "!sender && !w.silent", "!w.silent", "Preservation"),
    ("Pairing", "&& !Used(t,a.req.ticket)", "", "Preservation"),
    ("Knowledge", "{e.offered.box}", "{e.offered.box,Foreign(0)}", "Preservation"),
    ("Protocol", "&& ExtendsViews(t,p,h)", "", "LocalRollback"),
]

for name, before, after, proof in cases:
    with tempfile.TemporaryDirectory() as tmp:
        original = Path(name + ".dfy")
        text = original.read_text()
        assert text.count(before) == 1, before
        changed = Path(tmp) / original.name
        changed.write_text(text.replace(before, after))
        files = [str(changed if f == original else f) for f in sorted(Path(".").glob("*.dfy"))]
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
