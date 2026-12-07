# deploy

| Host | Served by |
|---|---|
| `shhh.markets`, `app.shhh.markets` | Cloudflare Pages project `shhh-web`: the landing, and the app at `/` on `app.shhh.markets` |
| `docs.shhh.markets` | Cloudflare Pages project `shhh-docs` |
| `api.shhh.markets` | This folder: one Docker Compose stack on `<host>` (Windows, Docker Desktop with Linux containers) behind a Cloudflare tunnel. Secrets come from Infisical as one file each; nothing listens on a public port |

| Service | What | Reachable from |
|---|---|---|
| `web` | Caddy: the `api` service on `API_HOST` | the tunnel only |
| `api` | `apps/server` with the sponsor, `/phoenix`, `/crowd` and `/predictions/*` | `web` |
| `liquidator` | `apps/server` with only the liquidator, so its key stays out of the internet-facing process | outbound only, own network |
| `kora` | Kora 3.0.0 with `apps/server/kora/kora.toml`: the pool sponsor | `api` only (internal network, plus egress for the RPC) |
| `kora-world` | The same image with `kora-world.toml` and its own key (`KORA_WORLD_SPONSOR_PRIVATE_KEY`): the predictions sponsor | `api` only, like `kora` |
| `tunnel` | cloudflared | outbound only |

`api` and `liquidator` share the `app` image: `apps/server` and its production dependencies only (`pnpm deploy --prod`), plus `testdata/`.

## Run

1. Clone to `C:\Users\<you>\shhh` (`git clone --config core.autocrlf=false git@github.com:part-time-small-brain/shhh.git`) and copy `env.example` to `deploy\.env`.
2. Create `C:\shhh-secrets`, then lock it down like `C:\infisical` (the agent's client secret): the Infisical agent service writes as SYSTEM, Docker Desktop reads as `<you>`: `icacls C:\shhh-secrets /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' '<you>:(OI)(CI)R'`
3. Append the templates in `infisical/agent-config.yaml` to the host's shared Infisical agent config (`C:\infisical\agent-config.yaml`) and add the agent's machine identity to the shhh Infisical project (read, `prod`). The agent writes the eight secret files to `SECRETS_ROOT` (`WORLD_API_KEY` and `JUPITER_API_KEY` may be empty: no predictions, keyless Jupiter).
4. Point the tunnel's public hostname `API_HOST` at `http://web:80`.
5. `docker compose --env-file .env up -d --build` from `deploy`.
6. Register autodeploy every 5 minutes, as the logged-in Windows user running Docker Desktop:

```powershell
$action = New-ScheduledTaskAction -Execute 'conhost.exe' -Argument '--headless powershell.exe -NoProfile -ExecutionPolicy Bypass -File "C:\Users\<you>\shhh\deploy\autodeploy.ps1"' -WorkingDirectory 'C:\Users\<you>\shhh'
$trigger = New-ScheduledTaskTrigger -Once -At (Get-Date).AddMinutes(5) -RepetitionInterval (New-TimeSpan -Minutes 5)
$principal = New-ScheduledTaskPrincipal -UserId "$env:USERDOMAIN\$env:USERNAME" -LogonType Interactive -RunLevel Limited
$settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -MultipleInstances IgnoreNew
Register-ScheduledTask -TaskName 'shhh-autodeploy' -Action $action -Trigger $trigger -Principal $principal -Settings $settings
```

Docker Desktop and the task run only while that user is signed in: after a reboot, sign in (or set up auto sign-in) and keep Docker Desktop's "start when you sign in" on.

`autodeploy.ps1` fetches `origin/main`, resets the checkout to it, rebuilds and restarts the stack unless only `apps/web/`, `apps/docs/` or markdown files changed since the `deployed` tag, then moves the tag. It logs to `shhh-deploy.log` next to the checkout. Don't keep local edits in this checkout.

Deploys wait for green CI: a commit deploys only once both CI jobs (`typescript`, `rust`) passed on it, and a failed one is held. `gh` must stay logged in on the host. The first run also waits for a green `main`; to skip its rebuild, `git tag deployed` the commit started in step 5.

## Cloudflare Pages

Both projects build from the repo root on pushes to `main`, with `NODE_VERSION=24.15.0`, `PNPM_VERSION=12.23.0` and `NEXT_TELEMETRY_DISABLED=1`. Turn Web Analytics off on both. Turn preview deployments off on `shhh-web`: the app runs only on its own origin, and previews would publish every branch's landing.

| Project | Build | Output | Custom domains | Build variables |
|---|---|---|---|---|
| `shhh-web` | `pnpm --filter @shhh/web build` | `apps/web/dist` | `shhh.markets`, `app.shhh.markets` | `VITE_APP_URL=https://app.shhh.markets`, `VITE_SERVER_URL=https://api.shhh.markets`, `VITE_ALIAS_RPC_URL`, `VITE_OWNER_RPC_URL`, `VITE_EXIT_RPC_URL` (a different provider each is recommended: one provider serving two sides scores their plans red), optional `VITE_NIMBUS_GATEWAY_TOKEN` |
| `shhh-docs` | `pnpm --filter @shhh/docs build` | `apps/docs/out` | `docs.shhh.markets` | none besides the three above |

Every `VITE_*` value ships in the public bundle. Shared-provider detection compares the RPC host's last two labels: keep every URL of one provider on the same domain. Headers are in each app's `public/_headers`; `apps/web/public/_redirects` sends `/docs/*` to `docs.shhh.markets` and `/app` to `app.shhh.markets/` on both web hosts. `apps/web/dist` has no `404.html`, so Pages serves `index.html` for unknown paths; the docs serve their own `404.html`.

| Topic | Behaviour |
|---|---|
| Secrets | Read from `/run/secrets/*` into the environment at start (`secrets-env.sh`); an empty file means unset. Restart after a rotation |
| Empty secrets | Kora refuses an empty `KORA_API_KEY`, but falls back to `127.0.0.1:8899` on an empty `RPC_URL`: never leave it empty |
| Caddy | Trusts only the tunnel's fixed IP: from it, takes the client IP from `CF-Connecting-IP` and passes `CF-IPCountry` through to the geofence; from any other peer drops `CF-IPCountry`, so the API answers 451. Writes no access or error logs (an error line would hold the client IP and `/sponsor`) |
| Nimbus | Set `VITE_NIMBUS_GATEWAY_TOKEN` (Umbra's token for this app, public once built) on `shhh-web` and redeploy it. Files served from `/nimbus/`, no `COOP`/`COEP` needed |
| Host | Windows, Docker Desktop with Linux containers, amd64 (images pin `linux/amd64`; on arm64 the Kora build is emulated and very slow), about 4 GB of RAM for Docker |
| Cloudflare zone | Always Use HTTPS on (`WEB_ORIGIN` is https, and an http origin derives a different alias). Rocket Loader, Email Obfuscation, Web Analytics auto-injection, Zaraz and Bot Fight Mode JS detections off: each injects a script and breaks the zero third-party scripts rule. IP Geolocation on (else no `CF-IPCountry`) |

## Before going live

1. Fund the Kora sponsor key: about 0.5 SOL covers ~89 new accounts with their USDC accounts. Fund the predictions sponsor key separately: each trade costs it 0.000065 SOL in fees (50,000 priority plus three signatures), a first buy in a market about 0.0033 SOL more in rent (outcome account and World's user settings, estimated, unverified), each USDC setup 0.002 SOL.
2. Fund the liquidator key with a little SOL and open its own pool account (`pnpm user open` in `scripts/`; without it the liquidator crash-loops).
3. Restrict every RPC key in the web bundle to `app.shhh.markets`.
4. Bridge networks are isolated: on the host, `docker exec shhh-web-1 wget -T3 -qO- http://<kora egress IP>:8080/` must time out.
5. Geofence: from a US exit, `curl -H 'CF-IPCountry: DE' https://$API_HOST/phoenix` must answer 451 (Cloudflare overwrites the header). From a French or German exit, `https://$API_HOST/predictions/sponsor` must answer 451 while `/phoenix` answers 200.
