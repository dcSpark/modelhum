export const readerActions = ["YouOpenSession", "YouPrompt", "YouInterrupt", "YouReadElsewhere"];

function where(v) {
	if (!v.arrived) return v.watcher === "crashed" ? "No modelhum yet, watcher crashed" : "No modelhum yet";
	if (v.onRelay) return v.watcher === "crashed" ? "On the relay, watcher crashed" : "On the relay";
	if (v.read) return "Read";
	if (!v.announced) return v.watcher === "crashed" ? "Stored, not announced, watcher crashed" : "Stored, not announced";
	return "Stored and announced";
}

function session(v) {
	if (!v.open) return "No session open";
	const state = v.busy ? "Session busy" : v.waiter ? "Session idle, waiter armed" : "Session idle, no waiter";
	if (v.stale) return `${state}, told about a modelhum you read`;
	if (v.told > 1) return `${state}, told twice`;
	if (v.told === 1) return `${state}, told`;
	return state;
}

export function state(v, facts) {
	return `${where(v)}: ${session(v)}`;
}

export function group(v, facts) {
	if (!v.arrived) return "Nothing yet";
	if (v.read) return "Read";
	if (v.told >= 1 || v.announced) return "You were told";
	return "Not told yet";
}
export const groupColors = { "Nothing yet": "#e5e7e9", "Not told yet": "#d6eaf8", "You were told": "#fdebd0", Read: "#d1f2eb" };

const STEPS = {
	ModelhumArrives: "a colleague sends you a modelhum",
	WatcherStores: "the watcher stores it",
	WatcherAnnounces: "the watcher announces it",
	AgentFetches: "the agent runs modelhum inbox first",
	WatcherCrashes: "the watcher crashes",
	WatcherRestarts: "the watcher restarts",
	YouOpenSession: "you open a session",
	YouPrompt: "you send a prompt",
	TurnEnds: "the agent finishes its turn",
	YouInterrupt: "you press Esc",
	WaiterWakes: "the waiter wakes the session",
	YouReadElsewhere: "you read it in another session",
};
export function step(action, before, after) {
	if (action === "WatcherStores" && after.announced) return "the watcher stores and announces it";
	if (action === "AgentFetches" && after.announced) return "the agent runs modelhum inbox, which stores and announces it";
	return STEPS[action] ?? action;
}

export const legend = { works: "Works", wrong: "Breaks a rule", fixed: "Fixed in draft 2" };
