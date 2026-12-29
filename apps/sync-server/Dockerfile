FROM node:24-slim

WORKDIR /app

# Create runtime directories with permissions for the built-in non-root node user
RUN mkdir -p /data /downloads /app/public && \
    chown -R node:node /app /data /downloads

COPY --chown=node:node package.json ./
COPY --chown=node:node src ./src

ENV NODE_ENV=production \
    HOST=0.0.0.0 \
    PORT=8792 \
    DATA_DIR=/data \
    WEB_DIR=/app/public \
    DOWNLOADS_DIR=/downloads \
    OPENRUNNER_LLM_UPSTREAM=http://host.docker.internal:11434 \
    MAX_SNAPSHOT_BYTES=33554432

USER node

EXPOSE 8792

HEALTHCHECK --interval=30s --timeout=5s --start-period=5s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:' + (process.env.PORT || 8792) + '/health').then(r => process.exit(r.ok ? 0 : 1)).catch(() => process.exit(1))"

CMD ["node", "src/server.mjs"]
