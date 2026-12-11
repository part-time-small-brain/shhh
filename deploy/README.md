# deploy

| Host | Served by |
|---|---|
| `shhh.markets`, `app.shhh.markets` | Cloudflare Pages project `shhh-web`: the landing, and the app at `/`, `/trade`, `/predict` and `/portfolio` on `app.shhh.markets` |
| `docs.shhh.markets` | Cloudflare Pages project `shhh-docs` |
| `api.shhh.markets` | This folder: one Docker Compose stack on `<host>` (Windows, Docker Desktop with Linux containers) behind a Cloudflare tunnel. Secrets come from Infisical as one file each; nothing listens on a public port |
| `logs.shhh.markets` | The same stack's `logs` service, through the same tunnel, behind Cloudflare Access |

| Service | What | Reachable from |
|---|---|---|
| `web` | Caddy: the `api` service on `API_HOST` | the tunnel only |
| `api` | `apps/server` with the sponsor, `/phoenix`, `/crowd` and `/predictions/*` | `web` |
| `liquidator` | `apps/server` with only the liquidator, so its key stays out of the internet-facing process | outbound only but for the monitor, own network |
| `kora` | Kora 3.0.0 with `apps/server/kora/kora.toml`: the pool sponsor | `api` only (internal network, plus egress for the RPC) |
| `kora-world` | The same image with `kora-world.toml` and its own key (`KORA_WORLD_SPONSOR_PRIVATE_KEY`): the predictions sponsor | `api` only, like `kora` |
| `monitor` | `apps/server` with only the [monitor](#alerts-and-logs): public addresses, `RPC_URL` and `ALERT_WEBHOOK_URL`, no keys. Keeps its open alerts on the `monitor-data` volume | outbound only, own network and the liquidator's |
| `logs` | Dozzle: logs of the containers labelled `shhh.logs=on` (all of the above and `tunnel`) | the tunnel only, behind Cloudflare Access |
| `docker` | wollomatic socket-proxy. Allows only `GET` on `_ping`, `version`, `info`, `events`, the container list and each container's `json`, `logs` and `stats` (plus `HEAD /_ping`); refuses every other path and method (exec, attach, archive, export, any write), so container files and secrets can't be read through it | `logs` only (internal network, `SP_ALLOWFROM=logs`) |
| `tunnel` | cloudflared over HTTP/2 (TCP): over QUIC (UDP), requests to this host timed out | outbound only |

`api`, `liquidator` and `monitor` share the `app` image: `apps/server` and its production dependencies only (`pnpm deploy --prod`), plus `testdata/`.

## Run

1. Clone to `C:\Users\<you>\shhh` (`git clone --config core.autocrlf=false git@github.com:part-time-small-brain/shhh.git`) and copy `env.example` to `deploy\.env`.
2. Create `C:\shhh-secrets`, then lock it down like `C:\infisical` (the agent's client secret): the Infisical agent service writes as SYSTEM, Docker Desktop reads as `<you>`: `icacls C:\shhh-secrets /inheritance:r /grant:r 'SYSTEM:(OI)(CI)F' '<you>:(OI)(CI)R'`
3. Append the templates in `infisical/agent-config.yaml` to the host's shared Infisical agent config (`C:\infisical\agent-config.yaml`) and add the agent's machine identity to the shhh Infisical project (read, `prod`). The agent service (installed with `infisical service install`) reads its own copy of the config, so copy the shared one over it and restart the service: `Copy-Item C:\infisical\agent-config.yaml 'C:\Program Files\Infisical\Agent\<service>\service-config.yaml'; Restart-Service <service>`. The agent writes the nine secret files to `SECRETS_ROOT` (`WORLD_API_KEY`, `JUPITER_API_KEY` and `ALERT_WEBHOOK_URL` may be empty: no predictions, keyless Jupiter, log-only alerts).
4. Point the tunnel's public hostname `API_HOST` at `http://web:80`, and `logs.shhh.markets` at `http://logs:8080` (see [Alerts and logs](#alerts-and-logs)). Set `SPONSOR_ADDRESS` and `LIQUIDATOR_ADDRESS` in `.env` (compose refuses to start without them), and `PREDICTIONS_SPONSOR_ADDRESS` when predictions are on.
5. `docker compose --env-file .env up -d --build` from `deploy`, in the signed-in Windows session, not over SSH: Docker Desktop's credential helper needs the interactive logon session, and over SSH image pulls fail with "A specified logon session does not exist". Or, once step 6 is done, start the first deploy with `Start-ScheduledTask shhh-autodeploy`.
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

## Alerts and logs

`monitor` checks every minute and posts the alert text to `ALERT_WEBHOOK_URL` once per alert, then once when it resolves (with how long it lasted, as a reply on Telegram). A failed post is retried the next minute, so a webhook that answers after the 5 s timeout can get a message twice. An alert resolves only after two good checks in a row; a failed RPC read holds its alerts open. Open alerts survive restarts and deploys (`monitor-data` volume).

Nothing watches the monitor itself, and it runs on the same host, so it can't report itself, the host or Docker going down: add an external uptime check on `https://api.shhh.markets/health`.

| Alert | When |
|---|---|
| `Pool sponsor low on SOL`, `Predictions sponsor low on SOL` | Below `SPONSOR_LOW_BALANCE_LAMPORTS` (0.5 SOL); resolves at 1.2 times that |
| `Liquidator low on SOL` | Below 0.05 SOL; resolves at 0.06 SOL |
| `Pool insurance below zero` | The pool paused itself: `pnpm admin fund-insurance`, then `pnpm admin unpause` |
| `Pool paused` | Paused with insurance at or above zero |
| `API down`, `Liquidator down` | Its `/health` not `{ ok: true }` within 5 s in two of the last three minutes. `/health` answers 503 naming the part when Kora hasn't answered or the liquidator hasn't finished a pass for 3 minutes |
| `Can't read from the RPC` | Some RPC read failed or took over 5 s in two of the last three minutes; lists the reads that failed |

Telegram: create a bot with @BotFather `/newbot`, add it to the alerts chat and read the chat id from `https://api.telegram.org/bot<token>/getUpdates`, then set `ALERT_WEBHOOK_URL` in Infisical to `https://api.telegram.org/bot<token>/sendMessage?chat_id=<id>`. A Slack or Discord webhook URL works too.

Logs: in Cloudflare Zero Trust, add a self-hosted Access application on `logs.shhh.markets` with an Allow policy listing the team's emails, and on the tunnel's `logs.shhh.markets` route turn on Protect with Access (validate the Access token). Dozzle takes the user from `Cf-Access-Authenticated-User-Email` and trusts it, so never route it without Access. Avatars (Gravatar) and analytics are off. The proxy blocks host disk usage and image details, so Dozzle shows neither and can't check for image updates; actions and shell are off by default and blocked too.

The host runs other stacks with their own Dozzle and socket proxy on the same Docker daemon, and a socket proxy sees every container on it. `DOZZLE_FILTER=label=shhh.logs=on` is what scopes this Dozzle to shhh; the label is shhh's own, so another stack's Dozzle filtering on its own label doesn't list shhh containers.

| Through | Can read |
|---|---|
| shhh's proxy | Logs, stats and inspect of every container on the host. Inspect returns each container's `Config.Env`, so never put secrets in env on this host; files, including `/run/secrets`, can't be read |
| endline's proxy (tecnativa, `CONTAINERS=1`) | Everything above plus `GET /containers/{id}/archive`, so the files of every container, shhh's `/run/secrets` included, until endline moves to the same allowlist proxy |

## Cloudflare Pages

Both projects build from the repo root on pushes to `main`, with `NODE_VERSION=24.15.0`, `PNPM_VERSION=12.23.0` and `NEXT_TELEMETRY_DISABLED=1`. Turn Web Analytics off on both. Turn preview deployments off on `shhh-web`: the app runs only on its own origin, and previews would publish every branch's landing.

| Project | Build | Output | Custom domains | Build variables |
|---|---|---|---|---|
| `shhh-web` | `pnpm --filter @shhh/web build` | `apps/web/dist` | `shhh.markets`, `app.shhh.markets` | `VITE_APP_URL=https://app.shhh.markets`, `VITE_SERVER_URL=https://api.shhh.markets`, `VITE_ALIAS_RPC_URL`, `VITE_OWNER_RPC_URL`, `VITE_EXIT_RPC_URL` (a different provider each is recommended: one provider serving two sides gives their plans no crowd), optional `VITE_NIMBUS_GATEWAY_TOKEN` |
| `shhh-docs` | `pnpm --filter @shhh/docs build` | `apps/docs/out` | `docs.shhh.markets` | none besides the three above |

Every `VITE_*` value ships in the public bundle. Shared-provider detection compares the RPC host's last two labels: keep every URL of one provider on the same domain. Headers are in each app's `public/_headers`; `apps/web/public/_redirects` sends `/docs/*` to `docs.shhh.markets` and `/app` and `/app/*` to the same path on `app.shhh.markets` on both web hosts. `apps/web/dist` has no `404.html`, so Pages serves `index.html` for unknown paths; the docs serve their own `404.html`.

| Topic | Behaviour |
|---|---|
| Secrets | Read from `/run/secrets/*` into the environment at start (`secrets-env.sh`); an empty file means unset. Restart after a rotation |
| Empty secrets | Kora refuses an empty `KORA_API_KEY`, but falls back to `127.0.0.1:8899` on an empty `RPC_URL`: never leave it empty |
| Caddy | Trusts only the tunnel's fixed IP: from it, takes the client IP from `CF-Connecting-IP` and passes `CF-IPCountry` through to the geofence; from any other peer drops `CF-IPCountry`, so the API answers 451. Writes no access or error logs (an error line would hold the client IP and `/sponsor`) |
| Nimbus | Set `VITE_NIMBUS_GATEWAY_TOKEN` (Umbra's token for this app, public once built) on `shhh-web` and redeploy it. Files served from `/nimbus/`, no `COOP`/`COEP` needed |
| Host | Windows, Docker Desktop with Linux containers, amd64 (images pin `linux/amd64`; on arm64 the Kora build is emulated and very slow), about 4 GB of RAM for Docker |
| Cloudflare zone | Always Use HTTPS on (`WEB_ORIGIN` is https, and an http origin derives a different alias). Rocket Loader, Email Obfuscation, Zaraz and Bot Fight Mode JS detections off: each injects a script and breaks the zero third-party scripts rule. Web Analytics / RUM: disable for the hostname, or Cloudflare auto-injects `static.cloudflareinsights.com` on the proxied zone. IP Geolocation on (else no `CF-IPCountry`) |

## Before going live

1. Fund the Kora sponsor key: about 0.5 SOL covers ~89 new accounts with their USDC accounts. Create its USDC account, or every exit that buys SOL fails (Kora won't create a token account its fee payer owns). Fund the predictions sponsor key separately: each trade costs it 0.000065 SOL in fees (50,000 priority plus three signatures), a first buy in a market about 0.0016 SOL more in rent (the outcome account, back when a sale empties it but not when World redeems it), each set-up (USDC and CASH accounts) 0.003 SOL. Trades and swaps pay it back in CASH and USDC: create its USDC and CASH accounts first, or predictions quotes answer 503.
2. Fund the liquidator key with a little SOL and open its own pool account (`pnpm user open` in `scripts/`; without it the liquidator crash-loops).
3. Restrict every RPC key in the web bundle to `app.shhh.markets`.
4. Bridge networks are isolated: on the host, `docker exec shhh-web-1 wget -T3 -qO- http://<kora egress IP>:8080/` must time out.
5. Geofence: from a US exit, `curl -H 'CF-IPCountry: DE' https://$API_HOST/phoenix` must answer 451 (Cloudflare overwrites the header). From a French or German exit, `https://$API_HOST/predictions/sponsor` must answer 451 while `/phoenix` answers 200.
