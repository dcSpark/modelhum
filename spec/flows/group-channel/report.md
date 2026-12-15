# GroupChannel

TLC reached 185 states and 426 steps. The chart draws 20 states and 19 arrows.
The chart does not draw 60 steps that stay in one chart state.
The step you run /create-channel-here full-trust changes The channel and Trust at the same time.
The step you run /create-channel-here changes The channel and Trust at the same time.
The step you paste the same invitation into a third session changes The channel and Messages and turns at the same time.
The step you approve the colleague [while the request waits] changes Trust and A colleague at the same time.

## Rules that hold
ReusingInviteAddsSession, NoColleagueWithoutApprove, FullTrustNeverWithColleague, UnmentionedNeverWakesAtThree, TurnCapPausesAutoWakes, LeaveNeverClosesChannel, NoDeadlock
