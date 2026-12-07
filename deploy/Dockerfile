FROM rust:1.97.1-bookworm AS kora-build
RUN cargo install kora-cli --version 3.0.0 --locked

FROM debian:bookworm-20251208-slim AS kora
RUN apt-get update && apt-get install -y --no-install-recommends ca-certificates && rm -rf /var/lib/apt/lists/*
COPY --from=kora-build /usr/local/cargo/bin/kora /usr/local/bin/kora
COPY apps/server/kora/kora.toml apps/server/kora/kora-world.toml apps/server/kora/signers.toml /etc/kora/
COPY deploy/secrets-env.sh /usr/local/bin/secrets-env
USER nobody
ENTRYPOINT ["secrets-env"]
CMD ["sh", "-c", "test -n \"$KORA_API_KEY\" || { echo KORA_API_KEY is empty >&2; exit 1; }; exec kora --config /etc/kora/${KORA_CONFIG:-kora.toml} rpc start --signers-config /etc/kora/signers.toml --port 8080"]

FROM node:24.15.0-slim AS deps
RUN corepack enable
WORKDIR /app
COPY package.json pnpm-lock.yaml pnpm-workspace.yaml ./
RUN pnpm fetch
COPY tsconfig.base.json ./
COPY testdata testdata
COPY packages packages
COPY apps apps
COPY scripts scripts
RUN pnpm install --prefer-offline --frozen-lockfile

FROM deps AS server
RUN pnpm --filter @nameless/server deploy --prod --prefer-offline /out
RUN cp -r testdata /out/node_modules/.pnpm/@nameless+sdk@*/node_modules/

FROM node:24.15.0-slim AS app
COPY deploy/secrets-env.sh /usr/local/bin/secrets-env
COPY tsconfig.base.json /app/
COPY testdata /app/testdata
COPY --from=server /out /app/apps/server
WORKDIR /app/apps/server
USER node
ENTRYPOINT ["secrets-env"]
CMD ["./node_modules/.bin/tsx", "src/main.ts"]

FROM deps AS web-build
ARG VITE_ALIAS_RPC_URL
ARG VITE_OWNER_RPC_URL
ARG VITE_EXIT_RPC_URL
ARG VITE_NIMBUS_GATEWAY_TOKEN
ARG VITE_SERVER_URL
RUN pnpm --filter @nameless/web build

FROM deps AS docs-build
ENV NEXT_TELEMETRY_DISABLED=1
RUN pnpm --filter @nameless/docs build

FROM caddy:2.11.7-alpine AS web
COPY deploy/Caddyfile /etc/caddy/Caddyfile
COPY --from=web-build /app/apps/web/dist /srv
COPY --from=docs-build /app/apps/docs/out /srv/docs
