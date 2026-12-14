"""Place all proof families in one Dafny program with separate namespaces."""
from pathlib import Path
import re
import subprocess
import sys

families = {
    ".": "Transcript",
    "authority": "Watchers",
    "directory": "Directory",
    "flows": "Display",
    "groups": "RoomRouting",
    "limits": "Limits",
    "local": "Local",
    "service": "Service",
    "wire": "Messages",
    "composition": "Composition",
}
out = Path(sys.argv[1])
out.mkdir(exist_ok=True)
imports = {"C": "Transcript", "W": "Watchers", "G": "RoomRouting", "M": "Messages", "D": "Display"}
seen = set()
for folder, name in families.items():
    root = Path(folder)
    files = sorted(root.glob("*.dfy"))
    if not files:
        raise ValueError(folder)
    seen.update(files)
    lines = ["module " + name + " {"]
    if folder == "composition":
        lines.extend("import " + alias + " = " + target for alias, target in imports.items())
    for file in files:
        lines.extend(["// " + str(file), file.read_text()])
    source = root / "source.mjs"
    if source.exists():
        lines.append(subprocess.check_output(["node",str(source)],text=True))
    lines.extend(["}", ""])
    document = "\n".join(lines)
    if re.search(r"\b(assume|expect|include|extern|axiom|admit)\b|\{\s*:", document):
        raise ValueError(f"Unexpected proof directive in {name}")
    (out / f"{name}.dfy").write_text(document)

missing = set(Path().rglob("*.dfy")) - seen
if missing:
    raise ValueError(f"Uncompiled proof files {missing}")
