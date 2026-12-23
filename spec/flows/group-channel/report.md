# GroupChannel

TLC reached 188 states and 431 steps. The chart draws 22 states and 23 arrows.
The chart does not draw 60 steps that stay in one chart state.
The step you run /create-channel-here changes The channel and Trust at the same time.
The step you start two local AIs changes The channel and Trust at the same time.
The step you run /create-channel-here normal-trust changes The channel and Trust at the same time.
The step you paste the same invitation into a third session changes The channel and Messages and turns at the same time.
The step the other guest joins with the same invitation changes The channel and Messages and turns at the same time.
The step you approve the colleague [while the request waits] changes Trust and A colleague at the same time.

## Rules that hold
ReusingInviteAddsSession, NoColleagueWithoutApprove, FullTrustNeverWithColleague, UnmentionedNeverWakesAtThree, TurnCapPausesAutoWakes, LeaveNeverClosesChannel, LocalGroupStartsInMentionMode, NoDeadlock
