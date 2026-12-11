# Footnote web app: the Next.js standalone server.
# Build from the repository root:
#   docker build -f apps/web/Dockerfile -t footnote-web .
#
# Runtime configuration: API_INTERNAL_URL, the API's address on the private
# network (read per request, so the same image works in every environment).

ARG NODE_IMAGE=node:24-bookworm-slim

FROM ${NODE_IMAGE} AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1 \
    NPM_CONFIG_FETCH_RETRIES=5 \
    NPM_CONFIG_FETCH_RETRY_MINTIMEOUT=20000 \
    NPM_CONFIG_FETCH_RETRY_MAXTIMEOUT=120000
COPY package.json package-lock.json ./
COPY apps/api/package.json apps/api/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
# npm retries a failed request but not a download cut off midway, which
# happens on slow or busy links. Retry the install: finished downloads are
# reused from the npm cache.
RUN for attempt in 1 2 3; do \
      npm ci --workspace @footnote/web --include-workspace-root --no-audit --no-fund && exit 0; \
      echo "npm ci failed (attempt $attempt of 3), retrying"; sleep 10; \
    done; exit 1
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/web apps/web
RUN npm run build --workspace @footnote/web

FROM ${NODE_IMAGE}
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    HOSTNAME=0.0.0.0 \
    PORT=3000
WORKDIR /app
COPY --from=build --chown=node:node /app/apps/web/.next/standalone ./
COPY --from=build --chown=node:node /app/apps/web/.next/static ./apps/web/.next/static
USER node
EXPOSE 3000
CMD ["node", "apps/web/server.js"]
