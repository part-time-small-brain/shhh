$env:GIT_SSH_COMMAND = "ssh -o BatchMode=yes"
$env:GIT_TERMINAL_PROMPT = "0"
$Repo = Split-Path -Parent $PSScriptRoot
$Log = Join-Path (Split-Path -Parent $Repo) 'shhh-deploy.log'
# job ids in .github/workflows/ci.yml
$CiJobs = 'typescript', 'rust'
Set-Location $Repo

function Log($m) {
  $last = Get-Content $Log -Tail 1 -ErrorAction SilentlyContinue
  if ($last -and $last.EndsWith(" $m")) { return }
  "$(Get-Date -Format s) $m" | Add-Content $Log
}

function Run {
  $exe, $rest = $args
  $out = & $exe $rest 2>&1
  if ($LASTEXITCODE -ne 0) { throw "$args failed: $($out | Select-Object -Last 3)" }
  $out | Where-Object { $_ -isnot [System.Management.Automation.ErrorRecord] }
}

try {
  Run git fetch --quiet origin main | Out-Null
  $remote = Run git rev-parse origin/main
  $deployed = git rev-parse -q --verify deployed
  if ($deployed -ne $remote) {
    $runs = ((Run gh api "repos/part-time-small-brain/shhh/commits/$remote/check-runs?app_id=15368&per_page=100") -join "`n" | ConvertFrom-Json).check_runs
    if ($runs | Where-Object { $_.status -eq 'completed' -and $_.conclusion -notin 'success', 'neutral', 'skipped' }) { Log "held ${remote}: CI failed"; exit 1 }
    if (($runs | Where-Object { $_.status -ne 'completed' }) -or ($CiJobs | Where-Object { $_ -notin $runs.name })) { Log "waiting for CI on $remote"; exit 0 }
    $changed = if ($deployed) { Run git diff --name-only --no-renames $deployed $remote } else { @() }
    Run git reset --hard --quiet $remote | Out-Null
    $server = -not $deployed -or ($changed | Where-Object { $_ -notmatch '^(apps/web/|apps/docs/)|\.md$' })
    if ($server) {
      Push-Location deploy
      Run docker compose --env-file .env build | Out-Null
      Run docker compose --env-file .env up -d --remove-orphans | Out-Null
      Pop-Location
      Log "deployed $remote"
    } else {
      Log "skipped ${remote}: web, docs or markdown only"
    }
    Run git tag -f deployed $remote | Out-Null
  }
} catch {
  Log "FAILED: $_"
  exit 1
}
