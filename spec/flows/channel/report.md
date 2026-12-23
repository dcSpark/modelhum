# Channel

TLC reached 386 states and 965 steps. The chart draws 24 states and 26 arrows.
The chart does not draw 216 steps that stay in one chart state.
The step the original caller finishes the join changes The conversation and The other session at the same time.
The step a different session retries and finishes the join changes The conversation and The other session at the same time.

## Rules that hold
NothingSentBeforeYouConnect, NeverToldOfItsOwn, OnlyTheTwoEnds, ANewSessionCanTakeOver, NoHolderBeforeCommit, RetryBelongsToCaller, ReusingPairLineKeepsHolder, NoDeadlock
