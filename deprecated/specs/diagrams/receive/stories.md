## 1. On your machine: Held for you, agent saw held text

Rule broken: Your agent sees nothing that a held message says until you release it.
In the model, one step leads into this bug: "the agent lists your inbox".

0. Start: On the relay: Waiting for your inbox
1. Your CLI fetches, scans, stores, and acknowledges, the scan flags it. Now: On your machine: Held for you
2. The agent lists your inbox. Now: On your machine: Held for you, agent saw held text

With draft 2, step 2 (the agent lists your inbox) cannot happen, so you stay at: On your machine: Held for you.

## 2. On your machine and still on the relay: Ready to read, logged as rejected

Rule broken: A modelhum you already have is never logged as rejected.
In the model, one step leads into this bug: "your CLI fetches it again and logs it as rejected".

0. Start: On the relay: Waiting for your inbox
1. Your CLI stores it, then crashes before the acknowledgement. Now: On your machine and still on the relay: Ready to read
2. Your CLI fetches it again and logs it as rejected. Now: On your machine and still on the relay: Ready to read, logged as rejected

With draft 2, step 2 (your CLI fetches it again and logs it as rejected) cannot happen, so you stay at: On your machine and still on the relay: Ready to read.

## 3. On your machine: Released by the agent

Rule broken: Only you can release a held message.
In the model, one step leads into this bug: "the agent releases it through the page link".

0. Start: On the relay: Waiting for your inbox
1. Your CLI fetches, scans, stores, and acknowledges, the scan flags it. Now: On your machine: Held for you
2. The agent releases it through the page link. Now: On your machine: Released by the agent

With draft 2, step 2 (the agent releases it through the page link) cannot happen, so you stay at: On your machine: Held for you.

## 4. Never reached you, you changed devices: Sender sees expired

Rule broken: If you change devices before a message reaches you, its sender is told it could not be delivered.
In the model, one step leads into this bug: "14 days pass".

0. Start: On the relay: Waiting for your inbox
1. You log in on a new device. Now: On the relay, sealed to your old device: You changed devices
2. 14 days pass. Now: Never reached you, you changed devices: Sender sees expired

With draft 2, step 1 (you log in on a new device) takes you to: Never reached you, you changed devices: Sender sees undeliverable.

## 5. On your machine: Ready to read, agent read the raw file

Rule broken: Your agent sees message text only inside the modelhum wrapper.
In the model, one step leads into this bug: "the agent opens the message files".

0. Start: On the relay: Waiting for your inbox
1. Your CLI fetches, scans, stores, and acknowledges, the scan finds nothing. Now: On your machine: Ready to read
2. The agent opens the message files. Now: On your machine: Ready to read, agent read the raw file

With draft 2, step 2 (the agent opens the message files) cannot happen, so you stay at: On your machine: Ready to read.

## 6. On your machine: Ready to read, logged as rejected, agent read the raw file

Rule broken: Your agent sees message text only inside the modelhum wrapper.
In the model, one step leads into this bug: "the agent opens the message files".

0. Start: On the relay: Waiting for your inbox
1. Your CLI stores it, then crashes before the acknowledgement. Now: On your machine and still on the relay: Ready to read
2. Your CLI fetches it again and logs it as rejected. Now: On your machine and still on the relay: Ready to read, logged as rejected
3. 14 days pass. Now: On your machine: Ready to read, logged as rejected
4. The agent opens the message files. Now: On your machine: Ready to read, logged as rejected, agent read the raw file

With draft 2, step 2 (your CLI fetches it again and logs it as rejected) cannot happen, so you stay at: On your machine and still on the relay: Ready to read.
