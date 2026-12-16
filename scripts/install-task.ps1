param(
  [string]$TaskName = "Pitwall panel",
  [string]$ReviewerTaskName = "Pitwall reviewer",
  [switch]$PanelOnly,
  [switch]$Remove,
  [switch]$DryRun
)
$ErrorActionPreference = "Stop"

$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$server = Join-Path $root "server\server.mjs"
$tick = Join-Path $root "reviewer\tick.mjs"
$brain = Join-Path $root "reviewer\brain.mjs"
$data = Join-Path $HOME ".claude\control-panel"
$reviewerConfig = Join-Path $data "reviewer.config.json"
$panelConfig = Join-Path $data "config.json"
$routeConfig = Join-Path $root "core\route.config.json"

if ($DryRun) { "Dry run: nothing is written and no task is registered." }

function Test-Ok {
  param([string]$Exe, [string[]]$Arguments)
  $old = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { & $Exe @Arguments *> $null; return ($LASTEXITCODE -eq 0) } catch { return $false } finally { $ErrorActionPreference = $old }
}

function Write-Json {
  param([string]$Path, $Value)
  $json = $Value | ConvertTo-Json -Depth 20
  if ($DryRun) { "would create: $Path"; return }
  [System.IO.File]::WriteAllText($Path, $json + "`n")
}

if ($Remove) {
  foreach ($name in @($TaskName, $ReviewerTaskName)) {
    if ($DryRun) { "would remove the task '$name'" }
    else { Unregister-ScheduledTask -TaskName $name -Confirm:$false -ErrorAction SilentlyContinue }
  }
  "Removed the tasks '$TaskName' and '$ReviewerTaskName'. Your data in $data stays."
  return
}

""
"Checking tools:"
$missing = $false
$aiFound = $false
$nodeCmd = Get-Command node -ErrorAction SilentlyContinue
if (-not $nodeCmd) { "  missing  node: install Node.js 20.11 or newer"; $missing = $true }
else {
  $node = $nodeCmd.Source
  $version = (& $node -p "process.versions.node").Trim()
  $parts = $version.Split(".")
  if ([int]$parts[0] -gt 20 -or ([int]$parts[0] -eq 20 -and [int]$parts[1] -ge 11)) { "  ok       node v$version ($node)" }
  else { "  too old  node v${version}: install Node.js 20.11 or newer"; $missing = $true }
}
if (Get-Command git -ErrorAction SilentlyContinue) { "  ok       git" } else { "  missing  git: install git"; $missing = $true }
if (Get-Command gh -ErrorAction SilentlyContinue) {
  if (Test-Ok "gh" @("auth", "status")) { "  ok       gh, signed in" } else { "  sign in  gh found but not signed in: run  gh auth login" }
} else { "  missing  gh: install the GitHub CLI from https://cli.github.com"; $missing = $true }
if (Get-Command claude -ErrorAction SilentlyContinue) {
  $aiFound = $true
  if (Test-Ok "claude" @("auth", "status")) { "  ok       claude, signed in" } else { "  sign in  claude found but not signed in: run  claude  and type /login" }
} else { "  absent   claude (optional): Claude Code, sign in with  claude  then /login" }
if (Get-Command codex -ErrorAction SilentlyContinue) {
  $aiFound = $true
  if (Test-Ok "codex" @("login", "status")) { "  ok       codex, signed in" } else { "  sign in  codex found but not signed in: run  codex login" }
} else { "  absent   codex (optional): sign in with  codex login" }
if (Get-Command agy -ErrorAction SilentlyContinue) { $aiFound = $true; "  found    agy (sign-in not checked): if needed run  agy login" }
else { "  absent   agy (optional): Antigravity, sign in with  agy login" }
if (Get-Command opencode -ErrorAction SilentlyContinue) { $aiFound = $true; "  found    opencode (sign-in not checked): if needed run  opencode auth login" }
else { "  absent   opencode (optional): for NVIDIA models, sign in with  opencode auth login" }
if (-not $aiFound) { "  warning  no AI CLI was found. Reviews cannot run until you install and sign in to one of claude, codex, agy or opencode." }
if ($missing) { ""; Write-Error "Install the missing tools above, then run this script again." }

if (-not $PanelOnly) {
  ""
  "Config files:"
  if (Test-Path $data) { "  kept     $data (already there, not changed)" }
  elseif ($DryRun) { "would create: $data" }
  else { New-Item -ItemType Directory -Force -Path $data | Out-Null; "  created  $data" }

  if (Test-Path $reviewerConfig) { "  kept     $reviewerConfig (already there, not changed)" }
  else {
    $example = Get-Content -Raw (Join-Path $root "reviewer\reviewer.config.example.json") | ConvertFrom-Json
    $example.dataDir = "~/.claude/control-panel/reviewer"
    Write-Json $reviewerConfig $example
    if (-not $DryRun) { "  created  $reviewerConfig" }
  }

  if (Test-Path $routeConfig) { "  kept     $routeConfig (already there, not changed)" }
  elseif ($DryRun) { "would create: $routeConfig" }
  else { Copy-Item (Join-Path $root "core\route.config.example.json") $routeConfig; "  created  $routeConfig" }

  if (Test-Path $panelConfig) {
    "  kept     $panelConfig (already there, not changed)"
    $brainLine = ""
    try { $brainLine = ((Get-Content -Raw $panelConfig | ConvertFrom-Json).brain -join " ").Replace("\", "/") } catch { $brainLine = "" }
    if ($brainLine -notmatch "reviewer/brain\.mjs|brains/both\.mjs") {
      "  note     $panelConfig does not point at the reviewer brain. To show the reviewer, set brain to:"
      "           node, $brain, --config, $reviewerConfig"
    }
  } else {
    $panel = [ordered]@{
      brain = @($node, $brain, "--config", $reviewerConfig)
      port = 47800
      ui = [ordered]@{ title = "Hever"; links = [ordered]@{ pr = "https://github.com/{repo}/pull/{n}"; issue = "https://github.com/{repo}/issues/{n}" } }
    }
    Write-Json $panelConfig $panel
    if (-not $DryRun) { "  created  $panelConfig" }
  }
}

function Register-Keeper {
  param([string]$Name, [string]$Arguments)
  $action = New-ScheduledTaskAction -Execute "conhost.exe" -Argument "--headless `"$node`" $Arguments"
  $triggers = @((New-ScheduledTaskTrigger -AtLogOn -User $env:USERNAME), (New-ScheduledTaskTrigger -Once -At (Get-Date) -RepetitionInterval (New-TimeSpan -Minutes 5) -RepetitionDuration ([TimeSpan]::MaxValue)))
  $settings = New-ScheduledTaskSettingsSet -AllowStartIfOnBatteries -DontStopIfGoingOnBatteries -ExecutionTimeLimit ([TimeSpan]::Zero) -MultipleInstances IgnoreNew
  if ($DryRun) { "would register the task '$Name': conhost.exe --headless `"$node`" $Arguments, at logon and every 5 minutes"; return }
  Register-ScheduledTask -TaskName $Name -Action $action -Trigger $triggers -Settings $settings -Force | Out-Null
  "  task     '$Name' runs $node $Arguments at logon and every 5 minutes"
}

""
"Tasks:"
Register-Keeper $TaskName "`"$server`""
if (-not $PanelOnly) {
  Register-Keeper $ReviewerTaskName "`"$tick`" --config `"$reviewerConfig`""
  ""
  "What you still need to do:"
  "  1. Edit ${reviewerConfig}: set repos, trustedAuthors and checkouts (a throwaway clone for each repo). Keep `"post`": false until you like the reviews."
  "  2. Edit $routeConfig if you use Codex, Antigravity or NVIDIA models: set each provider's command and models. The Codex command in the example is a placeholder."
  "  3. Sign in to gh and to each AI CLI you want to use (see the checks above)."
  "  4. Try  node `"$tick`" --config `"$reviewerConfig`" --plan  to see what it would review."
  "  5. Open http://127.0.0.1:47800"
  "The full guide is docs/setup.md."
}
"If a task shows nothing and the panel never starts, your Windows may not support conhost --headless. Then edit the task to run node directly."
