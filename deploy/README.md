# deploy

One Docker Compose stack behind a Cloudflare tunnel, the same shape as endline's: secrets come from Infisical as one file each, nothing listens on a public port.

| Service | What | Reachable from |
|---|---|---|
| `web` | Caddy: the built app on `APP_HOST`, and the `api` service on `API_HOST` | the tunnel only |
| `api` | `apps/server` with the sponsor, `/phoenix`, `/crowd` and, when `LIQUIDATOR_KEYPAIR` is set, the liquidator | `web` |
| `kora` | Kora 3.0.0 with `apps/server/kora/*.toml`, `RUST_LOG=warn` | `api` only: its own internal network, plus an egress network for the RPC |
| `tunnel` | cloudflared | outbound only |

Run: copy `env.example` to `.env`, run the Infisical agent with `infisical/agent-config.yaml` (fill the project id) so `SECRETS_ROOT` holds the five files, point the tunnel's two public hostnames at `http://web:80`, then `docker compose --env-file .env up -d --build` from this folder. The containers read each secret from `/run/secrets` into the environment at start (`secrets-env.sh`); an empty file means unset. Caddy trusts only the tunnel's fixed IP, takes the client IP from `CF-Connecting-IP` and passes Cloudflare's `CF-IPCountry` through, which the geofence reads; Caddy writes no access logs.

Before going live: fund the Kora sponsor key (about 0.5 SOL covers ~130 new accounts), open the liquidator's own pool account (`pnpm user open` in `scripts/`), and restrict every RPC key in the web bundle to `APP_HOST`.
