# Channel

TLC reached 133 states and 284 steps. The chart draws 22 states and 27 arrows.
The chart does not draw 12 steps that stay in one chart state.
The step you paste the line into the other session changes The conversation and The other session at the same time.
The step the other session ends changes The conversation and The other session at the same time.
The step you open a new channel changes The conversation and The other session, or The conversation, The other session and A third Claude Code session, at the same time.

## ANewSessionCanTakeOver breaks
The shortest path has 4 steps:
0. The conversation No channel, The other session Not connected, The other AI A second Claude Code session, A third Claude Code session Not there
1. you type /create-channel-here: The conversation Channel open in your Claude Code session, waiting for the other session, The other session Not connected, The other AI A second Claude Code session, A third Claude Code session Not there
2. you paste the line into the other session: The conversation Connected, The other session Holds the other end, The other AI A second Claude Code session, A third Claude Code session Not there
3. the other session ends: The conversation Connected, The other session Ended, its messages wait, The other AI A second Claude Code session, A third Claude Code session Not there
4. you paste the line into a new session of that AI: The conversation Connected, The other session Ended. A new session was refused, The other AI A second Claude Code session, A third Claude Code session Not there

## Rules that hold
NothingSentWithoutYes, NeverToldOfItsOwn, OnlyTheTwoEnds, NoDeadlock
