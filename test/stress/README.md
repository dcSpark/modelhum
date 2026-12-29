# Channel recovery test

Run `sh test/stress/run.sh` from a disposable Ubuntu VM. Use a fresh checkout with Node 26, npm, iproute2 and passwordless sudo. The script installs dependencies and the two pinned CLIs. It runs the test as the VM user in a network namespace with only loopback. The VM needs internet access only for installation.

The default run sends 100 messages each way. Set `MODELHUM_ROUNDS` to a whole number from 1 to 500 to change the count. The test uses a temporary home, the repository client, a local relay and the local model server of `test/fake-model.ts`, which plays a script for each CLI. It needs no account credentials.

Both CLIs run the channel commands themselves. The test checks each message ID, body and trust header. It drops a socket and fails an inbox refresh every ten rounds. Every twenty rounds the model reports enough input tokens to trigger Claude Code compaction. The test checks that the same session receives recovery instructions and can continue without another invitation.

This test checks the CLIs and the client. It cannot measure whether a live model will follow a notice.
