FROM node:26.13.1-bookworm-slim AS build

WORKDIR /app
ENV NUXT_TELEMETRY_DISABLED=1

COPY package.json package-lock.json ./
RUN npm ci --no-audit --no-fund

COPY nuxt.config.ts tsconfig.json ./
COPY runtime/package.json ./runtime/package.json
COPY app ./app
COPY server ./server
COPY gateway ./gateway
COPY shared ./shared
COPY public ./public
RUN npm run build

FROM node:26.13.1-bookworm-slim AS forgia-runner
WORKDIR /app
COPY --from=build /app/node_modules/zod ./node_modules/zod
COPY shared/schemas/runner.ts shared/schemas/execution.ts shared/schemas/implementations.ts shared/schemas/ai.ts shared/schemas/ai-errors.ts shared/schemas/ai-exclusions.ts shared/schemas/interviews.ts ./shared/schemas/
COPY runner ./runner
COPY gateway ./gateway
COPY shared/schemas/connector.ts shared/schemas/gateway.ts ./shared/schemas/
COPY --from=build /app/node_modules/jose ./node_modules/jose
RUN install -d -o node -g node -m 0700 /var/lib/forgia/node /var/lib/forgia/runner-bootstrap /var/lib/forgia/gateway /var/lib/forgia/gateway-keys
USER node
ENTRYPOINT ["node","runner/forgia-runner.ts"]

FROM node:26.13.1-bookworm-slim AS runtime

RUN apt-get update && apt-get install -y --no-install-recommends git openssl ca-certificates && rm -rf /var/lib/apt/lists/*

WORKDIR /app
ENV NODE_ENV=production \
    NITRO_HOST=0.0.0.0 \
    PORT=3000

RUN mkdir -p /var/lib/forgia/repos /var/lib/forgia/files /var/lib/forgia/impl-workspaces && chown node:node /var/lib/forgia/repos /var/lib/forgia/files /var/lib/forgia/impl-workspaces
RUN install -d -o node -g node -m 0700 /var/lib/forgia/runner-ca /var/lib/forgia/runner-bootstrap
RUN install -d -o node -g node -m 0711 /var/lib/forgia/impl-steps
COPY --from=build --chown=node:node /app/.output ./.output

COPY scripts/migrate.mjs scripts/privileges.sql ./.output/server/scripts/
COPY server/lib/tenant-login.ts server/lib/migrations.ts server/lib/upgrade.ts ./.output/server/server/lib/
COPY server/domains/organizations/schema.ts ./.output/server/server/domains/organizations/
COPY server/database/migrations ./.output/server/server/database/migrations/
USER node
EXPOSE 3000
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD ["node", "--input-type=module", "-e", "try { const r = await fetch('http://127.0.0.1:3000/api/health'); process.exit(r.ok ? 0 : 1) } catch { process.exit(1) }"]

CMD ["node", ".output/server/index.mjs"]
