# syntax=docker/dockerfile:1
# Plenty Connect: a small image (node:22-alpine), runs as the "node" user (uid 1000), keeps everything
# in /data and works with a read-only root filesystem. No npm packages: the server only needs Node.
ARG NODE_IMAGE=node:22.23-alpine
FROM ${NODE_IMAGE}
LABEL org.opencontainers.image.title="Plenty Connect" \
      org.opencontainers.image.description="Self-hosted household server for the Plenty apps: sync and backups at home and away, Home Assistant, and a web page to see and download your data" \
      org.opencontainers.image.licenses="GPL-3.0-only" \
      org.opencontainers.image.source="https://github.com/plentysoftware/plenty-connect"
ENV NODE_ENV=production PORT=8787 DATA_DIR=/data
WORKDIR /app
COPY package.json LICENSE ./
COPY src ./src
COPY public ./public
COPY scripts ./scripts
RUN apk add --no-cache tzdata && mkdir -p /data && chown node:node /data
USER node
VOLUME /data
EXPOSE 8787
HEALTHCHECK --interval=60s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||8787)+'/api/v1/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"
CMD ["node", "--disable-warning=ExperimentalWarning", "src/server.mjs"]
