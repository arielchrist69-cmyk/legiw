# syntax=docker/dockerfile:1

# --- Stage 1: Build REPLYDESK Vite React SPA & static assets ---
FROM node:22.23.5-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci --legacy-peer-deps --no-audit --no-fund

COPY index.html vite.config.ts tsconfig.json ./
COPY public ./public
COPY src ./src
COPY server ./server
COPY migrations ./migrations
COPY scripts ./scripts
COPY server.ts ./

ENV NODE_ENV=production
RUN npm run build

# --- Stage 2: Production runtime serving dist/ and API routes via server.ts ---
FROM node:22.23.5-slim AS runner
WORKDIR /app

ENV NODE_ENV=production
ENV PORT=8080
ENV SASPAY_ENVIRONMENT=sandbox

COPY package.json package-lock.json ./
RUN npm ci --omit=dev --legacy-peer-deps --no-audit --no-fund

COPY --from=builder /app/dist ./dist
COPY --from=builder /app/server ./server
COPY --from=builder /app/migrations ./migrations
COPY --from=builder /app/scripts ./scripts
COPY --from=builder /app/server.ts ./server.ts

RUN chown -R node:node /app
USER node

EXPOSE 8080

CMD ["node", "server.ts"]
