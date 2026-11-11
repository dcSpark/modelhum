FROM node:26.7.0-bookworm-slim

ENV HANDOFF_PORT=8080 \
    HANDOFF_DB=/data/relay.db \
    HANDOFF_DEV_MAIL_DIR=/mail \
    HANDOFF_RELAY_KEY_FILE=/data/relay-key.json

RUN install -d -o node -g node /data /mail

USER node
WORKDIR /opt/handoff
CMD ["node", "/opt/handoff/packages/relay/src/main.ts"]
