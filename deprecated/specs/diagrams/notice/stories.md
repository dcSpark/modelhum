## 1. Stored, not announced: No session open

Rule broken: Once things settle, you have heard about every modelhum that reached your machine: a desktop notification or your session told you, unless you already read it.
In the model, one step leads into this bug: "the watcher restarts".

0. Start: No modelhum yet: No session open
1. A colleague sends you a modelhum. Now: On the relay: No session open
2. The watcher stores it. Now: Stored, not announced: No session open
3. The watcher crashes. Now: Stored, not announced, watcher crashed: No session open
4. The watcher restarts. Now: Stored, not announced: No session open

With draft 2, step 2 (the watcher stores it) happens as "the watcher stores and announces it" and takes you to: Stored and announced: No session open.

## 2. Stored, not announced: Session idle, no waiter

Rule broken: Once things settle, an idle open session that has not heard about an unread modelhum has a waiter ready to wake it.
In the model, 2 different steps lead into this bug: "the watcher restarts" and "you press Esc". The steps below are the shortest path that TLC found.

0. Start: No modelhum yet: No session open
1. A colleague sends you a modelhum. Now: On the relay: No session open
2. You open a session. Now: On the relay: Session idle, no waiter
3. The watcher stores it. Now: Stored, not announced: Session idle, no waiter
4. The watcher crashes. Now: Stored, not announced, watcher crashed: Session idle, no waiter
5. The watcher restarts. Now: Stored, not announced: Session idle, no waiter

With draft 2, step 2 (you open a session) takes you to: On the relay: Session idle, waiter armed.

## 3. Stored and announced: Session busy, told twice

Rule broken: Your session hears about each modelhum only once.
In the model, 2 different steps lead into this bug: "you send a prompt" and "the waiter wakes the session". The steps below are the shortest path that TLC found.

0. Start: No modelhum yet: No session open
1. A colleague sends you a modelhum. Now: On the relay: No session open
2. The watcher stores it. Now: Stored, not announced: No session open
3. The watcher announces it. Now: Stored and announced: No session open
4. You open a session. Now: Stored and announced: Session idle, no waiter, told
5. You send a prompt. Now: Stored and announced: Session busy, told twice

With draft 2, step 2 (the watcher stores it) happens as "the watcher stores and announces it" and takes you to: Stored and announced: No session open.

## 4. Stored, not announced: Session idle, no waiter

Rule broken: Once things settle, you have heard about every modelhum that reached your machine: a desktop notification or your session told you, unless you already read it.
In the model, 2 different steps lead into this bug: "the watcher restarts" and "you press Esc". The steps below are the shortest path that TLC found.

0. Start: No modelhum yet: No session open
1. A colleague sends you a modelhum. Now: On the relay: No session open
2. You open a session. Now: On the relay: Session idle, no waiter
3. The watcher stores it. Now: Stored, not announced: Session idle, no waiter
4. The watcher crashes. Now: Stored, not announced, watcher crashed: Session idle, no waiter
5. The watcher restarts. Now: Stored, not announced: Session idle, no waiter

With draft 2, step 2 (you open a session) takes you to: On the relay: Session idle, waiter armed.

## 5. Stored and announced: Session idle, no waiter

Rule broken: Once things settle, an idle open session that has not heard about an unread modelhum has a waiter ready to wake it.
In the model, 3 different steps lead into this bug: "the watcher announces it", "the watcher restarts", and "you press Esc". The steps below are the shortest path that TLC found.

0. Start: No modelhum yet: No session open
1. A colleague sends you a modelhum. Now: On the relay: No session open
2. The watcher crashes. Now: On the relay, watcher crashed: No session open
3. The watcher restarts. Now: On the relay: No session open
4. You open a session. Now: On the relay: Session idle, no waiter
5. The watcher stores it. Now: Stored, not announced: Session idle, no waiter
6. The watcher announces it. Now: Stored and announced: Session idle, no waiter

With draft 2, step 4 (you open a session) takes you to: On the relay: Session idle, waiter armed.

## 6. Read: Session busy, told about a modelhum you read

Rule broken: Your session is never told about a modelhum you already read.
In the model, 2 different steps lead into this bug: "you send a prompt" and "the waiter wakes the session". The steps below are the shortest path that TLC found.

0. Start: No modelhum yet: No session open
1. A colleague sends you a modelhum. Now: On the relay: No session open
2. The watcher stores it. Now: Stored, not announced: No session open
3. The watcher announces it. Now: Stored and announced: No session open
4. You open a session. Now: Stored and announced: Session idle, no waiter, told
5. You read it in another session. Now: Read: Session idle, no waiter, told
6. You send a prompt. Now: Read: Session busy, told about a modelhum you read

With draft 2, step 2 (the watcher stores it) happens as "the watcher stores and announces it" and takes you to: Stored and announced: No session open.

## 7. Read: Session busy, told about a modelhum you read

Rule broken: Your session hears about each modelhum only once.
In the model, 2 different steps lead into this bug: "you send a prompt" and "the waiter wakes the session". The steps below are the shortest path that TLC found.

0. Start: No modelhum yet: No session open
1. A colleague sends you a modelhum. Now: On the relay: No session open
2. The watcher stores it. Now: Stored, not announced: No session open
3. The watcher announces it. Now: Stored and announced: No session open
4. You open a session. Now: Stored and announced: Session idle, no waiter, told
5. You read it in another session. Now: Read: Session idle, no waiter, told
6. You send a prompt. Now: Read: Session busy, told about a modelhum you read

With draft 2, step 2 (the watcher stores it) happens as "the watcher stores and announces it" and takes you to: Stored and announced: No session open.

## 8. Stored, not announced: Session idle, waiter armed

Rule broken: Once things settle, you have heard about every modelhum that reached your machine: a desktop notification or your session told you, unless you already read it.
In the model, 3 different steps lead into this bug: "the agent finishes its turn", "the watcher restarts", and "you press Esc". The steps below are the shortest path that TLC found.

0. Start: No modelhum yet: No session open
1. A colleague sends you a modelhum. Now: On the relay: No session open
2. The watcher crashes. Now: On the relay, watcher crashed: No session open
3. The watcher restarts. Now: On the relay: No session open
4. You open a session. Now: On the relay: Session idle, no waiter
5. You send a prompt. Now: On the relay: Session busy
6. The agent runs modelhum inbox first. Now: Stored, not announced: Session busy
7. The agent finishes its turn. Now: Stored, not announced: Session idle, waiter armed

With draft 2, step 4 (you open a session) takes you to: On the relay: Session idle, waiter armed.
