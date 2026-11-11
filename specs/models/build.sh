#!/usr/bin/env bash
# Regenerates every chart in specs/diagrams from the TLA+ models in this folder.
# Each flow has a model of the first draft and a model of draft 2. The run fails when
# the first draft breaks a different set of rules than listed here, or when draft 2
# breaks any rule.
#
# Needs node and Java. Set TLA2TOOLS to tla2tools.jar 1.7.4, or the statechart skill
# installs TLC with mise. Set STATECHART to statechart.mjs from the pstack statechart skill.
set -euo pipefail

here="$(cd "$(dirname "$0")" && pwd)"
out="$(cd "$here/.." && pwd)/diagrams"
statechart="${STATECHART:-$HOME/.claude/plugins/cache/cursor-plugins/pstack/0.15.31/skills/statechart/scripts/statechart.mjs}"

flow() {
	local name=$1 first=$2 current=$3 title=$4 broken=$5 extra=${6:-}
	local dir="$here/$name" map="$here/$name/$name.map.mjs"
	node "$statechart" from-spec "$dir/$first.tla" --fixed "$dir/$current.tla" --label "draft 2" \
		--map "$map" --title "$title" --out "$out/$name" --expect-broken "$broken" --png $extra
	node "$statechart" from-spec "$dir/$first.tla" \
		--map "$map" --title "$title, first draft" --out "$out/$name-first-draft" --expect-broken "$broken" --png $extra
	node "$statechart" from-spec "$dir/$current.tla" \
		--map "$map" --title "$title, draft 2" --out "$out/$name-design" --png $extra
}

flow send SendFirstDraft Send "Sending a handoff" \
	OnlyYouApprove,SentWhatYouSaw,ToldWhenSendFails
flow deliver DeliverFirstDraft Deliver "Getting a handoff to the relay" \
	DeliveredOnce,StatusTellsTheTruth
flow receive ReceiveFirstDraft Receive "What you see after a colleague sends you a handoff" \
	HeldStaysHidden,WrapperOnly,OnlyYouRelease,SenderToldWhy,NoFalseReject
flow contacts ContactsFirstDraft Contacts "Becoming contacts and trusting keys" \
	ContactNeedsYou,OnlyBobReads,NoUnconfirmedDevice,NothingDropped
flow answer AutoAnswerFirstDraft AutoAnswer "Answering from a pack while you are away (v1)" \
	OnlyYourGrants,RevokeStopsAnswers,RemovedStaysOut

flow notice NoticeFirstDraft Notice "Hearing about a handoff" \
	YouHearAboutIt,IdleSessionCanWake,ToldOnlyOnce,NoStaleNotice --cover

python3 -I "$here/write_readme.py"
