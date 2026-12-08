# ASTINUS v8.0.0 — Zero-Dependency Rootless Production Container (Home Server Mini-PC / Pi 5)
FROM node:22-alpine

ENV NODE_ENV=production \
    JARVIS_HOST=127.0.0.1 \
    JARVIS_PORT=8787 \
    JARVIS_DATA_DIR=/data

WORKDIR /app

# Zero npm install needed — pure Node 22 built-ins!
COPY --chown=node:node . /app

RUN mkdir -p /data && chown node:node /data && chmod 700 /data

USER node
VOLUME ["/data"]

EXPOSE 8787 8788

HEALTHCHECK --interval=30s --timeout=5s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.JARVIS_PORT || 8787) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "server.mjs"]
