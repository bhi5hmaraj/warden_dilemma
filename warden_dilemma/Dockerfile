# Warden's Dilemma: one image with the game server, the web client and the
# Claude player (the server starts one per Claude seat).

FROM node:20-slim AS build
WORKDIR /app
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY client/package.json client/
COPY server/package.json server/
COPY agents/package.json agents/
RUN pnpm install --frozen-lockfile
COPY client client
COPY server server
COPY agents agents
RUN pnpm --filter warden-dilemma-client build && pnpm --filter warden-dilemma-server build

FROM node:20-slim
WORKDIR /app
ENV NODE_ENV=production \
    WD_LOG_DIR=/app/logs
RUN corepack enable
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
COPY client/package.json client/
COPY server/package.json server/
COPY agents/package.json agents/
# Full install: the Claude player runs from TypeScript through tsx (a dev
# dependency of the agents package).
RUN pnpm install --frozen-lockfile
COPY --from=build /app/server/dist server/dist
COPY --from=build /app/client/dist client/dist
COPY agents/src agents/src
COPY agents/tsconfig.json agents/
RUN mkdir -p /app/logs && chown -R node:node /app/logs
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=3s --start-period=10s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
CMD ["node", "server/dist/index.js"]
