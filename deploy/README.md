# deploy

One Docker Compose stack behind a Cloudflare tunnel. Secrets come from Infisical as one file each; nothing listens on a public port.

| Service | What | Reachable from |
|---|---|---|
| `web` | Caddy: the built app and the docs (`/docs/`) on `APP_HOST`, and the `api` service on `API_HOST` | the tunnel only |
| `api` | `apps/server` with the sponsor, `/phoenix`, `/crowd` and `/predictions/*` | `web` |
| `liquidator` | `apps/server` with only the liquidator, so its key stays out of the internet-facing process | outbound only, own network |
| `kora` | Kora 3.0.0 with `apps/server/kora/kora.toml`: the pool sponsor | `api` only (internal network, plus egress for the RPC) |
| `kora-world` | The same image with `kora-world.toml` and its own key (`KORA_WORLD_SPONSOR_PRIVATE_KEY`): the predictions sponsor | `api` only, like `kora` |
| `tunnel` | cloudflared | outbound only |

`api` and `liquidator` share the `app` image: `apps/server` and its production dependencies only (`pnpm deploy --prod`), plus `testdata/`.

## Run

1. Copy `env.example` to `.env`.
2. Run the Infisical agent with `infisical/agent-config.yaml` (fill the project id) to write the eight secret files to `SECRETS_ROOT` (`WORLD_API_KEY` and `JUPITER_API_KEY` may be empty: no predictions, keyless Jupiter).
3. Point the tunnel's two public hostnames at `http://web:80`.
4. `docker compose --env-file .env up -d --build` from this folder.

| Topic | Behaviour |
|---|---|
| Secrets | Read from `/run/secrets/*` into the environment at start (`secrets-env.sh`); an empty file means unset. Restart after a rotation |
| Secret file modes | Containers run as different users and Compose secrets keep the host file mode: `SECRETS_ROOT` root-owned `0700`, files `0644`. A `0600` file crash-loops its reader |
| Empty secrets | Kora refuses an empty `KORA_API_KEY`, but falls back to `127.0.0.1:8899` on an empty `RPC_URL`: never leave it empty |
| Docs | `apps/docs`, a static export built in the `web` image and served from `/docs/` on `APP_HOST`: `/docs` redirects to `/docs/`, a directory without its slash redirects to it, hashed `_next/static` files are cached for a year, everything else `no-cache`, unknown paths get the docs' 404 page. Every error response is `no-store`, so a missing hashed file isn't cached for a year |
| Caddy | Trusts only the tunnel's fixed IP: from it, takes the client IP from `CF-Connecting-IP` and passes `CF-IPCountry` through to the geofence; from any other peer drops `CF-IPCountry`, so the API answers 451. Writes no access or error logs (an error line would hold the client IP and `/sponsor`) |
| Nimbus | Set `VITE_NIMBUS_GATEWAY_TOKEN` (Umbra's token for this app, public once built) and rebuild `web`. Files served from `/nimbus/`, no `COOP`/`COEP` needed |
| Host | amd64 (images pin `linux/amd64`; on arm64 the Kora build is emulated and very slow) with about 4 GB of RAM or swap, or build elsewhere and push |
| Infisical agent | A service with umask 022. Create `SECRETS_ROOT` and `/srv/infisical/client-id` / `client-secret` first: the agent doesn't create the folder |
| Cloudflare zone | Always Use HTTPS on (`WEB_ORIGIN` is https, and an http origin derives a different alias). Rocket Loader, Email Obfuscation, Web Analytics auto-injection, Zaraz and Bot Fight Mode JS detections off: each injects a script and breaks the zero third-party scripts rule. IP Geolocation on (else no `CF-IPCountry`) |

## Before going live

1. Fund the Kora sponsor key: about 0.5 SOL covers ~89 new accounts with their USDC accounts. Fund the predictions sponsor key separately: each trade costs it 0.000065 SOL in fees (50,000 priority plus three signatures), a first buy in a market about 0.0033 SOL more in rent (outcome account and World's user settings, estimated, unverified), each USDC setup 0.002 SOL.
2. Fund the liquidator key with a little SOL and open its own pool account (`pnpm user open` in `scripts/`; without it the liquidator crash-loops).
3. Restrict every RPC key in the web bundle to `APP_HOST`.
4. Bridge networks are isolated: `docker exec nameless-web-1 wget -T3 -qO- http://<kora egress IP>:8080/` must time out (Docker Engine on Linux blocks it; OrbStack on macOS doesn't).
5. Geofence: from a US exit, `curl -H 'CF-IPCountry: DE' https://$API_HOST/phoenix` must answer 451 (Cloudflare overwrites the header). From a French or German exit, `https://$API_HOST/predictions/sponsor` must answer 451 while `/phoenix` answers 200.
