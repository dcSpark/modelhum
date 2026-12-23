export const title = "A group channel with your AIs and an optional colleague";

const channel = (v) => {
  switch (v.chan) {
    case "none": return "No channel";
    case "open": return "Open invitation";
    case "launched": return "Local group started in mention mode";
    case "oneGuest": return "One local guest connected";
    case "two": return "Two of your AIs connected (direct mode)";
    case "three": return "Three or more AIs (mention-only, turn cap on)";
    case "left": return "One AI left, channel stays open";
    case "closed": return "Channel closed";
  }
};

const trust = (v) => {
  switch (v.trust) {
    case "unset": return "Not set";
    case "normal": return "Normal approval";
    case "full": return "Full trust on for your own AIs";
    case "dropped": return "Full trust dropped with warning";
  }
};

const colleague = (v) => {
  switch (v.col) {
    case "none": return "Not in channel";
    case "asked": return "Asked to join, waiting for your Approve or Decline";
    case "in": return "In channel";
    case "declined": return "Declined";
  }
};

const messages = (v) => {
  switch (v.msg) {
    case "off": return "Waiting for the third AI";
    case "ready": return "Mention-only ready";
    case "unmentioned": return "Unmentioned message sent (no AI woke)";
    case "woke": return "Named AI woke (turn cap reached)";
    case "paused": return "Automatic wakes paused at turn cap";
    case "resumed": return "You sent (turn cap reset, named AI woke)";
  }
};

export const state = (v) => ({
  "The channel": channel(v),
  "Trust": trust(v),
  "A colleague": colleague(v),
  "Messages and turns": messages(v),
});

export const step = (action, from) => {
  switch (action) {
    case "YouOpenWithNormalTrust": return "you run /create-channel-here normal-trust";
    case "YouOpenWithFullTrust": return "you run /create-channel-here";
    case "StartLocalGroup": return "you start two local AIs";
    case "UseOriginalInvite": return ({
      open: "you paste the invitation into a second session",
      two: "you paste the same invitation into a third session",
      launched: "the first guest joins",
      oneGuest: "the other guest joins with the same invitation",
    })[from.chan];
    case "ColleagueRequestsJoin": return "a colleague requests to join [while the group channel is open]";
    case "YouApproveColleague": return "you approve the colleague [while the request waits]";
    case "YouDeclineColleague": return "you decline the colleague";
    case "AnAISendsWithoutMention": return "an AI sends without @mention";
    case "AnAIMentionsAnother": return "an AI sends with @mention";
    case "AnAIMentionsAtTurnCap": return "an AI replies at the turn cap";
    case "YouSendAMessage": return "you send with @mention";
    case "AMemberLeaves": return "a member leaves";
    case "AdminClosesChannel": return "admin closes the channel [when no join request waits]";
    case "Done": return "channel stays closed";
    default: return action;
  }
};

export const group = (v) => {
  if (v.chan === "closed") return "closed";
  if (["none", "open", "two", "launched", "oneGuest"].includes(v.chan)) return "setup";
  return "active";
};

export const colors = { setup: "blue", active: "teal", closed: "orange" };
