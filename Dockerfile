# Two stages: the compilers that build better-sqlite3 and Next stay home
# instead of riding along in the image that faces the network.
FROM node:22-bookworm-slim AS build
WORKDIR /app

# better-sqlite3 compiles from source when no prebuilt binary matches.
RUN apt-get update \
 && apt-get install -y --no-install-recommends python3 make g++ ca-certificates \
 && rm -rf /var/lib/apt/lists/*

COPY package.json package-lock.json ./
RUN npm ci

COPY . .
RUN npm run build && npm prune --omit=dev

FROM node:22-bookworm-slim AS runtime
WORKDIR /app
ENV NODE_ENV=production \
    PORT=3000 \
    DATABASE_URL=/data/warden.db \
    WARDEN_APP_DEFINITIONS_DIR=/app/apps

COPY --chown=1000:1000 --from=build /app/node_modules ./node_modules
COPY --chown=1000:1000 --from=build /app/.next ./.next
COPY --chown=1000:1000 --from=build /app/public ./public
COPY --chown=1000:1000 --from=build /app/package.json ./package.json
COPY --chown=1000:1000 --from=build /app/drizzle ./drizzle
COPY --chown=1000:1000 --from=build /app/apps ./apps
COPY --chown=1000:1000 --from=build /app/scripts/migrate.mjs /app/scripts/setup.mjs ./scripts/

RUN mkdir -p /data && chown 1000:1000 /data
VOLUME /data
EXPOSE 3000
USER 1000:1000

HEALTHCHECK --interval=30s --timeout=5s --start-period=20s \
  CMD node -e "fetch('http://127.0.0.1:3000/health').then(r=>process.exit(r.ok?0:1),()=>process.exit(1))"

# `start` migrates first: a container that cannot migrate must not serve.
CMD ["npm", "run", "start"]
