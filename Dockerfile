FROM node:22-bookworm-slim AS deps
WORKDIR /app
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ \
 && rm -rf /var/lib/apt/lists
ENV npm_config_build_from_source=true
COPY package.json package-lock.json ./
RUN --mount=type=cache,target=/root/.npm \
    npm ci
RUN cd node_modules/onnxruntime-node/bin/napi-v6 \
 && find . -mindepth 1 -maxdepth 1 -type d ! -name "$(node -p process.platform)" -exec rm -rf {} + \
 && cd "$(node -p process.platform)" \
 && find . -mindepth 1 -maxdepth 1 -type d ! -name "$(node -p process.arch)" -exec rm -rf {} +
FROM node:22-bookworm-slim AS prisma-cli
WORKDIR /cli
COPY package-lock.json /tmp/lock.json
RUN --mount=type=cache,target=/root/.npm \
    PRISMA_VER=$(node -p "require('/tmp/lock.json').packages['node_modules/prisma'].version") \
 && DOTENV_VER=$(node -p "require('/tmp/lock.json').packages['node_modules/dotenv'].version") \
 && printf '{"name":"prisma-cli","private":true}' > package.json \
 && npm install --no-audit --no-fund "prisma@$PRISMA_VER" "dotenv@$DOTENV_VER" \
 && rm -rf node_modules/@prisma/studio-core/dist/ui \
           node_modules/@prisma/dev/dist/runtime-assets \
           node_modules/@prisma/client \
 && cp node_modules/@prisma/engines/schema-engine-* /prisma-schema-engine

FROM node:22-bookworm-slim AS builder
WORKDIR /app
COPY --from=deps /app/node_modules ./node_modules
COPY . .
ENV DATABASE_URL="file:./build/placeholder.db"
RUN --mount=type=cache,target=/root/.npm \
    --mount=type=cache,target=/root/.cache \
    --mount=type=cache,target=/app/.next/cache \
    npx prisma generate \
 && npm run build \
 && npx esbuild src/scripts/import-dats.ts \
      --bundle --platform=node --format=esm \
      --external:@prisma/client \
      --external:@prisma/adapter-better-sqlite3 \
      --external:better-sqlite3 \
      --external:@huggingface/transformers \
      --outfile=dist/import-dats.mjs

FROM node:22-bookworm-slim AS runner
RUN rm -rf /usr/local/lib/node_modules/npm \
 && rm -f /usr/local/bin/npm /usr/local/bin/npx
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    HOSTNAME=0.0.0.0 \
    DATABASE_URL="file:/app/data/gamelist.db"
COPY --chown=node:node --from=builder /app/.next/standalone ./
COPY --chown=node:node --from=builder /app/node_modules/@prisma/adapter-better-sqlite3 ./node_modules/@prisma/adapter-better-sqlite3
COPY --chown=node:node --from=builder /app/node_modules/@prisma/driver-adapter-utils ./node_modules/@prisma/driver-adapter-utils
COPY --chown=node:node --from=builder /app/node_modules/@prisma/debug ./node_modules/@prisma/debug
COPY --chown=node:node --from=builder /app/.next/static ./.next/static
COPY --chown=node:node --from=builder /app/dist/import-dats.mjs ./import-dats.mjs
COPY --chown=node:node docker-entrypoint.sh ./docker-entrypoint.sh
RUN chmod +x docker-entrypoint.sh && mkdir -p /app/data /app/public \
 && chown node:node /app/data /app/public
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||3000)+'/api/stats').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"
USER node
EXPOSE 3000
ENTRYPOINT ["./docker-entrypoint.sh"]

FROM prisma-cli AS migrator
RUN apt-get update \
 && apt-get install -y --no-install-recommends openssl \
 && rm -rf /var/lib/apt/lists
WORKDIR /cli
ENV PRISMA_SCHEMA_ENGINE_BINARY=/prisma-schema-engine \
    PRISMA_ENGINES_CHECKSUM_IGNORE_MISSING=1 \
    DATABASE_URL="file:/app/data/gamelist.db"
COPY prisma.config.ts ./
COPY prisma/schema.prisma ./prisma/schema.prisma
ENTRYPOINT ["sh", "-c", "mkdir -p /app/data && node ./node_modules/prisma/build/index.js db push"]