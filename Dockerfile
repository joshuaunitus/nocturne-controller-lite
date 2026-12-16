# syntax=docker/dockerfile:1

# Three stages so the image that runs carries none of what built it: no
# compiler, no dev dependencies, no source. Only Next's standalone server.

FROM node:22-alpine AS deps
WORKDIR /app
COPY package.json package-lock.json ./
RUN npm ci

FROM node:22-alpine AS build
WORKDIR /app
ENV NEXT_TELEMETRY_DISABLED=1
COPY --from=deps /app/node_modules ./node_modules
COPY . .
RUN npm run build

FROM node:22-alpine AS run
WORKDIR /app
ENV NODE_ENV=production \
    NEXT_TELEMETRY_DISABLED=1 \
    # The port `npm run dev` and `npm start` use too.
    PORT=3002 \
    # Inside a container the server has to listen on every interface, or the
    # published port cannot reach it. That makes it network-facing by
    # construction, and a request from the host arrives from the bridge rather
    # than from loopback, so nothing in here can tell a local visitor from a
    # remote one. Hence a password, always.
    HOSTNAME=0.0.0.0 \
    MCITY_NETWORK_FACING=1

# Not root. The data directory is created here, owned by that user, so a fresh
# named volume mounted over it inherits the ownership.
RUN addgroup -S app && adduser -S -G app app && mkdir .data && chown app:app .data

COPY --from=build --chown=app:app /app/.next/standalone ./
# The standalone server serves these only if they sit beside it.
COPY --from=build --chown=app:app /app/.next/static ./.next/static
COPY --from=build --chown=app:app /app/public ./public

USER app

# Keys, the password hash, switches, craft queues, logs and the saved leases.
# Losing this volume loses all of them, and the switches do not come back on.
VOLUME ["/app/.data"]
EXPOSE 3002

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s --retries=3 \
  CMD wget -q -O /dev/null http://127.0.0.1:3002/api/health || exit 1

CMD ["node", "server.js"]
