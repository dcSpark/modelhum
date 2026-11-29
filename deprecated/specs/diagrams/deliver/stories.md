## 1. On the relay once: Status says failed

Rule broken: modelhum status never says a send failed while the relay holds that message.
In the model, one step leads into this bug: "the retry reaches the relay". The steps below are the shortest path that TLC found.

0. Start: Not on the relay: Sending
1. The relay stores it, the answer is lost. Now: On the relay once: Sending
2. The retry reaches the relay. Now: On the relay once: Status says failed

With draft 2, step 2 (the retry reaches the relay) takes you to: On the relay once: Status says sent.

## 2. On the relay once: Status says not sent

Rule broken: modelhum status never says a send failed while the relay holds that message.
In the model, one step leads into this bug: "10 minutes pass". The steps below are the shortest path that TLC found.

0. Start: Not on the relay: Sending
1. The relay stores it, the answer is lost. Now: On the relay once: Sending
2. The CLI process dies. Now: On the relay once: Sending, the CLI stopped
3. 10 minutes pass. Now: On the relay once: Status says not sent

With draft 2, step 3 (10 minutes pass) cannot happen, so you stay at: On the relay once: Sending, the CLI stopped.

## 3. On the relay twice: Sending

Rule broken: Your colleague gets each modelhum once, however often the CLI retries.
In the model, one step leads into this bug: "the relay stores it, the answer is lost".

0. Start: Not on the relay: Sending
1. The relay stores it, the answer is lost. Now: On the relay once: Sending
2. The retry reaches the relay. Now: On the relay once: Status says failed
3. You approve the draft again. Now: On the relay once: Sending
4. The relay stores it, the answer is lost. Now: On the relay twice: Sending

With draft 2, step 2 (the retry reaches the relay) takes you to: On the relay once: Status says sent.

## 4. On the relay twice: Status says sent

Rule broken: Your colleague gets each modelhum once, however often the CLI retries.
In the model, one step leads into this bug: "the relay stores it and answers".

0. Start: Not on the relay: Sending
1. The relay stores it, the answer is lost. Now: On the relay once: Sending
2. The retry reaches the relay. Now: On the relay once: Status says failed
3. You approve the draft again. Now: On the relay once: Sending
4. The relay stores it and answers. Now: On the relay twice: Status says sent

With draft 2, step 2 (the retry reaches the relay) takes you to: On the relay once: Status says sent.
