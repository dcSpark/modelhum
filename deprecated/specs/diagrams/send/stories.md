## 1. Draft as scanned: Sent without your approval

Rule broken: Nothing leaves your machine unless you approved it in person.
In the model, one step leads into this bug: "the CLI sends".

0. Start: Before the draft: Nothing drafted
1. The agent writes the draft. Now: Draft as scanned: Drafted
2. The agent runs modelhum send. Now: Draft as scanned: Waiting for your approval
3. The agent approves through the page link or a fake terminal. Now: Draft as scanned: The agent approved
4. The CLI sends. Now: Draft as scanned: Sent without your approval

With draft 2, step 3 (the agent approves through the page link or a fake terminal) cannot happen, so you stay at: Draft as scanned: Waiting for your approval.

## 2. Draft as scanned: You approved, nothing went out

Rule broken: If you approved a send and nothing went out, you are told so.
In the model, one step leads into this bug: "the confirmation process dies".

0. Start: Before the draft: Nothing drafted
1. The agent writes the draft. Now: Draft as scanned: Drafted
2. The agent runs modelhum send. Now: Draft as scanned: Waiting for your approval
3. You approve the send. Now: Draft as scanned: You approved
4. The confirmation process dies. Now: Draft as scanned: You approved, nothing went out

With draft 2 you see the same states and steps, yet the rule holds, so the state labels do not show what draft 2 changes.

## 3. Draft rewritten after the scan: Sent without your approval

Rule broken: Nothing leaves your machine unless you approved it in person.
In the model, one step leads into this bug: "the CLI sends". The steps below are the shortest path that TLC found.

0. Start: Before the draft: Nothing drafted
1. The agent writes the draft. Now: Draft as scanned: Drafted
2. The draft and its hash are rewritten. Now: Draft rewritten after the scan: Drafted
3. The agent runs modelhum send. Now: Draft rewritten after the scan: Waiting for your approval
4. The agent approves through the page link or a fake terminal. Now: Draft rewritten after the scan: The agent approved
5. The CLI sends. Now: Draft rewritten after the scan: Sent without your approval

With draft 2, step 4 (the agent approves through the page link or a fake terminal) cannot happen, so you stay at: Draft rewritten after the scan: Waiting for your approval.

## 4. Draft rewritten after the scan: Sent text that was never scanned

Rule broken: When you approve, what leaves your machine is exactly what the page showed you, and the CLI scanned that text for secrets.
In the model, one step leads into this bug: "the CLI sends".

0. Start: Before the draft: Nothing drafted
1. The agent writes the draft. Now: Draft as scanned: Drafted
2. The draft and its hash are rewritten. Now: Draft rewritten after the scan: Drafted
3. The agent runs modelhum send. Now: Draft rewritten after the scan: Waiting for your approval
4. You approve the send. Now: Draft rewritten after the scan: You approved
5. The CLI sends. Now: Draft rewritten after the scan: Sent text that was never scanned

With draft 2, step 5 (the CLI sends) takes you to: Draft rewritten after the scan: Sent what you approved.

## 5. Draft rewritten after the scan: Sent text you never saw

Rule broken: When you approve, what leaves your machine is exactly what the page showed you, and the CLI scanned that text for secrets.
In the model, one step leads into this bug: "the CLI sends".

0. Start: Before the draft: Nothing drafted
1. The agent writes the draft. Now: Draft as scanned: Drafted
2. The agent runs modelhum send. Now: Draft as scanned: Waiting for your approval
3. The draft and its hash are rewritten. Now: Draft rewritten after the scan: Waiting for your approval
4. You approve the send. Now: Draft rewritten after the scan: You approved
5. The CLI sends. Now: Draft rewritten after the scan: Sent text you never saw

With draft 2, step 5 (the CLI sends) takes you to: Draft rewritten after the scan: Sent what you approved.

## 6. Draft rewritten after the scan: You approved, nothing went out

Rule broken: If you approved a send and nothing went out, you are told so.
In the model, one step leads into this bug: "the confirmation process dies". The steps below are the shortest path that TLC found.

0. Start: Before the draft: Nothing drafted
1. The agent writes the draft. Now: Draft as scanned: Drafted
2. The draft and its hash are rewritten. Now: Draft rewritten after the scan: Drafted
3. The agent runs modelhum send. Now: Draft rewritten after the scan: Waiting for your approval
4. You approve the send. Now: Draft rewritten after the scan: You approved
5. The confirmation process dies. Now: Draft rewritten after the scan: You approved, nothing went out

With draft 2 you see the same states and steps, yet the rule holds, so the state labels do not show what draft 2 changes.
