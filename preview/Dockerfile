FROM node:26-trixie-slim AS base
RUN npm install -g npm@12.2.3

FROM base AS relay
WORKDIR /relay
COPY gameserver/package*.json gameserver/tsconfig.json ./
RUN npm ci --no-audit --no-fund
COPY gameserver/src/ ./src/
RUN npm run build && npm prune --omit=dev --no-audit --no-fund

FROM base
ENV PLAYWRIGHT_BROWSERS_PATH=/ms-playwright
WORKDIR /app
COPY preview/package*.json ./
# The viewer bundle (dist/) is built here with three.js, then three itself is
# pruned back out: the runtime needs only the produced static files.
COPY preview/build-viewer.mjs ./
COPY preview/viewer/ ./viewer/
RUN npm ci --no-audit --no-fund \
    && node build-viewer.mjs \
    && npm prune --omit=dev --no-audit --no-fund \
    && npx playwright install --with-deps --no-shell chromium \
    && rm -rf /var/lib/apt/lists/*
COPY preview/*.mjs ./
COPY preview/browser-config.json ./
COPY --from=relay /relay/dist /relay/dist
COPY --from=relay /relay/node_modules /relay/node_modules
COPY --from=relay /relay/package.json /relay/package.json
USER node
EXPOSE 8931
HEALTHCHECK --interval=10s --timeout=5s --start-period=10s --retries=6 CMD ["node", "/app/healthcheck.mjs"]
CMD ["node", "/app/start.mjs"]
