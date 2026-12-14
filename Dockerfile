# ==============================================================================
# Treeline Tracker Frontend - Next.js Production Dockerfile
# Optimized for Railway, Docker Compose, and Kubernetes Deployments
# ==============================================================================

# 1. Base image
FROM node:20-alpine AS base
RUN apk add --no-cache libc6-compat
WORKDIR /app

# 2. Dependencies
FROM base AS deps
WORKDIR /app

COPY package*.json ./
COPY packages/lora-mesh/package*.json ./packages/lora-mesh/
COPY backend/package*.json ./backend/

RUN npm ci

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

RUN addgroup --system --gid 1001 nodejs
RUN adduser --system --uid 1001 nextjs

COPY --from=builder /app/public ./public

# Copy standalone production artifacts
COPY --from=builder --chown=nextjs:nodejs /app/.next/standalone ./
COPY --from=builder --chown=nextjs:nodejs /app/.next/static ./.next/static

# Durable directory for the account store and the server data store (mount a volume here).
ENV TREELINE_DATA_DIR=/app/.data
RUN mkdir -p /app/.data && chown -R nextjs:nodejs /app/.data

USER nextjs

EXPOSE 3000

CMD ["node", "server.js"]

