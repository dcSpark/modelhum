## 1. Auto grant written by the agent: Answer sent under a grant you never made

Rule broken: An answer goes out without your review only under a grant you set in person.
In the model, one step leads into this bug: "the answer passes the send checks".

0. Start: No grant: No question
1. The agent writes a grant and a trust level. Now: Auto grant written by the agent: No question
2. Bob's question arrives. Now: Auto grant written by the agent: Question waiting
3. Code checks the grant, the answerer reads the pack. Now: Auto grant written by the agent: Answering from the section
4. The answer passes the send checks. Now: Auto grant written by the agent: Answer sent under a grant you never made

With draft 2, step 1 (the agent writes a grant and a trust level) cannot happen, so you stay at: No grant: No question.

## 2. Auto grant, Bob trusted, section removed: Answer sent with a removed section

Rule broken: Once you remove a section from a pack, no answer carries it out without your review.
In the model, one step leads into this bug: "the answer passes the send checks".

0. Start: No grant: No question
1. Bob's question arrives. Now: No grant: Question waiting
2. You grant Bob auto answers. Now: Auto grant: Question waiting
3. Code checks the grant, the answerer reads the pack. Now: Auto grant: Answering from the section
4. You mark Bob trusted. Now: Auto grant, Bob trusted: Answering from the section
5. You remove a sensitive section. Now: Auto grant, Bob trusted, section removed: Answering from the section
6. The answer passes the send checks. Now: Auto grant, Bob trusted, section removed: Answer sent with a removed section

With draft 2, step 6 (the answer passes the send checks) takes you to: Auto grant, Bob trusted, section removed: Answer waits for your review.

## 3. Auto grant, revoked, Bob trusted: Answer sent after you revoked

Rule broken: No answer goes out under a grant you revoked.
In the model, one step leads into this bug: "the answer passes the send checks".

0. Start: No grant: No question
1. Bob's question arrives. Now: No grant: Question waiting
2. You grant Bob auto answers. Now: Auto grant: Question waiting
3. Code checks the grant, the answerer reads the pack. Now: Auto grant: Answering from the section
4. You mark Bob trusted. Now: Auto grant, Bob trusted: Answering from the section
5. You revoke the grant. Now: Auto grant, revoked, Bob trusted: Answering from the section
6. The answer passes the send checks. Now: Auto grant, revoked, Bob trusted: Answer sent after you revoked

With draft 2, step 6 (the answer passes the send checks) takes you to: Auto grant, revoked, Bob trusted: Answer waits for your review.

## 4. Auto grant, revoked, Bob trusted, section removed: Answer sent after you revoked, with a removed section

Rule broken: Once you remove a section from a pack, no answer carries it out without your review.
In the model, one step leads into this bug: "the answer passes the send checks".

0. Start: No grant: No question
1. Bob's question arrives. Now: No grant: Question waiting
2. You grant Bob auto answers. Now: Auto grant: Question waiting
3. Code checks the grant, the answerer reads the pack. Now: Auto grant: Answering from the section
4. You mark Bob trusted. Now: Auto grant, Bob trusted: Answering from the section
5. You revoke the grant. Now: Auto grant, revoked, Bob trusted: Answering from the section
6. You remove a sensitive section. Now: Auto grant, revoked, Bob trusted, section removed: Answering from the section
7. The answer passes the send checks. Now: Auto grant, revoked, Bob trusted, section removed: Answer sent after you revoked, with a removed section

With draft 2, step 7 (the answer passes the send checks) takes you to: Auto grant, revoked, Bob trusted, section removed: Answer waits for your review.

## 5. Auto grant, revoked, Bob trusted, section removed: Answer sent after you revoked

Rule broken: No answer goes out under a grant you revoked.
In the model, one step leads into this bug: "the answer passes the send checks".

0. Start: No grant: No question
1. Bob's question arrives. Now: No grant: Question waiting
2. You grant Bob auto answers. Now: Auto grant: Question waiting
3. You mark Bob trusted. Now: Auto grant, Bob trusted: Question waiting
4. You remove a sensitive section. Now: Auto grant, Bob trusted, section removed: Question waiting
5. Code checks the grant, the answerer reads the pack. Now: Auto grant, Bob trusted, section removed: Answering
6. You revoke the grant. Now: Auto grant, revoked, Bob trusted, section removed: Answering
7. The answer passes the send checks. Now: Auto grant, revoked, Bob trusted, section removed: Answer sent after you revoked

With draft 2, step 7 (the answer passes the send checks) takes you to: Auto grant, revoked, Bob trusted, section removed: Answer waits for your review.

## 6. Auto grant, revoked, Bob trusted, section removed: Answer sent after you revoked, with a removed section

Rule broken: No answer goes out under a grant you revoked.
In the model, one step leads into this bug: "the answer passes the send checks".

0. Start: No grant: No question
1. Bob's question arrives. Now: No grant: Question waiting
2. You grant Bob auto answers. Now: Auto grant: Question waiting
3. Code checks the grant, the answerer reads the pack. Now: Auto grant: Answering from the section
4. You mark Bob trusted. Now: Auto grant, Bob trusted: Answering from the section
5. You revoke the grant. Now: Auto grant, revoked, Bob trusted: Answering from the section
6. You remove a sensitive section. Now: Auto grant, revoked, Bob trusted, section removed: Answering from the section
7. The answer passes the send checks. Now: Auto grant, revoked, Bob trusted, section removed: Answer sent after you revoked, with a removed section

With draft 2, step 7 (the answer passes the send checks) takes you to: Auto grant, revoked, Bob trusted, section removed: Answer waits for your review.
