FROM node:26.7.0-bookworm-slim@sha256:4db36457f406501e6f608802e5da617e5fbd0e80b75901b6a09de1ae5a667d32
WORKDIR /repo
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY test/agents/package*.json test/agents/
RUN npm ci --prefix test/agents --ignore-scripts --no-audit --no-fund && \
    cd test/agents/node_modules/@anthropic-ai/claude-code && node install.cjs
COPY client/src client/src
COPY relay/src relay/src
COPY flavors.json ./
COPY .agents/plugins .agents/plugins
COPY .claude-plugin .claude-plugin
COPY plugins plugins
COPY test/harness.ts test/
COPY test/agents/*.mjs test/agents/
USER node
CMD ["node", "--test", "test/agents/session.mjs"]
