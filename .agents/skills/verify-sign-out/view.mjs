export const title = "Who can remove this computer on sign-out?"
export const colors = { loading: "blue", choice: "yellow", safe: "teal", warning: "orange" }
export function group(v) {
  if (v.phase === "preserved" || (v.phase === "finished" && v.identity === "owner" && !v.expired)) return "safe"
  if (["error","expired","notice","stale","interrupted","blocked"].includes(v.phase)) return "warning"
  return ["ready","confirm"].includes(v.phase) ? "choice" : "loading"
}
export function state(v) {
  switch (v.phase) {
    case "local": return "Local account shown"
    case "loading": return "Signed in"
    case "profile": return "Profile received"
    case "error": return "Contacts failed"
    case "ready": return v.identity === "remote" ? "Different relay" : v.shown === "other" ? "Account mismatch" : "Local email shown"
    case "preserved": return "Setup preserved"
    case "confirm": return "Confirm sign-out"
    case "expired": return "Session ended"
    case "notice": return "Local email restored"
    case "stale": return "Late callback"
    case "interrupted": return "Session ended during check"
    case "blocked": return "Still signed in · no reset"
    case "checking": return "Check account again"
    case "kept": return "Last registration kept"
    case "finished": return "Owner device removed"
    case "reset": return "Owner reset"
    default: return v.phase
  }
}
export function step(action, from, to) {
  return ({
    SignIn: "Sign in", ProfileReady: "Load profile",
    ContactsReady: to.shown === "other" ? "Different email" : "Same email",
    ContactsFail: "Contacts unavailable", DismissError: "Dismiss error",
    AskToSignOut: "Choose Sign out", SignOutOnly: "Choose Sign out",
    SessionEnds: "Session expires", ReadLocalStatus: "Refresh", DismissExpiry: "Dismiss notice",
    Confirm: to.expired ? "Reject" : "Confirm", Recheck: "Account matches",
    StatusFails: "Status unavailable", ProfileFails: "Profile unavailable",
    EndDuringCheck: "Session expires", RejectLateReply: "Ignore late profile",
    ResetReturns: "Local setup erased", Finish: "Remove by device name", Done: "Stop"
  })[action] ?? action
}
