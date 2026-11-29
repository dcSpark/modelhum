export const readerActions = ["YouRequest", "YouSend", "YouTrustNewKey"];

function context(v) {
	if (!v.contact) return v.requested === "no" ? "Not contacts" : "Request sent";
	return v.pinnedDev !== v.bobDevice ? "Bob changed devices" : "Keys pinned";
}

function progress(v) {
	if (!v.contact) {
		if (v.requested === "agent") return "Asked by the agent";
		if (v.requested === "you") return "Asked by you";
		return "Nothing yet";
	}
	if (v.requested === "agent") return "A contact you never asked for";
	if (v.pinnedBox === "relay's") return v.sealedTo === "none" ? "Relay holds the key you use, safety numbers still match" : "You sent a modelhum the relay can read";
	if (v.sealedTo === "unconfirmed") return v.fromBob === "rejected" ? "You sent to a device you never confirmed, and Bob's modelhum was dropped" : "You sent to a device you never confirmed";
	if (v.fromBob === "rejected") return "Bob's modelhum was dropped";
	if (v.fromBob === "held") return "Bob's modelhum waits for you";
	if (v.fromBob === "shown") return v.sealedTo === "pinned" ? "Modelhums flow both ways" : "Bob's modelhum arrived";
	if (v.sealedTo === "pinned") return "You sent a modelhum";
	return "Contacts";
}

export function state(v, facts) {
	return `${context(v)}: ${progress(v)}`;
}

export function group(v, facts) {
	if (!v.contact) return "Connecting";
	if (v.pinnedDev !== v.bobDevice) return "Key changed";
	return "Contacts";
}
export const groupColors = { Connecting: "#d6eaf8", Contacts: "#d1f2eb", "Key changed": "#fdebd0" };

const STEPS = {
	YouRequest: "you ask to connect with Bob",
	AgentRequests: "the agent asks to connect",
	BobAccepts: "Bob accepts",
	BobAcceptsRelayLies: "Bob accepts, the relay swaps his encryption key",
	BobChangesDevice: "Bob logs in on a new device",
	YouSend: "you send Bob a modelhum",
	BobSends: "Bob sends you a modelhum",
	YouTrustNewKey: "you confirm Bob's new device",
};
export function step(action, before, after) {
	return STEPS[action] ?? action;
}

export const legend = { works: "Works", wrong: "Breaks a rule", fixed: "Fixed in draft 2" };
