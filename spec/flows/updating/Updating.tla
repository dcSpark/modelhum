---- MODULE Updating ----
\* A computer whose Modelhum is older than the latest release. Automatic updates are off until
\* the person turns them on. With them on, the client looks for a new release when an AI session
\* starts, at most every 6 hours. When the relay refuses the client because the release changed
\* the protocol, it looks at once. A look that finds one starts the installer in the background.
\* The installer puts the new app in place before the new client, so an app that runs and sees
\* the new client opens the new app. With automatic updates off, the AI is told to run modelhum
\* update.

VARIABLES
  auto,
  cutOff,
  due,
  client,
  bundle,
  running,
  updater,
  by,
  told

vars == <<auto, cutOff, due, client, bundle, running, updater, by, told>>

Init ==
  /\ auto \in BOOLEAN
  /\ cutOff \in BOOLEAN
  /\ due \in BOOLEAN
  /\ client = "old"
  /\ bundle \in {"none", "old"}
  /\ running \in IF bundle = "old" THEN {"none", "old"} ELSE {"none"}
  /\ updater = "idle"
  /\ by = "none"
  /\ told = "nothing"

Start(who) == updater' = "started" /\ by' = who

ASessionStarts ==
  /\ told = "updated" \/ (auto /\ due /\ updater = "idle")
  /\ told' = IF told = "updated" THEN "toldUpdated" ELSE told
  /\ IF auto /\ due /\ updater = "idle"
       THEN /\ due' = FALSE
            /\ IF client = "old" THEN Start("auto") ELSE UNCHANGED <<updater, by>>
       ELSE UNCHANGED <<due, updater, by>>
  /\ UNCHANGED <<auto, cutOff, client, bundle, running>>

SixHoursPass ==
  /\ ~due
  /\ due' = TRUE
  /\ UNCHANGED <<auto, cutOff, client, bundle, running, updater, by, told>>

ACommandIsRefused ==
  /\ cutOff /\ client = "old" /\ updater = "idle"
  /\ told \in {"nothing", "updating"}
  /\ IF auto
       THEN told' = "updating" /\ Start("auto")
       ELSE told' = "runUpdate" /\ UNCHANGED <<updater, by>>
  /\ UNCHANGED <<auto, cutOff, due, client, bundle, running>>

YouRunModelhumUpdate ==
  /\ client = "old" /\ updater = "idle"
  /\ Start("you")
  /\ UNCHANGED <<auto, cutOff, due, client, bundle, running, told>>

TheInstallerPutsTheApp ==
  /\ updater = "started"
  /\ updater' = "appPlaced"
  /\ bundle' = IF bundle = "none" THEN "none" ELSE "new"
  /\ UNCHANGED <<auto, cutOff, due, client, running, by, told>>

TheInstallerPutsTheClient ==
  /\ updater = "appPlaced"
  /\ updater' = "idle" /\ by' = "none"
  /\ client' = "new"
  /\ told' = "updated"
  /\ UNCHANGED <<auto, cutOff, due, bundle, running>>

TheInstallerFails ==
  /\ updater \in {"started", "appPlaced"}
  /\ updater' = "idle" /\ by' = "none"
  /\ bundle' = IF bundle = "none" THEN "none" ELSE "old"
  /\ UNCHANGED <<auto, cutOff, due, client, running, told>>

TheAppSeesTheNewClient ==
  /\ running = "old" /\ client = "new"
  /\ running' = bundle
  /\ UNCHANGED <<auto, cutOff, due, client, bundle, updater, by, told>>

Done ==
  /\ client = "new" /\ running # "old" /\ updater = "idle"
  /\ UNCHANGED vars

Next ==
  \/ ASessionStarts \/ SixHoursPass \/ ACommandIsRefused \/ YouRunModelhumUpdate
  \/ TheInstallerPutsTheApp \/ TheInstallerPutsTheClient \/ TheInstallerFails
  \/ TheAppSeesTheNewClient \/ Done

Spec == Init /\ [][Next]_vars

\* Nothing updates by itself while automatic updates are off.
OffMeansOff == by = "auto" => auto

\* The person is asked to run modelhum update only when automatic updates are off.
AskedOnlyWhenOff == told = "runUpdate" => ~auto

\* An app that runs next to a newer client always has the new app installed to open.
TheNewAppIsThereFirst == (running = "old" /\ client = "new") => bundle = "new"

\* The AI hears of a finished update only after the client is new.
ToldOnlyOfARealUpdate == told \in {"updated", "toldUpdated"} => client = "new"
====
