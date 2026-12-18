FROM node:26.13.1-bookworm-slim AS dependencies
WORKDIR /app
COPY runtime/package.json runtime/package-lock.json ./
RUN npm ci --ignore-scripts --no-audit --no-fund
WORKDIR /app/runtime
COPY runtime/package.json ./
COPY runtime/*.ts ./
COPY shared/schemas/interviews.ts shared/schemas/ai.ts shared/schemas/ai-errors.ts shared/schemas/ai-exclusions.ts /app/shared/schemas/
RUN cd /app && npm prune --omit=dev --ignore-scripts --no-audit --no-fund

FROM node:26.13.1-bookworm-slim AS worker
RUN apt-get update && apt-get install -y --no-install-recommends ripgrep && rm -rf /var/lib/apt/lists/* \
    && mkdir -p /repos /sessions && chown node:node /repos /sessions
WORKDIR /app/runtime
ENV NODE_ENV=production PI_CODING_AGENT_DIR=/tmp/pi PI_OFFLINE=1
COPY --from=dependencies /app/node_modules /app/node_modules
COPY runtime/package.json runtime/*.ts ./
COPY shared/schemas/interviews.ts shared/schemas/ai.ts shared/schemas/ai-errors.ts shared/schemas/ai-exclusions.ts /app/shared/schemas/
COPY shared/ai-exclusions.ts /app/shared/
COPY skills /app/skills
USER node
CMD ["node", "worker.ts"]

FROM node:26.13.1-bookworm-slim AS coordinator
RUN mkdir -p /sessions && chown node:node /sessions
WORKDIR /app/runtime
ENV NODE_ENV=production
USER node
COPY --from=dependencies /app/node_modules /app/node_modules
COPY runtime/package.json runtime/contract.ts runtime/coordinator.ts runtime/session-files.ts runtime/pool.ts runtime/auth.ts runtime/errors.ts runtime/url-safety.ts ./
COPY shared/schemas/interviews.ts shared/schemas/ai.ts shared/schemas/ai-errors.ts shared/schemas/ai-exclusions.ts /app/shared/schemas/
CMD ["node", "coordinator.ts"]

FROM worker AS worker-server
CMD ["node", "worker-server.ts"]
