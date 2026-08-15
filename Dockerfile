# syntax=docker/dockerfile:1

# ThikanaGhor API — production image for Render.
#
# Multi-stage: the build stage carries the TypeScript compiler, the Prisma CLI and every
# devDependency; none of that reaches the image that runs. The runtime stage installs
# production dependencies only and receives the compiled `dist` plus the generated Prisma
# client.
#
# Base is Debian slim rather than Alpine. Both would work — @node-rs/argon2 ships musl and
# glibc prebuilds — but Prisma's query engine is far better exercised against glibc, and a
# native-module mismatch here fails at *runtime*, on the login path, which is the worst
# place to discover it.

ARG NODE_VERSION=24-slim

# ── build ────────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION} AS build

WORKDIR /app

# Prisma's engines link against OpenSSL; the slim image does not ship it.
RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

# Dependencies are copied and installed before the source, so editing a file does not
# invalidate the install layer.
COPY package.json package-lock.json ./
RUN npm ci

# `prisma generate` reads the datasource block and would refuse to run with DATABASE_URL
# unset — but it never connects, so a syntactically valid dummy is enough. The real URL
# arrives from Render's environment at runtime.
#
# NEVER put a real connection string here. This file is committed, and anything on a RUN
# line is also written into the image's layer history, where `docker history` will print
# it back to anyone who has the image.
COPY prisma ./prisma
RUN DATABASE_URL="postgresql://build:build@localhost:5432/build" npx prisma generate

COPY tsconfig.json tsconfig.build.json ./
COPY src ./src
RUN npm run build

# ── runtime ──────────────────────────────────────────────────────────────────
FROM node:${NODE_VERSION} AS runtime

WORKDIR /app

RUN apt-get update \
  && apt-get install -y --no-install-recommends openssl ca-certificates \
  && rm -rf /var/lib/apt/lists/*

ENV NODE_ENV=production

COPY package.json package-lock.json ./
RUN npm ci --omit=dev && npm cache clean --force

# The generated client, taken from the build stage rather than regenerated here — the
# Prisma CLI is a devDependency and is deliberately absent from this image. `@prisma/client`
# is a thin re-export of `.prisma/client`, so both halves have to arrive.
COPY --from=build /app/node_modules/.prisma ./node_modules/.prisma
COPY --from=build /app/dist ./dist

# Schema and migrations. Not needed to serve requests; carried so that
# `prisma migrate deploy` can be run against this image if you ever prefer that to
# migrating from your own machine (see .env.production for both options).
COPY prisma ./prisma

# The `node` user ships with the base image (uid 1000). Nothing here is written to at
# runtime, so the whole tree can stay owned by root and read-only to the process.
USER node

# Documentation only: Render injects PORT and the app reads it (config/env.ts defaults to
# 4000 for local use). Express binds 0.0.0.0 by default, which is what the platform needs.
EXPOSE 4000

# Uses node itself rather than curl, which the slim image does not carry. Render performs
# its own health check against /api/health; this one makes `docker run` locally honest.
HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD node -e "fetch('http://127.0.0.1:'+(process.env.PORT||4000)+'/api/health').then(r=>process.exit(r.ok?0:1)).catch(()=>process.exit(1))"

# Node is PID 1 here, which is safe because server.ts registers SIGTERM and SIGINT
# handlers and closes the HTTP server and the Prisma pool before exiting. Render sends
# SIGTERM on every deploy, so without those handlers connections would be cut mid-request.
CMD ["node", "dist/server.js"]
