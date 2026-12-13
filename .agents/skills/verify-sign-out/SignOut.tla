------------------------------ MODULE SignOut ------------------------------
\* One configured machine and its last device. A second account or relay
\* has an unrelated device with the same name. See SKILL.md for the bounds.
VARIABLES phase, identity, contacts, shown, expired, reset, removed
vars == <<phase, identity, contacts, shown, expired, reset, removed>>

Init ==
    /\ phase = "local"
    /\ identity = "none"
    /\ contacts = "pending"
    /\ shown = "none"
    /\ expired = FALSE /\ reset = FALSE /\ removed = FALSE

\* identity is the test oracle, independent of what Settings displays.
\* "remote" uses the local email on a different relay.
SignIn ==
    /\ phase = "local"
    /\ identity' \in {"owner", "other", "remote"}
    /\ phase' = "loading"
    /\ shown' = "none"
    /\ UNCHANGED <<contacts, expired, reset, removed>>

ProfileReady ==
    /\ phase = "loading"
    /\ phase' = "profile"
    /\ shown' = IF identity = "other" THEN "other" ELSE "local"
    /\ UNCHANGED <<identity, contacts, expired, reset, removed>>

ContactsReady ==
    /\ phase = "profile"
    /\ contacts' = "ok"
    /\ phase' = "ready"
    /\ UNCHANGED <<identity, shown, expired, reset, removed>>

ContactsFail ==
    /\ phase = "profile"
    /\ contacts' = "failed"
    /\ phase' = "error"
    /\ UNCHANGED <<identity, shown, expired, reset, removed>>

DismissError ==
    /\ phase = "error"
    /\ phase' = "ready"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset, removed>>

\* OtherAccountSheet calls signOut. Settings opens a confirmation.
Mismatch == shown # "local" \/ identity = "remote"
SignOutOnly ==
    /\ phase = "ready" /\ Mismatch
    /\ phase' = "preserved"
    /\ shown' = "none"
    /\ UNCHANGED <<identity, contacts, expired, reset, removed>>

AskToSignOut ==
    /\ phase = "ready" /\ ~Mismatch
    /\ phase' = "confirm"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset, removed>>

\* Exercise a late callback after the signed-out refresh hides the account.
SessionEnds ==
    /\ phase = "confirm"
    /\ expired' = TRUE
    /\ shown' = "none"
    /\ phase' = "expired"
    /\ UNCHANGED <<identity, contacts, reset, removed>>

ReadLocalStatus ==
    /\ phase = "expired"
    /\ shown' = "none"
    /\ phase' = "notice"
    /\ UNCHANGED <<identity, contacts, expired, reset, removed>>

DismissExpiry ==
    /\ phase = "notice"
    /\ phase' = "stale"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset, removed>>

Confirm ==
    /\ phase \in {"confirm", "stale"}
    /\ phase' = IF expired \/ Mismatch THEN "preserved" ELSE "checking"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset, removed>>

StatusFails ==
    /\ phase = "confirm"
    /\ phase' = "blocked"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset, removed>>

ProfileFails ==
    /\ phase = "checking"
    /\ phase' = "blocked"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset, removed>>

EndDuringCheck ==
    /\ phase = "checking"
    /\ phase' = "interrupted"
    /\ expired' = TRUE
    /\ shown' = "none"
    /\ UNCHANGED <<identity, contacts, reset, removed>>

RejectLateReply ==
    /\ phase = "interrupted"
    /\ phase' = "preserved"
    /\ shown' = "none"
    /\ UNCHANGED <<identity, contacts, expired, reset, removed>>


Recheck ==
    /\ phase = "checking"
    /\ reset' = TRUE
    /\ phase' = "reset"
    /\ UNCHANGED <<identity, contacts, shown, expired, removed>>

\* reset.ts returns "kept" for the last device after clearing local setup.
ResetReturns ==
    /\ phase = "reset"
    /\ phase' = "kept"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset, removed>>

\* forgetThisComputer uses the current sign-in for the fallback removal.
Finish ==
    /\ phase = "kept"
    /\ removed' = (~expired /\ ~Mismatch)
    /\ phase' = "finished"
    /\ shown' = "none"
    /\ UNCHANGED <<identity, contacts, expired, reset>>

Done == phase \in {"preserved", "finished", "blocked"} /\ UNCHANGED vars

Next == SignIn \/ ProfileReady \/ ContactsReady \/ ContactsFail \/ DismissError
        \/ SignOutOnly \/ AskToSignOut \/ SessionEnds \/ ReadLocalStatus
        \/ StatusFails \/ ProfileFails \/ EndDuringCheck \/ RejectLateReply
        \/ DismissExpiry \/ Confirm \/ Recheck \/ ResetReturns \/ Finish \/ Done

LiveConfirmation == reset => ~expired
MatchingEmail == reset => identity # "other"
MatchingRelay == reset => identity # "remote"
OtherDeviceIntact == removed => identity = "owner"
SignedOutEmailHidden == (expired \/ phase \in {"local", "preserved", "finished"}) => shown = "none"
=============================================================================
