FROM node:26.13.1-bookworm-slim AS dependencies
WORKDIR /app
COPY runtime/package.json runtime/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
WORKDIR /app/runtime
COPY runtime/package.json ./
COPY runtime/*.ts ./
COPY shared/schemas/interviews.ts shared/schemas/ai.ts shared/schemas/ai-errors.ts /app/shared/schemas/
RUN cd /app && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26.13.1-bookworm-slim AS worker
WORKDIR /app/runtime
ENV NODE_ENV=production PI_CODING_AGENT_DIR=/tmp/pi
COPY --from=dependencies /app/node_modules /app/node_modules
COPY runtime/package.json runtime/*.ts ./
COPY shared/schemas/interviews.ts shared/schemas/ai.ts shared/schemas/ai-errors.ts /app/shared/schemas/
COPY skills /app/skills
USER node
CMD ["node", "worker.ts"]

FROM node:26.13.1-bookworm-slim AS coordinator
WORKDIR /app/runtime
ENV NODE_ENV=production
USER node
COPY --from=dependencies /app/node_modules /app/node_modules
COPY runtime/package.json runtime/contract.ts runtime/coordinator.ts runtime/pool.ts runtime/auth.ts runtime/errors.ts ./
COPY shared/schemas/interviews.ts shared/schemas/ai.ts shared/schemas/ai-errors.ts /app/shared/schemas/
CMD ["node", "coordinator.ts"]

FROM worker AS worker-server
CMD ["node", "worker-server.ts"]
