export const readerActions = ["YouRelease"];

function where(v) {
	if (v.local === "stored") return v.relay === "queued" ? "On your machine and still on the relay" : "On your machine";
	if (v.relay === "queued") return v.device === "new" ? "On the relay, sealed to your old device" : "On the relay";
	return v.device === "new" ? "Never reached you, you changed devices" : "Never reached you";
}

function what(v) {
	if (v.local === "none") {
		if (v.sender === "queued") return v.device === "new" ? "You changed devices" : "Waiting for your inbox";
		return `Sender sees ${v.sender}`;
	}
	const parts = [];
	if (v.verdict === "clean") parts.push("Ready to read");
	else if (v.released === "no") parts.push("Held for you");
	else parts.push(v.released === "you" ? "Released by you" : "Released by the agent");
	if (v.falseReject) parts.push("logged as rejected");
	if (v.sawHeld) parts.push("agent saw held text");
	else if (v.sawRaw) parts.push("agent read the raw file");
	return parts.join(", ");
}

export function state(v, facts) {
	return `${where(v)}: ${what(v)}`;
}

export function group(v, facts) {
	if (v.local === "none") return v.relay === "queued" ? "On the way" : "Not delivered";
	if (v.verdict === "flagged" && v.released === "no") return "Held";
	return "Readable";
}
export const groupColors = { "On the way": "#d6eaf8", Held: "#fdebd0", Readable: "#d1f2eb", "Not delivered": "#e5e7e9" };

const STEPS = {
	FetchAndAck: "your CLI fetches, scans, stores, and acknowledges",
	RelayExpires: "14 days pass",
	NewDevice: "you log in on a new device",
	InboxShowsTitle: "the agent lists your inbox",
	AgentReadsFiles: "the agent opens the message files",
	YouRelease: "you release it",
	AgentReleases: "the agent releases it through the page link",
	FetchThenCrash: "your CLI stores it, then crashes before the acknowledgement",
	RejectDuplicate: "your CLI fetches it again and logs it as rejected",
	AckDuplicate: "your CLI fetches it again and acknowledges it",
};
export function step(action, before, after) {
	if (action === "FetchAndAck") {
		const scan = after.verdict === "flagged" ? ", the scan flags it" : ", the scan finds nothing";
		return STEPS[action] + scan;
	}
	return STEPS[action] ?? action;
}

export const legend = { works: "Works", wrong: "Breaks a rule", fixed: "Fixed in draft 2" };
