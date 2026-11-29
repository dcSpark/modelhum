## 1. Keys pinned: A contact you never asked for

Rule broken: No one becomes your contact unless you asked for it in person.
In the model, one step leads into this bug: "Bob accepts".

0. Start: Not contacts: Nothing yet
1. The agent asks to connect. Now: Request sent: Asked by the agent
2. Bob accepts. Now: Keys pinned: A contact you never asked for

With draft 2, step 1 (the agent asks to connect) cannot happen, so you stay at: Not contacts: Nothing yet.

## 2. Keys pinned: You sent a modelhum the relay can read

Rule broken: What you send to Bob can be read only by Bob's own devices.
In the model, one step leads into this bug: "you send Bob a modelhum".

0. Start: Not contacts: Nothing yet
1. You ask to connect with Bob. Now: Request sent: Asked by you
2. Bob accepts, the relay swaps his encryption key. Now: Keys pinned: Relay holds the key you use, safety numbers still match
3. You send Bob a modelhum. Now: Keys pinned: You sent a modelhum the relay can read

With draft 2, step 2 (Bob accepts, the relay swaps his encryption key) cannot happen, so you stay at: Request sent: Asked by you.

## 3. Bob changed devices: You sent to a device you never confirmed

Rule broken: You never seal a modelhum to a device of Bob's that you have not confirmed.
In the model, one step leads into this bug: "you send Bob a modelhum".

0. Start: Not contacts: Nothing yet
1. You ask to connect with Bob. Now: Request sent: Asked by you
2. Bob accepts. Now: Keys pinned: Contacts
3. Bob logs in on a new device. Now: Bob changed devices: Contacts
4. You send Bob a modelhum. Now: Bob changed devices: You sent to a device you never confirmed

With draft 2, step 4 (you send Bob a modelhum) cannot happen, so you stay at: Bob changed devices: Contacts.

## 4. Bob changed devices: Bob's modelhum was dropped

Rule broken: A modelhum from Bob is never dropped because he changed devices. It waits for you.
In the model, one step leads into this bug: "Bob sends you a modelhum". The steps below are the shortest path that TLC found.

0. Start: Not contacts: Nothing yet
1. You ask to connect with Bob. Now: Request sent: Asked by you
2. Bob accepts. Now: Keys pinned: Contacts
3. Bob logs in on a new device. Now: Bob changed devices: Contacts
4. Bob sends you a modelhum. Now: Bob changed devices: Bob's modelhum was dropped

With draft 2, step 4 (Bob sends you a modelhum) takes you to: Bob changed devices: Bob's modelhum waits for you.

## 5. Bob changed devices: You sent to a device you never confirmed, and Bob's modelhum was dropped

Rule broken: You never seal a modelhum to a device of Bob's that you have not confirmed.
In the model, one step leads into this bug: "you send Bob a modelhum".

0. Start: Not contacts: Nothing yet
1. You ask to connect with Bob. Now: Request sent: Asked by you
2. Bob accepts. Now: Keys pinned: Contacts
3. Bob logs in on a new device. Now: Bob changed devices: Contacts
4. Bob sends you a modelhum. Now: Bob changed devices: Bob's modelhum was dropped
5. You send Bob a modelhum. Now: Bob changed devices: You sent to a device you never confirmed, and Bob's modelhum was dropped

With draft 2, step 4 (Bob sends you a modelhum) takes you to: Bob changed devices: Bob's modelhum waits for you.

## 6. Bob changed devices: You sent to a device you never confirmed, and Bob's modelhum was dropped

Rule broken: A modelhum from Bob is never dropped because he changed devices. It waits for you.
In the model, one step leads into this bug: "Bob sends you a modelhum".

0. Start: Not contacts: Nothing yet
1. You ask to connect with Bob. Now: Request sent: Asked by you
2. Bob accepts. Now: Keys pinned: Contacts
3. Bob logs in on a new device. Now: Bob changed devices: Contacts
4. You send Bob a modelhum. Now: Bob changed devices: You sent to a device you never confirmed
5. Bob sends you a modelhum. Now: Bob changed devices: You sent to a device you never confirmed, and Bob's modelhum was dropped

With draft 2, step 4 (you send Bob a modelhum) cannot happen, so you stay at: Bob changed devices: Contacts.
