export const title = "Updating Modelhum on a computer";

export const state = (v) => {
  if (v.client === "new") {
    if (v.running === "old") return "Up to date, the app still runs the old version";
    if (v.told === "updated") return "Up to date, the AI hears of it when a session starts";
    return "Up to date";
  }
  if (v.updater !== "idle") return v.by === "auto" ? "Updating itself in the background" : "Updating, because you asked";
  if (v.told === "runUpdate") return "The relay refused it, and the AI was told to run modelhum update";
  return v.cutOff ? "Older than the relay accepts" : "Older than the latest release";
};

const when = (v) => (v.auto ? " [automatic updates on]" : " [automatic updates off]");

export const step = (action, from, to) => {
  switch (action) {
    case "ASessionStarts": return to.updater === "started" && from.updater === "idle" ? "an AI session starts, 6 hours or more after the last look" : "an AI session starts";
    case "SixHoursPass": return "6 hours pass";
    case "ACommandIsRefused": return "the relay refuses a modelhum command" + when(from);
    case "YouRunModelhumUpdate": return "you run modelhum update, or press Update in the app";
    case "TheInstallerPutsTheApp": return "the installer puts the new app in place";
    case "TheInstallerPutsTheClient": return "the installer puts the new client in place";
    case "TheInstallerFails": return "the installer fails, and puts the old version back";
    case "TheAppSeesTheNewClient": return "the app sees the new client, and opens the new app";
    case "Done": return "Modelhum stays up to date";
    default: return action;
  }
};

export const group = (v) => (v.client === "new" ? "current" : v.updater === "idle" ? "behind" : "updating");
export const colors = { behind: "yellow", updating: "blue", current: "teal" };
