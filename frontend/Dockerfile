# syntax=docker/dockerfile:1
# Production build of the Next.js frontend for the staging stack
# (docker-compose.staging.yml). NEXT_PUBLIC_* values are inlined by `next build`,
# so they are build args; changing one needs a rebuild.

# ---- Builder: install, build, then drop dev dependencies ----
FROM node:22-bookworm-slim AS builder
WORKDIR /app

COPY package.json package-lock.json ./
RUN npm ci

COPY . .

ARG NEXT_PUBLIC_TURNSTILE_SITE_KEY
ARG NEXT_PUBLIC_ALLOW_MOCK_PAYMENTS=false
ENV NEXT_PUBLIC_TURNSTILE_SITE_KEY=$NEXT_PUBLIC_TURNSTILE_SITE_KEY \
    NEXT_PUBLIC_ALLOW_MOCK_PAYMENTS=$NEXT_PUBLIC_ALLOW_MOCK_PAYMENTS \
    NEXT_TELEMETRY_DISABLED=1

RUN npm run build && npm prune --omit=dev

# ---- Runtime: `next start` as a non-root user ----
FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1

COPY --from=builder --chown=node:node /app ./

USER node
EXPOSE 3000
CMD ["npm", "run", "start", "--", "-p", "3000", "-H", "0.0.0.0"]
