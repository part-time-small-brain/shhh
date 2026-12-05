# deploy

One Docker Compose stack behind a Cloudflare tunnel, the same shape as endline's: secrets come from Infisical as one file each, nothing listens on a public port.

| Service | What | Reachable from |
|---|---|---|
| `web` | Caddy: the built app on `APP_HOST`, and the `api` service on `API_HOST` | the tunnel only |
| `api` | `apps/server` with the sponsor, `/phoenix` and `/crowd` | `web` |
| `liquidator` | `apps/server` with only the liquidator (its key never sits in the internet-facing process) | nothing: its own network, outbound only |
| `kora` | Kora 3.0.0 with `apps/server/kora/*.toml`, `RUST_LOG=warn` | `api` only: its own internal network, plus an egress network for the RPC |
| `tunnel` | cloudflared | outbound only |

Run: copy `env.example` to `.env`, run the Infisical agent with `infisical/agent-config.yaml` (fill the project id) so `SECRETS_ROOT` holds the five files, point the tunnel's two public hostnames at `http://web:80`, then `docker compose --env-file .env up -d --build` from this folder. The containers read each secret from `/run/secrets` into the environment at start (`secrets-env.sh`); an empty file means unset. Caddy trusts only the tunnel's fixed IP: from it, it takes the client IP from `CF-Connecting-IP` and passes Cloudflare's `CF-IPCountry` through, which the geofence reads; from any other peer it drops `CF-IPCountry`, so the API answers 451; Caddy writes no access or error logs (an error log line would hold the client IP and `/sponsor`).

Secret files: the containers run as different users (Kora `nobody`, server `node`, cloudflared its own), and Compose file secrets are bind mounts that keep the host file mode, so keep `SECRETS_ROOT` root-owned `0700` and the files `0644`; a `0600` file crash-loops the service that reads it. Kora refuses to start with an empty `KORA_API_KEY`.

Before going live: fund the Kora sponsor key (about 0.5 SOL covers ~89 new accounts with their USDC accounts), open the liquidator's own pool account (`pnpm user open` in `scripts/`), and restrict every RPC key in the web bundle to `APP_HOST`.

Check the geofence on the live host: from a US exit, `curl -H 'CF-IPCountry: DE' https://$API_HOST/phoenix` must answer 451 (Cloudflare overwrites the header). Cloudflare only sets `CF-IPCountry` with IP Geolocation on.
