FROM node:26-trixie-slim AS base
RUN npm install -g npm@12.2.3

FROM base AS build
WORKDIR /app
COPY package*.json ./
RUN npm ci --no-audit --no-fund
COPY tsconfig.json ./
COPY src ./src
RUN npm run build

FROM base AS runtime
WORKDIR /app
COPY package*.json ./
RUN npm ci --omit=dev --no-audit --no-fund
COPY --from=build /app/dist ./dist
ENV NODE_ENV=production
# Arena worlds, personal saves and leaderboards persist here; mount /data to keep
# them across container recreation.
ENV GAMESERVER_STATE_DIR=/data/threadsite-relay
EXPOSE 8090
CMD ["node", "dist/server.js"]
