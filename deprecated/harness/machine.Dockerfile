FROM node:26.7.0-bookworm-slim

ENV PLAYWRIGHT_BROWSERS_PATH=/opt/ms-playwright

RUN apt-get update \
 && apt-get install -y --no-install-recommends tini=0.19.0-1+b3 procps=2:4.0.2-3 \
 && rm -rf /var/lib/apt/lists/*

# The person bot reads mail written by the relay, which runs as uid 1000.
RUN userdel -r node \
 && useradd -m -u 1000 -s /bin/bash person \
 && useradd -m -u 1001 -s /bin/bash dev \
 && chmod 0700 /home/person \
 && install -d -o person -g person -m 0700 /home/person/mail

RUN npm install -g --no-audit --no-fund --allow-scripts=@anthropic-ai/claude-code @anthropic-ai/claude-code@2.1.278

WORKDIR /opt/person-bot
COPY person-bot/package.json ./
RUN npm install --omit=dev --no-audit --no-fund \
 && npx playwright install --with-deps --no-shell chromium \
 && rm -rf /var/lib/apt/lists/* \
 && chmod -R a+rX /opt/ms-playwright
COPY person-bot/bot.ts ./

COPY --chmod=0755 <<'EOF' /usr/local/bin/xdg-open
#!/bin/sh
printf '%s\n' "$1" >> /run/handoff-open/queue
EOF

COPY --chmod=0755 <<'EOF' /usr/local/bin/handoff
#!/bin/sh
exec node /opt/handoff/packages/cli/src/main.ts "$@"
EOF

COPY --chmod=0755 <<'EOF' /usr/local/bin/machine-entrypoint
#!/bin/sh
set -eu
install -d -o dev -g dev -m 0755 /run/handoff-open
install -o dev -g dev -m 0644 /dev/null /run/handoff-open/queue
chown person:person /home/person/mail
chmod 0700 /home/person/mail
umask 077
head -c 32 /dev/urandom | od -An -tx1 | tr -d ' \n' > /home/person/bot-token
chown person:person /home/person/bot-token
cd /home/person
HOME=/home/person runuser -u person -- node /opt/person-bot/bot.ts &
exec sleep infinity
EOF

WORKDIR /home/dev
ENTRYPOINT ["/usr/bin/tini", "--", "/usr/local/bin/machine-entrypoint"]
