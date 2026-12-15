FROM node:26-bookworm-slim AS web
WORKDIR /build
COPY package.json package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
COPY web web
COPY client/src client/src
COPY relay/src/mcp-wire.ts relay/src/
RUN node web/build.mjs

FROM node:26-bookworm-slim

ENV NODE_ENV=production \
    PORT=8080 \
    MODELHUM_DB=/data/relay.db

RUN install -d -o node -g node /data
WORKDIR /opt/modelhum/relay
COPY --chown=node:node relay/src ./src
COPY --from=web --chown=node:node /build/relay/src/modelhum.html ./src/modelhum.html
COPY --chown=node:node install.sh install.ps1 flavors.json /opt/modelhum/

USER node
EXPOSE 8080
VOLUME ["/data"]
HEALTHCHECK --interval=30s --timeout=3s --start-period=5s \
  CMD node -e "fetch('http://127.0.0.1:' + process.env.PORT + '/healthz').then((r) => process.exit(r.ok ? 0 : 1), () => process.exit(1))"

CMD ["node", "src/main.ts"]
