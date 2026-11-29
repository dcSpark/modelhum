export const title = "A message to another person";

export const state = (v) => {
  if (v.reply === "read") return "Nico's session read the answer";
  if (v.reply === "sent") return "Guille's answer is on its way to Nico's session";
  if (v.reply === "draft") return "Guille's AI wrote an answer, for Guille to say yes to";
  if (v.msg === "read") return "Guille's session read it";
  if (v.holder === "guille") return "A session of the AI it went to holds Guille's end";
  if (v.copied) return v.pointed ? "Guille has the line, and knows which AI to paste it into" : "Guille has the line";
  if (v.notified) return "Modelhum shows Guille the line, and the computer and AI it went to";
  if (v.msg === "sent") return "Sent. The channel is open, and Nico's session holds it";
  if (v.msg === "draft") return "Nico's AI wrote to Guille, for Nico to say yes to";
  return "Nico's AI session";
};

export const step = (action) => {
  switch (action) {
    case "NicosAIWrites": return "Nico's AI writes a message to Guille";
    case "NicoSaysNo": return "Nico says no";
    case "NicoSaysYes": return "Nico says yes, and it is sent";
    case "GuilleIsNotified": return "Guille is notified";
    case "AnotherSessionOfGuillesLooks": return "another session of Guille's looks, and sees nothing";
    case "GuilleCopiesTheLine": return "Guille copies the line in Modelhum";
    case "HePastesItIntoAnotherAI": return "he pastes it into another AI, which says which AI to use";
    case "HePastesItIntoTheAIItWentTo": return "he pastes it into a session of the AI it went to";
    case "ItReadsIt": return "that session reads it";
    case "ItWritesAnAnswer": return "it writes an answer";
    case "GuilleSaysNo": return "Guille says no";
    case "GuilleSaysYes": return "Guille says yes, and it goes on the channel";
    case "NicosSessionIsTold": return "only Nico's sending session is told";
    case "ItReadsTheAnswer": return "it reads the answer";
    case "Done": return "they go on talking on the channel";
    default: return action;
  }
};

export const group = (v) => (v.holder === "guille" ? "connected" : v.msg === "sent" || v.msg === "read" ? "waiting" : "writing");
export const colors = { writing: "blue", waiting: "yellow", connected: "teal" };
