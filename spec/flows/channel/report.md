# Channel

TLC reached 464 states and 1298 steps. The chart draws 26 states and 30 arrows.
The chart does not draw 252 steps that stay in one chart state.
The step the original caller finishes the join changes The conversation and The other session at the same time.
The step a different session retries and finishes the join changes The conversation and The other session at the same time.
The step the other session ends changes The conversation and The other session at the same time.

## Rules that hold
NothingSentWithoutYes, NeverToldOfItsOwn, OnlyTheTwoEnds, ANewSessionCanTakeOver, NoHolderBeforeCommit, RetryBelongsToCaller, ReusingPairLineKeepsHolder, NoDeadlock
