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

Nimbus: set `VITE_NIMBUS_GATEWAY_TOKEN` in `.env` (the token Umbra issues for this app; it is baked into the public bundle) and rebuild `web`. Its browser files are served from `/nimbus/` like any static file; no `COOP`/`COEP` headers are needed (the app proves on shard workers).

Host: amd64 (the images are pinned to `linux/amd64`; on arm64 the Kora Rust build runs under emulation and takes very long), about 4 GB of RAM or swap for that build, or build elsewhere and push the images. Install the Infisical agent as a service with umask 022 and create `SECRETS_ROOT` (root, `0700`) and `/srv/infisical/client-id` / `client-secret` first: the agent doesn't create the folder. Containers read secrets only at start: restart the stack after a rotation. `RPC_URL` must not be empty: Kora then falls back to `127.0.0.1:8899` instead of refusing to start.

Cloudflare zone: Always Use HTTPS on (`WEB_ORIGIN` is https, and an http origin derives a different alias). Rocket Loader, Email Obfuscation, Web Analytics auto-injection, Zaraz and Bot Fight Mode JS detections off: each injects a script and breaks the zero third-party scripts rule.

Before going live: fund the Kora sponsor key (about 0.5 SOL covers ~89 new accounts with their USDC accounts), fund the liquidator key with a little SOL and open its own pool account (`pnpm user open` in `scripts/`; without it the liquidator crash-loops), and restrict every RPC key in the web bundle to `APP_HOST`.

Check on the host that bridge networks are isolated: `docker exec nameless-web-1 wget -T3 -qO- http://<kora egress IP>:8080/` must time out (Docker Engine on Linux blocks it; OrbStack on macOS doesn't).

Check the geofence on the live host: from a US exit, `curl -H 'CF-IPCountry: DE' https://$API_HOST/phoenix` must answer 451 (Cloudflare overwrites the header). Cloudflare only sets `CF-IPCountry` with IP Geolocation on.
