# Modelhum specs

Modelhum lets a developer's coding agent brief a colleague's agent and answer its questions, with a person approving everything that leaves a machine with a passkey. "Modelhum" is a working name (Q-1).

Status: draft 2. Two adversarial reviewers and TLA+ models of each flow found real bugs in the first draft. This draft fixes them, and the diagrams show each bug next to its fix.

## Read in this order

1. [brief.md](brief.md) covers the problem, who it is for, what the MVP must prove, and how the original recording maps to the specs.
2. [stories/README.md](stories/README.md) lists the user stories, one file each, with acceptance criteria and the requirements they trace to.
3. [mvp.md](mvp.md) is the MVP reference: data model, state machines, wire format, requirements with acceptance tests, API, CLI, limits, and build order.
4. [security.md](security.md) holds the threat model: the trust boundary, invariants, threats, controls, the guard classifier plan, and the security tests.
5. [diagrams/README.md](diagrams/README.md) shows each flow as TLC checked it, with every first-draft bug as a numbered path and how draft 2 fixes it.
6. [v1.md](v1.md) covers what v1 adds on top of the MVP: context packs, grants, auto-answers, devices, handles, organizations, the macOS approver, and MCP.
7. [decisions.md](decisions.md) explains why, with the alternatives considered, and the open questions with their defaults.
8. [prior-art.md](prior-art.md) compares Modelhum with similar products and standards, and summarizes the Shinkai whitepapers.

## Ids

Every requirement, story, threat, control, invariant, decision, and question has a stable id that other pages cite.

| Prefix | Meaning | Lives in |
| --- | --- | --- |
| `US-<n>` | User story | stories/ |
| `MVP-<AREA>-<n>` | MVP requirement | mvp.md |
| `V1-<AREA>-<n>` | v1 requirement | v1.md |
| `I-<n>` | Invariant | security.md |
| `T-<n>` | Threat | security.md |
| `C-<n>` | Control | security.md |
| `D-<n>` | Decision | decisions.md |
| `Q-<n>` | Open question | decisions.md |

## Check the specs

`check.py` fails when the specs stop tracing end to end. It checks these rules:

- Every id is unique, and every cited id exists.
- Every requirement has an acceptance test, and a lead-in such as "All of these hold." has bullets under it.
- Every v1 requirement names the MVP requirement it extends.
- Every threat has a control. Every control answers a threat and has a requirement in its phase. No MVP requirement implements a v1 control.
- Every invariant names its test.
- Every story has a phase, a test status, and at least one requirement, and an MVP story cites an MVP requirement.
- Every relative link resolves.

It also lists the requirements that no story cites. Those are mostly relay internals with no user-visible behavior of their own.

Run it after any edit:

```bash
python3 -I specs/check.py
```

## Rebuild the diagrams

`models/build.sh` runs TLC on every model, redraws every chart, and rewrites [diagrams/README.md](diagrams/README.md). It fails when the first draft breaks a different set of rules than expected, or when draft 2 breaks any rule. It needs node, Java, TLC 1.7.4, and the pstack statechart skill (see the comments at the top of the script).

```bash
TLA2TOOLS=/path/to/tla2tools.jar bash specs/models/build.sh
```
