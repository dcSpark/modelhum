export const title = "A channel between two AI sessions";

const told = (v, who, what) => v.told.some((t) => t[1] === who && t[2] === what);

const conversation = (v) => {
  if (v.chan === "none") return "No channel";
  if (v.chan === "open") return "Channel open in your Claude Code session, waiting for the other session";
  if (v.pong === "read") return "Your first session read the reply";
  if (v.pong === "sent") return told(v, "opener", "pong") ? "Your first session was told of the reply" : "Reply sent";
  if (v.pong === "draft") return "The other AI wrote a reply, waiting for your yes";
  if (v.ping === "read") return "The other session read it";
  if (v.ping === "sent") return v.told.some((x) => x[2] === "ping") ? "The other session was told of it" : "Sent, waiting for the other session";
  if (v.ping === "draft") return "Your AI wrote a message, waiting for your yes";
  return "Connected";
};

const otherSession = (v) => {
  if (v.holder === "none") return "Not connected";
  if (v.takeover === "choosing") return "Ended. A new session lists both ends, you pick";
  if (!v.alive) return "Ended, its messages wait";
  return v.holder === "new" ? "A new session holds the other end" : "Holds the other end";
};

const otherAI = (v) => {
  if (v.other === "claude") return "A second Claude Code session";
  if (!v.outdated) return "Codex, up to date";
  if (!v.toldOld) return "Codex, its Modelhum older than the relay";
  return v.auto ? "Codex, its Modelhum updating itself" : "Codex, told to run modelhum update";
};

export const state = (v) => ({
  "The conversation": conversation(v),
  "The other session": otherSession(v),
  "The other AI": otherAI(v),
  "A third Claude Code session": v.third === "none" ? "Not there" : "Pasted the line, refused",
});

export const step = (action, from) => {
  switch (action) {
    case "YouOpenAChannel": return "you type /open-channel";
    case "YouPasteTheLine": return from.outdated ? `you paste the line into the other session, and the relay refuses its Modelhum [automatic updates ${from.auto ? "on" : "off"}]` : "you paste the line into the other session";
    case "ItUpdates": return from.auto ? "its Modelhum updates itself in the background" : "it runs modelhum update";
    case "AThirdSessionPastesTheLine": return "you paste the line into a third Claude Code session";
    case "TheFirstAIWrites": return "your AI writes a message and shows it to you";
    case "YouSayNoToIt": return "you say no";
    case "YouSayYesToIt": return "you say yes, and it is sent";
    case "TheOtherSessionIsTold": return "a notice or modelhum wait tells the other session";
    case "ItReadsIt": return "it reads it";
    case "ItWritesAReply": return "it writes a reply and shows it to you";
    case "YouSayNoToTheReply": return "you say no";
    case "YouSayYesToTheReply": return "you say yes, and it is sent";
    case "TheFirstSessionIsTold": return "a notice or modelhum wait tells your first session";
    case "ItReadsTheReply": return "it reads the reply";
    case "TheOtherSessionEnds": return "the other session ends";
    case "ANewSessionPastesTheLine": return "you paste the line into a new session of that AI";
    case "YouPickTheEnd": return "you pick the end of the session that ended";
    case "Done": return "the conversation goes on the same way";
    default: return action;
  }
};

export const group = (v) => (v.chan !== "connected" ? "connect" : v.pong === "none" && v.ping !== "read" ? "message" : "reply");
export const colors = { connect: "blue", message: "yellow", reply: "teal" };
