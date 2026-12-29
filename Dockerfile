# -------- Dependencies --------
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS deps
RUN apk add --no-cache libc6-compat
WORKDIR /app
COPY package.json pnpm-lock.yaml ./
RUN corepack enable && pnpm install --frozen-lockfile

# -------- Build --------
FROM deps AS builder
ARG VITE_APP_NAME
ARG VITE_VAPID_PUBLIC_KEY
ENV VITE_APP_NAME=$VITE_APP_NAME
ENV VITE_VAPID_PUBLIC_KEY=$VITE_VAPID_PUBLIC_KEY
COPY . .
RUN rm -rf .output .vinxi node_modules/.vite node_modules/.cache && pnpm build

# -------- Production Runtime --------
FROM node:22-alpine@sha256:83d923b3c7447fd998cbada9d918d67f64efc7375a104f4ce681f0e8cd496400 AS runtime
WORKDIR /app

# Security: non-root user
RUN addgroup -g 1001 -S nodejs && \
    adduser -S -u 1001 -G nodejs nodejs

ENV NODE_ENV=production

# Copy Nitro server output (self-contained, no node_modules needed)
COPY --from=builder /app/.output ./.output
# Production boot wrapper — applies migrations, then starts the server
COPY --from=builder /app/boot.mjs ./
COPY --from=builder /app/src/config/env.schema.mjs ./src/config/env.schema.mjs
# Migration assets: SQL files + source runner
COPY --from=builder /app/drizzle ./drizzle
COPY --from=builder /app/src/db/migrate.ts ./src/db/migrate.ts
COPY --from=builder /app/package.json /app/pnpm-lock.yaml ./
RUN corepack enable && pnpm install --prod --frozen-lockfile

USER nodejs

EXPOSE 3000

# Checks the app and the database
HEALTHCHECK --interval=30s --timeout=5s --start-period=60s --start-interval=2s --retries=3 \
  CMD wget -q -O /dev/null "http://127.0.0.1:${PORT:-3000}/healthz" || exit 1

# boot.mjs applies pending Drizzle migrations against DATABASE_URL before
# starting the server. To run migrations standalone (e.g. CI smoke check):
#   node --experimental-strip-types src/db/migrate.ts
CMD ["node", "boot.mjs"]