export const readerActions = ["YouGrantAuto", "YouTrustBob", "YouRevoke", "YouRemoveSection"];

function setup(v) {
	if (v.grant === "none") return v.trusted ? "Bob trusted, no grant" : "No grant";
	const who = v.setBy === "agent" ? "Auto grant written by the agent" : "Auto grant";
	const parts = [who];
	if (!v.live) parts.push("revoked");
	if (v.trusted && v.setBy === "you") parts.push("Bob trusted");
	if (v.section === "removed") parts.push("section removed");
	return parts.join(", ");
}

function progress(v) {
	if (v.question === "none") return "No question";
	if (v.question === "arrived") return "Question waiting";
	if (v.question === "answering") return v.used ? "Answering from the section" : "Answering";
	if (v.outcome === "declined") return "Question goes to you";
	if (v.outcome === "queued") return "Answer waits for your review";
	if (v.setBy === "agent") return "Answer sent under a grant you never made";
	if (!v.live) return v.used && v.section === "removed" ? "Answer sent after you revoked, with a removed section" : "Answer sent after you revoked";
	if (v.used && v.section === "removed") return "Answer sent with a removed section";
	return "Answer sent";
}

export function state(v, facts) {
	return `${setup(v)}: ${progress(v)}`;
}

export function group(v, facts) {
	if (v.outcome === "sent") return "Answer sent";
	if (v.outcome === "queued" || v.outcome === "declined") return "Waits for you";
	if (v.question === "none") return "Setting up";
	return "Answering";
}
export const groupColors = { "Setting up": "#d1f2eb", Answering: "#d6eaf8", "Waits for you": "#e8daef", "Answer sent": "#fdebd0" };

const STEPS = {
	YouGrantAuto: "you grant Bob auto answers",
	YouTrustBob: "you mark Bob trusted",
	AgentForgesGrant: "the agent writes a grant and a trust level",
	QuestionArrives: "Bob's question arrives",
	CheckAndAnswer: "code checks the grant, the answerer reads the pack",
	NoGrant: "no live grant covers it",
	YouRevoke: "you revoke the grant",
	YouRemoveSection: "you remove a sensitive section",
	Finish: "the answer passes the send checks",
};
export function step(action, before, after) {
	return STEPS[action] ?? action;
}

export const legend = { works: "Works", wrong: "Breaks a rule", fixed: "Fixed in draft 2" };
