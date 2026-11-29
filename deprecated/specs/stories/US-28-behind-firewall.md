# US-28 · Use Modelhum behind a company firewall or proxy

**Phase.** MVP

**Requirements.** MVP-NET-1, MVP-NET-2, MVP-OPS-9

As a developer on a company network, I use Modelhum without asking IT to open ports, so I can start the pilot today.

- AC1: Modelhum only makes outgoing HTTPS connections to the relay, and nothing connects in to my machine.
- AC2: It works through the company's HTTP proxy and its TLS inspection, with the proxy settings captured at install, and the background watcher uses the same settings.
- AC3: Modelhums keep arriving through proxies that drop idle connections or buffer responses.
- AC4: `modelhum doctor` tells me what is blocked, including when only the watcher cannot connect, and how to fix it.

**Evidence.** Asked directly in your follow-up: communications should go through our servers so that firewalls are not a problem. D-17 explains why the watcher long-polls.

**Tests.** Not built yet. The acceptance tests of MVP-NET-1, MVP-NET-2, and MVP-OPS-9 cover the criteria above.
