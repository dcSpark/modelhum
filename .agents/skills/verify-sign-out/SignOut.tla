------------------------------ MODULE SignOut ------------------------------
\* One configured machine and its last device. A second account or relay
\* has an unrelated device with the same name. See SKILL.md for the bounds.
VARIABLES phase, identity, contacts, shown, expired, reset, removed
vars == <<phase, identity, contacts, shown, expired, reset, removed>>

Init ==
    /\ phase = "local"
    /\ identity = "none"
    /\ contacts = "pending"
    /\ shown = "local"
    /\ expired = FALSE /\ reset = FALSE /\ removed = FALSE

\* identity is the test oracle, independent of what Settings displays.
\* "remote" uses the local email on a different relay.
SignIn ==
    /\ phase = "local"
    /\ identity' \in {"owner", "other", "remote"}
    /\ phase' = "loading"
    /\ UNCHANGED <<contacts, shown, expired, reset, removed>>

ProfileReady ==
    /\ phase = "loading"
    /\ phase' = "profile"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset, removed>>

\* AppModel.refreshState publishes the profile only after the contacts fetch.
ContactsReady ==
    /\ phase = "profile"
    /\ contacts' = "ok"
    /\ shown' = IF identity = "other" THEN "other" ELSE "local"
    /\ phase' = "ready"
    /\ UNCHANGED <<identity, expired, reset, removed>>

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
Mismatch == ~expired /\ shown # "local"
SignOutOnly ==
    /\ phase = "ready" /\ Mismatch
    /\ phase' = "preserved"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset, removed>>

AskToSignOut ==
    /\ phase = "ready" /\ ~Mismatch
    /\ phase' = "confirm"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset, removed>>

\* syncSession clears the email. The signed-out refresh restores the local
\* email. Settings still has its signingOut flag after the notice closes.
SessionEnds ==
    /\ phase = "confirm"
    /\ expired' = TRUE
    /\ shown' = "none"
    /\ phase' = "expired"
    /\ UNCHANGED <<identity, contacts, reset, removed>>

ReadLocalStatus ==
    /\ phase = "expired"
    /\ shown' = "local"
    /\ phase' = "notice"
    /\ UNCHANGED <<identity, contacts, expired, reset, removed>>

DismissExpiry ==
    /\ phase = "notice"
    /\ phase' = "stale"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset, removed>>

\* signOutHere calls factoryReset when the configured device has no
\* reported mismatch. Observe the first destructive command at dispatch.
Confirm ==
    /\ phase \in {"confirm", "stale"}
    /\ reset' = ~Mismatch
    /\ phase' = IF Mismatch THEN "preserved" ELSE "reset"
    /\ UNCHANGED <<identity, contacts, shown, expired, removed>>

\* reset.ts returns "kept" for the last device after clearing local setup.
ResetReturns ==
    /\ phase = "reset"
    /\ phase' = "kept"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset, removed>>

\* forgetThisComputer uses the current sign-in for the fallback removal.
Finish ==
    /\ phase = "kept"
    /\ removed' = (~expired /\ shown = "local")
    /\ phase' = "finished"
    /\ UNCHANGED <<identity, contacts, shown, expired, reset>>

Done == phase \in {"preserved", "finished"} /\ UNCHANGED vars

Next == SignIn \/ ProfileReady \/ ContactsReady \/ ContactsFail \/ DismissError
        \/ SignOutOnly \/ AskToSignOut \/ SessionEnds \/ ReadLocalStatus
        \/ DismissExpiry \/ Confirm \/ ResetReturns \/ Finish \/ Done

LiveConfirmation == reset => ~expired
MatchingEmail == reset => identity # "other"
MatchingRelay == reset => identity # "remote"
OtherDeviceIntact == removed => identity = "owner"
=============================================================================
