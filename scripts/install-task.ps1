param(
  [string]$TaskName = "Hever panel",
  [string]$ReviewerTaskName = "Hever reviewer",
  [switch]$PanelOnly,
  [switch]$Remove,
  [switch]$DryRun
)
$ErrorActionPreference = "Stop"

$root = (Resolve-Path (Join-Path $PSScriptRoot "..")).Path
$server = Join-Path $root "server\server.mjs"
$tick = Join-Path $root "reviewer\tick.mjs"
$data = if ($env:HEVER_DATA) { $env:HEVER_DATA } else { Join-Path $HOME ".hever" }
$reviewerConfig = Join-Path $data "reviewer.config.json"
$panelConfig = Join-Path $data "config.json"
$routeConfig = Join-Path $data "route.config.json"

if ($DryRun) { "Dry run: nothing is written and no task is registered." }

function Test-Ok {
  param([string]$Exe, [string[]]$Arguments)
  $old = $ErrorActionPreference
  $ErrorActionPreference = "Continue"
  try { & $Exe @Arguments *> $null; return ($LASTEXITCODE -eq 0) } catch { return $false } finally { $ErrorActionPreference = $old }
}

function New-Config {
  param([string]$Example, [string]$Path)
  if (Test-Path $Path) { "  kept     $Path (already there, not changed)"; return }
  if ($DryRun) { "  would create  $Path"; return }
  $text = (Get-Content -Raw (Join-Path $root $Example)).Replace("/path/to/hever", $root.Replace("\", "/"))
  [System.IO.File]::WriteAllText($Path, $text)
  "  created  $Path"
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
  "Settings files:"
  if (-not $DryRun) { New-Item -ItemType Directory -Force -Path $data | Out-Null }
  New-Config "reviewer\reviewer.config.example.json" $reviewerConfig
  New-Config "core\route.config.example.json" $routeConfig
  New-Config "config.example.json" $panelConfig
  if ($env:HEVER_DATA -and -not $DryRun) { [Environment]::SetEnvironmentVariable("HEVER_DATA", $data, "User") }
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
  "Next:"
  "  1. Open $reviewerConfig and set `"repos`" and `"trustedAuthors`"."
  "  2. See what it would review:  node `"$tick`" --config `"$reviewerConfig`" --plan"
  "  3. Open http://127.0.0.1:47800"
  "Nothing is posted to GitHub until you turn posting on. The guide is docs/setup.md."
}
"If a task shows nothing and the panel never starts, your Windows may not support conhost --headless. Then edit the task to run node directly."
