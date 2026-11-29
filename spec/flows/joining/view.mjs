export const title = "Joining a new computer with your approval";

const app = (v) => {
  switch (v.app) {
    case "none": return "No line yet";
    case "naming": return "Add an AI is open: AI name and computer name, both optional";
    case "line": return "Line copied, waiting for the AI to ask";
    case "asked": return "Shows the AI's request, with Approve and Decline";
    case "approved": return "You approved: the app signed the new computer's keys";
    case "declined": return "You declined";
    case "ran out": return "The line ran out";
  }
};

const newComputer = (v) => {
  switch (v.newc) {
    case "none": return "No Modelhum";
    case "has line": return "The AI has the line, and shows the install command";
    case "waiting": return "Installed, asked to join, waiting for your approval";
    case "joined": return "Joined: the AI has its agent, and knows your agents' keys";
    case "refused": return "Refused: the approval did not come from the line's computer, nothing saved";
    case "told declined": return "Stopped: you declined";
    case "told ran out": return "Stopped: the line ran out";
  }
};

const forged = (v) => {
  switch (v.forged) {
    case "none": return "None";
    case "shown": return "Shown with a warning that it does not match the line, Decline only";
    case "declined": return "You declined it";
  }
};

export const state = (v) => ({
  "The Modelhum app": app(v),
  "The new computer": newComputer(v),
  "A request that does not match the line": forged(v),
});

export const step = (action) => {
  switch (action) {
    case "YouOpenAddAnAI": return "you open Add an AI";
    case "YouCopyTheLine": return "you give names or leave them empty, and copy the line";
    case "YouPasteTheLine": return "you paste the line into the AI [once you copied it]";
    case "YouSayYes": return "you say yes: it installs and asks to join";
    case "YouApprove": return "you approve";
    case "YouDecline": return "you decline";
    case "TheLineRunsOut": return "the line runs out";
    case "TheApprovalArrives": return "your approval arrives, signed by the line's keys";
    case "ItIsToldYouDeclined": return "it is told you declined";
    case "ItIsToldTheLineRanOut": return "it is told the line ran out";
    case "TheRelayShowsARequestOfItsOwn": return "the relay sends a request of its own, or the AI's with other keys [while the line lasts]";
    case "YouDeclineIt": return "you decline it";
    case "TheRelayHandsAnApprovalOfItsOwn": return "the relay hands it an approval that the line's computer did not sign for it";
    case "Done": return "nothing more happens";
    default: return action;
  }
};

export const group = (v) => {
  if (v.newc === "joined") return "joined";
  if (["refused", "told declined", "told ran out"].includes(v.newc)) return "stopped";
  if (v.newc === "waiting" || v.app === "asked") return "asking";
  return "line";
};
export const colors = { line: "blue", asking: "yellow", joined: "teal", stopped: "orange" };
