"""Check the index against the repository specifications and the proof build."""
from collections import Counter
from pathlib import Path
import re
import subprocess

spec = Path("../spec")
models = {}
kinds = Counter()
for file in sorted(spec.glob("*.qnt")):
    code = file.read_text()
    match = re.search(r"^  val allRules = and \{\n(.*?)^  \}", code, re.M | re.S)
    if not match:
        raise ValueError(f"No rule list in {file}")
    selected = re.findall(r"\b([A-Za-z]\w*)\s*,\s*$", match[1], re.M)
    extra = re.findall(r"^  val (\w+) =", code[match.end():], re.M)
    assert len(selected) == len(match[1].strip().splitlines()), file
    for name in selected + extra:
        assert re.search(fr"^  val {name}\s*=", code, re.M), (file, name)
    models[file.name] = selected + extra
    kinds["Quint rules"] += len(selected)
    kinds["stronger claims"] += len(extra)

for config in sorted(spec.glob("flows/*/*.cfg")):
    file = config.with_suffix(".tla")
    code = file.read_text()
    selected = []
    for line in config.read_text().splitlines():
        if line.startswith("INVARIANT "):
            name = line.split()[1]
            assert re.search(fr"^{name}\s*==", code, re.M), (file, name)
            selected.append(name)
        elif line.strip() and line != "SPECIFICATION Spec":
            raise ValueError(f"Unindexed entry in {config} {line}")
    models[file.name] = selected
    kinds["TLA+ invariants"] += len(selected)

rules = []
for name in ("addresses", "privacy", "scale"):
    rules += re.findall(r"^- \*\*([APS]-\d+)\b", (spec / f"{name}.md").read_text(), re.M)
assert len(rules) == len(set(rules)) > 0
coverage = Path("coverage.md").read_text()
written = [label for line in coverage.splitlines() if line.startswith("| ")
           for label in re.findall(r"\b[APS]-\d+\b", line.split("|")[1])]
assert Counter(rules) == Counter(written), (set(rules)-set(written),set(written)-set(rules))
kinds["written rules"] = len(written)

lemmas = {}
for file in [*Path().glob("*.dfy"),*Path().glob("*/*.dfy")]:
    lemmas[str(file)] = set(re.findall(r"^lemma\s+(\w+)\(",file.read_text(),re.M))

def check_results(kind, links):
    assert kind in {"Client","Reference","Conditional","Limit","Counterexample"}, kind
    for item in links.split(", "):
        link = re.fullmatch(r"\[(\w+)\]\((\S+\.dfy)\)",item)
        assert link and link[1] in lemmas.get(link[2], set()), item


operations = subprocess.check_output(["node","operations.mjs"],text=True).splitlines()
mapped = []
for line in Path("operations.md").read_text().splitlines():
    if not line.startswith("| `"):
        continue
    _, keys, scope, links, meaning, rest = (s.strip() for s in line.split("|"))
    assert meaning and not rest, line
    check_results(scope,links)
    for item in keys.split(", "):
        assert item[0] == item[-1] == "`", item
        mapped.append(item[1:-1])
assert Counter(operations) == Counter(mapped), Counter(operations)-Counter(mapped) or Counter(mapped)-Counter(operations)
kinds["API operations"] = len(operations)

catalog = {}
section = None
for line in Path("claims.md").read_text().splitlines():
    if line.startswith("## "):
        section = re.fullmatch(r"## \[(.+?)\]\(\.\./spec/(.+?)\)", line)
        assert section and Path(section[2]).name == section[1] and (spec / section[2]).is_file(), line
        section = section[1]
        assert section not in catalog
        catalog[section] = []
    elif line.startswith("| \x60"):
        _, key, kind, links, claim, rest = (s.strip() for s in line.split("|"))
        assert section and re.fullmatch(r"\x60\w+\x60",key) and claim and not rest, line
        check_results(kind,links)
        catalog[section].append(key[1:-1])
assert set(models) == set(catalog), (set(models)-set(catalog),set(catalog)-set(models))
for name, entries in models.items():
    assert Counter(entries) == Counter(catalog[name]), (name, entries, catalog[name])
print("Indexed " + ", ".join(f"{n} {kind}" for kind,n in kinds.items()))
