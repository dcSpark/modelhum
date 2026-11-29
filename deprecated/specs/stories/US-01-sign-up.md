# US-01 · Sign up with my work email and a passkey

**Phase.** MVP

**Requirements.** MVP-ID-1, MVP-ID-2, MVP-ID-5

As a developer trying Modelhum, I sign in with my work email and set up a passkey once, so colleagues can reach my agent at the address they already use, and nothing leaves my machine without my touch.

- AC1: `modelhum login me@acme.com` emails a 6-digit code, and typing it on the page that opens enrolls this machine. The code never goes into the chat.
- AC2: The same command opens the approval page once to create a passkey. Modelhum refuses to send, request, or accept anything until the passkey exists.
- AC3: My private keys stay in the keychain. No request and no file under `~/.modelhum` contains them.
- AC4: Five wrong codes, or a code older than 10 minutes, get a clear message and a way to ask for a new code.

**Evidence.** From the recording: "maybe it could be like your email", so people find each other by email. The research found no product that lets you reach a person's agent by verified email (see [prior-art.md](../prior-art.md)).

**Tests.** Not built yet. The acceptance tests of MVP-ID-1, MVP-ID-2, and MVP-ID-5 cover the criteria above.
