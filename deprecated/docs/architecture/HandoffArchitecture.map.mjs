export const regions = ["anaSAgentClaudeCode","anaSCLIAndApprovalPage","relaySeesOnlyCiphertext","bobSCLIAndWatcher","bobSAgentClaudeCode"];
const LABELS = {
	"TheAgentSavesACleanDraft": "the agent saves a clean draft",
	"TheAgentRunsHandoffSend": "the agent runs handoff send",
	"AnaRefusesOnThePage": "Ana refuses on the page",
	"TheAgentChecksTheStatus": "the agent checks the status",
	"TheScannerRefusesADraftWithASecret": "the scanner refuses a draft with a secret",
	"TheAgentPostsItsOwnApprovalAndIsRefused": "the agent posts its own approval and is refused",
	"AnaApprovesWithHerPasskey": "Ana approves with her passkey",
	"TheRelayAcceptsTheEnvelope": "the relay accepts the envelope",
	"BobSWatcherFetchesTheEnvelope": "Bob's watcher fetches the envelope",
	"BobSCLIAcknowledgesIt": "Bob's CLI acknowledges it",
	"TheScanIsClean": "the scan is clean",
	"TheTripwireMatches": "the tripwire matches",
	"BobReleasesItWithHisPasskey": "Bob releases it with his passkey",
	"AHookTellsBobSSession": "a hook tells Bob's session",
	"TheAgentTriesToReadAHeldHandoffAndGetsRuleNamesOnly": "the agent tries to read a held handoff and gets rule names only",
	"BobAsksAndTheAgentRunsHandoffRead": "Bob asks and the agent runs handoff read"
};

export const readerActions = [];
export const state = (v) => regions.map((r) => v[r]).join(" | ");
export const step = (action) => LABELS[action] ?? action;
