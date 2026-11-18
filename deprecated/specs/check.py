"""Checks that the specs and user stories in this folder trace end to end.

Run: python3 -I specs/check.py
Exit code 0 means every rule passed.
"""

import pathlib
import re
import sys

ROOT = pathlib.Path(__file__).resolve().parent
ID = r"(?:MVP|V1)-[A-Z]+-\d+|US-\d+|[TCIDQ]-\d+"
HEADING = re.compile(rf"^#{{1,5}} ({ID})\b(.*)$")
REF = re.compile(rf"\b({ID})\b")
FIELD = re.compile(r"^\*\*([A-Z][a-z]+(?: [a-z]+)*)\.\*\*\s*(.*)$")
LINK = re.compile(r"\]\(([^)#\s]+)(?:#[^)]*)?\)")
PLACEHOLDER = re.compile(r"^(tbd|todo|tba|\.\.\.|\?+|-+)\.?$", re.IGNORECASE)
LEAD_IN = re.compile(r"^all of these hold\.?$", re.IGNORECASE)

REQUIRED_FIELDS = {
	"MVP": ["Acceptance"],
	"V1": ["Acceptance", "Extends"],
	"T": ["Controls", "Residual"],
	"C": ["Phase", "Verify"],
	"I": ["Held by", "Test"],
	"D": ["Status", "Alternatives"],
	"Q": ["Default"],
	"US": ["Phase", "Requirements", "Tests"],
}


def kind(item_id):
	return item_id.split("-")[0]


def documents():
	return sorted(ROOT.glob("*.md")) + sorted((ROOT / "stories").glob("*.md"))


def parse():
	items, refs, links = {}, [], []
	for path in documents():
		current, fenced = None, False
		for n, line in enumerate(path.read_text().splitlines(), 1):
			if line.startswith("```"):
				fenced = not fenced
				continue
			if fenced:
				continue
			heading = HEADING.match(line)
			if heading:
				item_id = heading.group(1)
				if item_id in items:
					sys.exit(f"{path.relative_to(ROOT)}:{n} duplicate id {item_id}")
				current = {"id": item_id, "file": str(path.relative_to(ROOT)), "line": n, "fields": {}, "bullets": {}, "last": None}
				items[item_id] = current
				continue
			if line.startswith("#"):
				current = None
			field = FIELD.match(line)
			if field and current:
				current["fields"][field.group(1)] = field.group(2).strip()
				current["last"] = field.group(1)
			elif current and current["last"] and line.startswith("- "):
				current["bullets"][current["last"]] = current["bullets"].get(current["last"], 0) + 1
			for ref in REF.findall(line):
				refs.append((str(path.relative_to(ROOT)), n, ref))
			for target in LINK.findall(line):
				if not re.match(r"^[a-z]+:", target):
					links.append((path, n, target))
	return items, refs, links


def ids_in(text):
	return REF.findall(text or "")


def main():
	items, refs, links = parse()
	errors = []

	def fail(item, message):
		errors.append(f"{item['file']}:{item['line']} {item['id']} {message}")

	for item in items.values():
		for name in REQUIRED_FIELDS[kind(item["id"])]:
			value = item["fields"].get(name)
			if not value:
				fail(item, f"is missing **{name}.**")
			elif PLACEHOLDER.match(value):
				fail(item, f"has a placeholder in **{name}.**")
			elif LEAD_IN.match(value) and not item["bullets"].get(name):
				fail(item, f"says \"{value}\" in **{name}.** but lists nothing under it")

	for file, n, ref in refs:
		if ref not in items:
			errors.append(f"{file}:{n} references {ref}, which is not defined")

	for path, n, target in links:
		if not (path.parent / target).exists():
			errors.append(f"{path.relative_to(ROOT)}:{n} links to {target}, which does not exist")

	implemented_by = {}
	for item in items.values():
		if kind(item["id"]) in ("MVP", "V1"):
			for control in ids_in(item["fields"].get("Implements")):
				implemented_by.setdefault(control, []).append(item["id"])

	for item in items.values():
		k, f = kind(item["id"]), item["fields"]
		if k == "V1":
			extends = f.get("Extends", "")
			if extends != "none" and not any(kind(x) == "MVP" for x in ids_in(extends)):
				fail(item, "**Extends.** must name an MVP requirement or say none")
		if k == "MVP":
			for control in ids_in(f.get("Implements")):
				if control in items and items[control]["fields"].get("Phase") == "V1":
					fail(item, f"is an MVP requirement but implements {control}, a V1 control")
		if k == "T" and not any(kind(x) == "C" for x in ids_in(f.get("Controls"))):
			fail(item, "has no control")
		if k == "I" and not any(kind(x) == "C" for x in ids_in(f.get("Held by"))):
			fail(item, "is held by no control")
		if k == "C":
			phase = f.get("Phase")
			if phase not in ("MVP", "V1"):
				fail(item, "**Phase.** must be MVP or V1")
				continue
			allowed = ("MVP",) if phase == "MVP" else ("MVP", "V1")
			owners = [r for r in implemented_by.get(item["id"], []) if kind(r) in allowed]
			if not owners:
				fail(item, f"is a {phase} control but no {' or '.join(allowed)} requirement implements it")
		if k == "US":
			phase = f.get("Phase")
			cited = [x for x in ids_in(f.get("Requirements")) if kind(x) in ("MVP", "V1")]
			if phase not in ("MVP", "V1"):
				fail(item, "**Phase.** must be MVP or V1")
			elif not cited:
				fail(item, "cites no requirement")
			elif phase == "MVP" and not any(kind(x) == "MVP" for x in cited):
				fail(item, "is an MVP story but cites no MVP requirement")

	threatened = {c for t in items.values() if kind(t["id"]) == "T" for c in ids_in(t["fields"].get("Controls"))}
	for item in items.values():
		if kind(item["id"]) == "C" and item["id"] not in threatened:
			fail(item, "answers no threat")

	in_stories = {x for s in items.values() if kind(s["id"]) == "US" for x in ids_in(s["fields"].get("Requirements"))}
	no_story = sorted((i for i in items if kind(i) in ("MVP", "V1") and i not in in_stories), key=lambda i: (kind(i), i))

	counts = {}
	for item in items.values():
		counts[kind(item["id"])] = counts.get(kind(item["id"]), 0) + 1
	print(" ".join(f"{k}={counts.get(k, 0)}" for k in REQUIRED_FIELDS))
	if no_story:
		print(f"requirements no story cites ({len(no_story)}): {', '.join(no_story)}")
	for error in errors:
		print(error)
	print("FAIL" if errors else "PASS")
	return 1 if errors else 0


if __name__ == "__main__":
	sys.exit(main())
