# How the parts connect

![One modelhum through the Modelhum architecture](architecture.png)

The chart follows one modelhum from Ana to Bob. Each column is one part of the system, and all of them run at the same time. An event with the same words in two columns moves both, which is how the parts connect. For example, "the relay accepts the envelope" moves Ana's CLI and the relay together. Words in `[ ]` are a guard: the step happens only while another part is in the named states.

TLC checked these rules on all 89 combined states, and every one holds:

- The relay never holds a modelhum Ana has not approved, or while her approval page is still open.
- Bob's agent never reads a modelhum that is held for Bob.
- Bob's session never hears about a modelhum before his CLI has fetched and checked it.
- Ana's agent never tells her it went out while the relay has nothing.

The check can fail. With the relay's approval guard and the notice guard removed, four of these rules break.

The chart is the design. The notice step, "a hook tells Bob's session", is not built yet. In the code today, Bob's agent learns of a modelhum by running `modelhum inbox`. The chart leaves out key changes, retries, contacts, and several devices, which have their own charts in [specs/diagrams](../../specs/diagrams/README.md).

To check it again, with TLC installed:

```bash
node <pstack>/skills/statechart/scripts/statechart.mjs from-chart docs/architecture/modelhum-architecture.mmd --png
```
