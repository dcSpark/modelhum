export const title = "Who can remove this computer on sign-out?"
export const colors = { loading: "blue", choice: "yellow", safe: "teal", warning: "orange" }
export function group(v) {
  if (v.phase === "preserved" || (v.phase === "finished" && v.identity === "owner" && !v.expired)) return "safe"
  if (["error","expired","notice","stale"].includes(v.phase)) return "warning"
  return ["ready","confirm"].includes(v.phase) ? "choice" : "loading"
}
export function state(v) {
  switch (v.phase) {
    case "local": return "Local account shown"
    case "loading": return "Signed in"
    case "profile": return "Profile received"
    case "error": return "Contacts failed"
    case "ready": return v.shown === "other" ? "Account mismatch" : "Local email shown"
    case "preserved": return "Setup preserved"
    case "confirm": return "Confirm sign-out"
    case "expired": return "Session ended"
    case "notice": return "Local email restored"
    case "stale": return "Old confirmation still open"
    default:
      if (v.expired) return v.identity === "owner" ? "Reset after expiry" : v.identity === "other" ? "Stale email and expired" : "Wrong relay and expired"
      if (v.identity === "owner") return "Owner reset"
      if (v.removed) return v.identity === "other" ? "Other account loses device" : "Other relay loses device"
      if (v.phase === "kept") return v.identity === "other" ? "Local keys gone under other account" : "Local keys gone across relays"
      return v.identity === "other" ? "Reset under wrong account" : "Reset across relays"
  }
}
export function step(action, from, to) {
  const confirm = {
    owner: to.expired ? "Confirm" : "Confirm as owner",
    other: "Confirm [stale email]",
    remote: "Confirm [different relay]",
  }
  return ({
    SignIn: "Sign in", ProfileReady: "Load profile",
    ContactsReady: to.shown === "other" ? "Different email" : "Same email",
    ContactsFail: "Contacts unavailable", DismissError: "Dismiss error",
    AskToSignOut: "Choose Sign out", SignOutOnly: "Choose Sign out",
    SessionEnds: "Session expires", ReadLocalStatus: "Refresh", DismissExpiry: "Dismiss notice",
    Confirm: confirm[to.identity],
    ResetReturns: "Local setup erased", Finish: "Remove by device name", Done: "Stop"
  })[action] ?? action
}
