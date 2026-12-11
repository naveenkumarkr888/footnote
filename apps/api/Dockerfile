# Footnote API: HTTP server and ingestion worker in one image (PROCESS_ROLE picks the role).
# Build from the repository root:
#   docker build -f apps/api/Dockerfile -t footnote-api .
#
# The embedding and reranking models are downloaded at build time and baked
# into the image, so containers start fast and never need Hugging Face.

ARG NODE_IMAGE=node:24-bookworm-slim

# ---- all dependencies needed to build the API
FROM ${NODE_IMAGE} AS deps
WORKDIR /app
# CPU inference only: stop onnxruntime-node from downloading GPU binaries.
ENV ONNXRUNTIME_NODE_INSTALL=skip \
    NPM_CONFIG_FETCH_RETRIES=5 \
    NPM_CONFIG_FETCH_RETRY_MINTIMEOUT=20000 \
    NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=120000
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
# npm retries a failed request but not a download cut off midway, which
# happens on slow or busy links (onnxruntime-node alone is over 100 MB).
# Retry the install: finished downloads are reused from the npm cache.
RUN for attempt in 1 2 3; do \
      npm ci --workspace @footnote/api --include-workspace-root --no-audit --no-fund && exit 0; \
      echo "npm ci failed (attempt $attempt of 3), retrying"; sleep 10; \
    done; exit 1

# ---- bundle the server and download the models
FROM deps AS build
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/api apps/api
RUN npm run build --workspace @footnote/api
RUN cd apps/api && MODELS_DIR=/app/models npx tsx scripts/download-models.ts

# ---- production dependencies only
# Installed from the npm cache the deps stage filled, so each package is
# downloaded once per build.
FROM deps AS prod-deps
# The shared package is bundled into dist/, so its workspace link is dropped.
# onnxruntime-node ships binaries for every OS; only Linux is kept.
# Under Node, transformers.js inlines the onnxruntime-web code it needs and
# runs models on onnxruntime-node, so the browser package (140 MB) goes too.
RUN rm -rf node_modules apps/*/node_modules packages/*/node_modules \
  && npm ci --workspace @footnote/api --omit=dev --prefer-offline --no-audit --no-fund \
  && mkdir -p apps/api/node_modules \
  && rm -rf node_modules/@footnote \
    node_modules/onnxruntime-web \
    node_modules/onnxruntime-node/bin/napi-v*/darwin \
    node_modules/onnxruntime-node/bin/napi-v*/win32

# ---- runtime
FROM ${NODE_IMAGE}
# jemalloc instead of glibc's malloc. ONNX Runtime frees its working memory
# after every batch, but glibc kept the freed memory in per-thread pools, so
# the API grew to 700+ MB on a 1 GB machine. jemalloc gives it back.
RUN apt-get update \
  && apt-get install -y --no-install-recommends libjemalloc2 \
  && rm -rf /var/lib/apt/lists/* \
  && ln -s "$(dpkg -L libjemalloc2 | grep 'libjemalloc\.so\.2$')" /usr/local/lib/libjemalloc.so.2
ENV NODE_ENV=production \
    PORT=4000 \
    MODELS_DIR=/app/models \
    MODELS_ALLOW_DOWNLOAD=false \
    LD_PRELOAD=/usr/local/lib/libjemalloc.so.2
# A preload that fails is only a warning at run time, so check it here.
RUN node -e "process.exit(require('node:fs').readFileSync('/proc/self/maps', 'utf8').includes('libjemalloc') ? 0 : 1)"
WORKDIR /app/apps/api
COPY --from=prod-deps /app/node_modules /app/node_modules
COPY --from=prod-deps /app/apps/api/node_modules ./node_modules
COPY --from=build /app/models /app/models
COPY --from=build /app/apps/api/package.json ./package.json
COPY --from=build /app/apps/api/drizzle ./drizzle
COPY --from=build /app/apps/api/dist ./dist
USER node
EXPOSE 4000
CMD ["node", "dist/main.js"]
