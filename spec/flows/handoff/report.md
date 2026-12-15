# Handoff

TLC reached 13 states and 14 steps. The chart draws 13 states and 12 arrows.
The chart does not draw 2 steps that stay in one chart state.

## ReportedConnectionHasMembership breaks
The shortest path has 4 steps:
0. No channel
1. Claude opens a channel: Open invitation
2. omit the join token: Missing join token
3. Codex connects as a pair: Separate pair message
4. save the pair: Connected but absent from list

## Rules that hold
OnlyMembersReceive, IntactHandoffWorks, ReadAfterIntactJoin, NoDeadlock
