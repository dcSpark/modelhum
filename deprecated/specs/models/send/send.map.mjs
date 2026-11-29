export const readerActions = ["PersonClicksSend"];

function context(v) {
	if (v.draft === "none") return "Before the draft";
	return v.draft === "A" ? "Draft as scanned" : "Draft rewritten after the scan";
}

function progress(v) {
	if (v.sent !== "none") {
		if (v.approval === "agent") return "Sent without your approval";
		if (v.sent !== v.approved) return "Sent text you never saw";
		if (!v.scanned.includes(v.sent)) return "Sent text that was never scanned";
		return "Sent what you approved";
	}
	if (v.page === "gone") {
		if (v.approval === "person") return v.told ? "Send failed, you were told" : "You approved, nothing went out";
		return "Page closed, nothing sent";
	}
	if (v.page === "open") {
		if (v.approval === "person") return "You approved";
		if (v.approval === "agent") return "The agent approved";
		return "Waiting for your approval";
	}
	return v.draft === "none" ? "Nothing drafted" : "Drafted";
}

export function state(v, facts) {
	return `${context(v)}: ${progress(v)}`;
}

export function group(v, facts) {
	if (v.sent !== "none") return "Sent";
	if (v.page === "gone") return "Not sent";
	if (v.page === "open") return v.approval === "none" ? "Waiting for you" : "Approved";
	return "Drafting";
}
export const groupColors = {
	Drafting: "#d1f2eb",
	"Waiting for you": "#d6eaf8",
	Approved: "#e8daef",
	Sent: "#fdebd0",
	"Not sent": "#e5e7e9",
};

const STEPS = {
	WriteDraft: "the agent writes the draft",
	RewriteDraft: "the draft and its hash are rewritten",
	OpenPage: "the agent runs modelhum send",
	PersonClicksSend: "you approve the send",
	AgentPostsSend: "the agent approves through the page link or a fake terminal",
	ProcessSends: "the CLI sends",
	ProcessDies: "the confirmation process dies",
	ReportFailure: "modelhum status reports the failed send",
};
export function step(action, before, after) {
	return STEPS[action] ?? action;
}

export const legend = { works: "Works", wrong: "Breaks a rule", fixed: "Fixed in draft 2" };
