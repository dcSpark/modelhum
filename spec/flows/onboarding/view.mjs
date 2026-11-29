export const title = "Installing Modelhum and setting it up";

const thisMac = (v) => {
  switch (v.mac) {
    case "none": return "No Modelhum";
    case "asked": return "The AI shows the install command, and waits for your yes";
    case "checking": return "Checking every file of the release";
    case "refused": return "Stopped: a file failed its check, nothing installed";
    case "installed": return v.blocked ? "Installed. Setup was told the relay is not updated yet" : "Installed, not set up";
    case "waiting": return "Waiting for you on the sign-in page";
    case "declined": return "Not set up: you declined";
    case "expired": return "Not set up: the code ran out";
    case "ready": return "Set up";
  }
};

const has = (v, ai) => (v.agents.includes(ai) ? "Has the skills and its agent" : v.skills.includes(ai) ? "Has the skills" : "No Modelhum");

const codex = (v) => {
  if (v.mac === "waiting") return v.ticked.includes("codex") ? "Has the skills, ticked on the page" : "Has the skills, unticked on the page";
  return has(v, "codex");
};

const another = (v) => (v.later === "none" ? "Not installed" : v.agents.includes("other") ? "Has the skills and its agent" : "Installed, no Modelhum");

export const state = (v) => ({
  "This Mac": thisMac(v),
  "Claude Code": has(v, "claude"),
  Codex: codex(v),
  "An AI installed later, such as Grok": another(v),
  "The relay": v.relayOld ? "Older than this Modelhum" : "Up to date",
});

export const step = (action, from) => {
  switch (action) {
    case "YouPasteTheInstallLine": return "you paste the install line into Claude Code or Codex";
    case "YouSayNoToTheCommand": return "you say no";
    case "YouSayYes": return "you say yes";
    case "AFileFailsItsCheck": return "a file fails its check";
    case "YouInstallAgain": return "you install again";
    case "EveryFilePasses": return "every file passes";
    case "TheAIRunsSetup": return "the AI runs setup";
    case "TheRelayIsUpdated": return "whoever runs the relay updates it";
    case "YouUntickCodex": return "you untick Codex";
    case "YouTickCodex": return "you tick Codex";
    case "YouApprove": return "you approve";
    case "YouDecline": return "you decline";
    case "TenMinutesPass": return "10 minutes pass";
    case "SetupRunsAgain": return "setup runs again";
    case "YouAddCodex": return "you press Add for Codex in the app";
    case "YouInstallAnotherAI": return "you install another AI";
    case "YouAddIt": return "you press Add for it, or paste the Add an AI line into it";
    case "Done": return "every AI is set up";
    default: return action;
  }
};

export const group = (v) => (["none", "asked", "checking", "refused"].includes(v.mac) ? "install" : v.mac === "ready" ? "ready" : "setup");
export const colors = { install: "blue", setup: "yellow", ready: "teal" };
