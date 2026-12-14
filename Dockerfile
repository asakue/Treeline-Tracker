# ==============================================================================
# Treeline Tracker Frontend - Next.js Production Dockerfile
# Optimized for Railway, Docker Compose, and Kubernetes Deployments
# ==============================================================================

# 1. Base image
# Debian slim, not Alpine: the optional native argon2 module ships prebuilt binaries for glibc, so
# password hashing in production is Argon2id rather than the scrypt fallback. On musl the prebuild is
# skipped by npm and the app would silently degrade.
FROM node:22-bookworm-slim AS base
RUN apt-get update  && apt-get install -y --no-install-recommends ca-certificates openssl  && rm -rf /var/lib/apt/lists/*
WORKDIR /app

# 2. Dependencies
FROM base AS deps
WORKDIR /app

COPY package*.json ./
COPY packages/lora-mesh/package*.json ./packages/lora-mesh/
COPY backend/package*.json ./backend/

RUN npm ci

# Fail the build instead of degrading silently: without this binary the app falls back to scrypt.
RUN node -e "require('argon2'); console.log('argon2 ok')"

# 3. Builder
FROM base AS builder
WORKDIR /app

COPY --from=deps /app/node_modules ./node_modules
COPY . .

ENV NEXT_TELEMETRY_DISABLED=1
ENV NODE_ENV=production

# Build dependencies and Next.js standalone application
RUN npm run build --workspace=@treeline/lora-mesh
RUN npm run build

# 4. Runner
FROM base AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV NEXT_TELEMETRY_DISABLED=1
ENV PORT=3000
ENV HOSTNAME="0.0.0.0"
# AUTH_JWT_SECRET is validated at first use and must be provided at runtime.

RUN groupadd --system --gid 1001 nodejs  && useradd --system --uid 1001 --gid nodejs nextjs

COPY --from=builder /app/public ./public

# Copy standalone production artifacts
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Durable directory for the account store and the server data store (mount a volume here).
ENV TREELINE_DATA_DIR=/app/.data
RUN mkdir -p /app/.data && chown -R nextjs:nodejs /app/.data

# A mounted volume arrives owned by root and hides the directory created above, so the container
# starts as root just long enough to hand the data directory to  and then drops privileges.
COPY --chown=root:root docker-entrypoint.sh /usr/local/bin/docker-entrypoint.sh
RUN chmod 0755 /usr/local/bin/docker-entrypoint.sh

EXPOSE 3000

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]

