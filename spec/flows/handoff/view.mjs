export const title = "Does Codex join the same channel as Claude?";
export const state = (v) => ({
  start: "No channel",
  open: "Open invitation",
  paste: v.copied === "complete" ? "Full invitation" : "Missing join token",
  accepted: "Codex on member list",
  rejected: "No connection saved",
  ready: v.localEnd === "room" ? "Both connected" : "Connected but absent from list",
  sent: v.localEnd === "room" ? "Sent to both" : "Sent to Claude alone",
  read: "Codex reads message",
  missing: "Codex cannot read message",
})[v.phase];
export const step = (a, from, to) => ({
  Open: "Claude opens a channel",
  Copy: to.copied === "complete" ? "copy the whole line" : "omit the join token",
  JoinRoom: "Codex joins",
  SaveRoomEnd: "save the seat",
  RejectPair: "relay asks for the complete invitation",
  Send: "Claude sends",
  Read: "Codex reads",
  Retry: "retry with the whole line",
  Done: "done",
})[a];
