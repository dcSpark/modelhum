export const readerActions = ["YouSendAgain"];

function onRelay(v) {
	if (v.copies === 0) return "Not on the relay";
	return v.copies === 1 ? "On the relay once" : "On the relay twice";
}

function report(v) {
	if (v.status === "sending") return v.proc === "dead" ? "Sending, the CLI stopped" : "Sending";
	if (v.status === "sent") return "Status says sent";
	if (v.status === "failed") return "Status says failed";
	return "Status says not sent";
}

export function state(v, facts) {
	return `${onRelay(v)}: ${report(v)}`;
}

export function group(v, facts) {
	if (v.status === "sending") return "Sending";
	if (v.status === "sent") return "Sent";
	return "Not sent";
}
export const groupColors = { Sending: "#d6eaf8", Sent: "#fdebd0", "Not sent": "#e5e7e9" };

const STEPS = {
	StoredAndAnswered: "the relay stores it and answers",
	StoredAnswerLost: "the relay stores it, the answer is lost",
	RetryArrives: "the retry reaches the relay",
	RelayUnreachable: "the relay cannot be reached",
	ProcessDies: "the CLI process dies",
	StatusFallsBack: "10 minutes pass",
	ResumeFromRecord: "modelhum status resumes the send",
	YouSendAgain: "you approve the draft again",
};
export function step(action, before, after) {
	return STEPS[action] ?? action;
}

export const legend = { works: "Works", wrong: "Breaks a rule", fixed: "Fixed in draft 2" };
