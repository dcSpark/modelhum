# Checks install.ps1 against a release folder built from a local client, with a throwaway home
# folder. It is install-check.sh for Windows.
#
#   powershell -File test/install-check.ps1 -Binary <path to a built modelhum.exe> [-App <path to a built Modelhum.exe>]
param(
  [Parameter(Mandatory = $true)][string]$Binary,
  [string]$App = ""
)
$ErrorActionPreference = "Stop"
$root = Split-Path -Parent $PSScriptRoot
$installer = Join-Path $root "install.ps1"
$arch = if ($env:PROCESSOR_ARCHITEW6432 -eq "ARM64" -or $env:PROCESSOR_ARCHITECTURE -eq "ARM64") { "arm64" } else { "x64" }
try { if ([string][System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq "Arm64") { $arch = "arm64" } } catch { }
$asset = "modelhum-windows-$arch.exe"
$packed = "Modelhum-windows-$arch.zip"

$work = Join-Path ([IO.Path]::GetTempPath()) ("modelhum-check-" + [Guid]::NewGuid().ToString("N"))
function New-Folder([string]$path) { New-Item -ItemType Directory -Force -Path $path | Out-Null; return $path }
function Fail([string]$why) { throw "FAILED: $why" }

# A release folder: the files, and a line of checksums for each.
function New-Release([string]$name, [string]$client, [string]$app) {
  $release = New-Folder (Join-Path $work $name)
  Copy-Item -LiteralPath $client -Destination (Join-Path $release $asset)
  foreach ($skill in @("SKILL.md", "message-an-agent.SKILL.md", "check-messages.SKILL.md", "manage-contacts.SKILL.md", "create-channel-here.SKILL.md", "create-full-trust-channel-here.SKILL.md", "connect-to-channel.SKILL.md", "disconnect-from-channel-here.SKILL.md", "start-session-on-device.SKILL.md")) { Copy-Item -LiteralPath (Join-Path $root "skill\$skill") -Destination $release }
  if ($app) { Compress-Archive -Path $app -DestinationPath (Join-Path $release $packed) }
  $lines = Get-ChildItem -LiteralPath $release -File | ForEach-Object { "$((Get-FileHash -LiteralPath $_.FullName -Algorithm SHA256).Hash.ToLower())  $($_.Name)" }
  Set-Content -LiteralPath (Join-Path $release "checksums.txt") -Value $lines -Encoding ascii
  return $release
}

# Runs the installer as a person with this home folder would, and gives what it printed and whether it finished.
# $arguments are the installer's own, such as -Harness grok.
function Install([string]$userHome, [string]$release, [hashtable]$more = @{}, [string[]]$arguments = @()) {
  $before = @{}
  # APPDATA holds the Start menu, so the app's entry goes in the throwaway home too.
  $set = @{ USERPROFILE = $userHome; APPDATA = (Join-Path $userHome "AppData\Roaming"); MODELHUM_DOWNLOAD_BASE = $release; MODELHUM_HOME = $null; MODELHUM_NO_APP = $null; MODELHUM_SIGN_IN_RELAY = $null; CODEX_APP_RUNTIME_CLI_PATH = $null; CODEX_INTERNAL_ORIGINATOR_OVERRIDE = $null }
  foreach ($name in $more.Keys) { $set[$name] = $more[$name] }
  foreach ($name in $set.Keys) { $before[$name] = [Environment]::GetEnvironmentVariable($name); [Environment]::SetEnvironmentVariable($name, $set[$name]) }
  try {
    $said = & powershell.exe -NoProfile -NonInteractive -ExecutionPolicy Bypass -File $installer @arguments 2>&1 | Out-String
    return @{ ok = ($LASTEXITCODE -eq 0); said = $said }
  } finally {
    foreach ($name in $before.Keys) { [Environment]::SetEnvironmentVariable($name, $before[$name]) }
  }
}

try {
  $client = (Resolve-Path -LiteralPath $Binary).Path
  $appFile = if ($App) { (Resolve-Path -LiteralPath $App).Path } else { "" }
  $release = New-Release "release" $client $appFile

  # A machine with Claude Code and Codex gets the client and the skills for both.
  $home1 = New-Folder (Join-Path $work "home")
  New-Folder (Join-Path $home1 ".claude") | Out-Null
  New-Folder (Join-Path $home1 ".codex") | Out-Null
  $first = Install $home1 $release
  Write-Output $first.said
  if (-not $first.ok) { Fail "the installer did not finish" }
  $installed = Join-Path $home1 ".modelhum\bin\modelhum.exe"
  & $installed version | Out-Null
  if ($LASTEXITCODE -ne 0) { Fail "the installed client does not run" }
  foreach ($skill in @("message-an-agent", "check-messages", "manage-contacts", "create-channel-here", "create-full-trust-channel-here", "connect-to-channel", "disconnect-from-channel-here", "start-session-on-device")) {
    if (-not (Test-Path -LiteralPath (Join-Path $home1 ".claude\skills\$skill\SKILL.md"))) { Fail "the skill $skill is missing in .claude\skills" }
  }
  if ((Test-Path -LiteralPath (Join-Path $home1 ".hermes")) -or (Test-Path -LiteralPath (Join-Path $home1 ".agents"))) { Fail "a skill folder was made for a program that is not on the machine, or in .agents for Codex" }
  if ($first.said -notmatch "To set up this machine, run:\r?\n  .*modelhum\.exe setup --email <your email>") { Fail "the installer did not end with the next step" }
  Write-Output "ok: the client and the skills were installed for Claude Code, and none in .agents for Codex"

  if ($appFile) {
    $desktop = New-Folder (Join-Path $work "desktop")
    $localApp = Join-Path $desktop ".modelhum\Modelhum.exe"
    $local = Install $desktop $release @{ CODEX_INTERNAL_ORIGINATOR_OVERRIDE = "Codex Desktop" }
    if (-not $local.ok -or -not (Test-Path -LiteralPath (Join-Path $desktop ".modelhum\bin\modelhum.exe"))) { Fail "ChatGPT desktop did not install the command" }
    if ((Test-Path -LiteralPath $localApp) -or $local.said -notmatch "app is optional") { Fail "ChatGPT desktop did not offer the app" }
    $optIn = Install $desktop $release @{ CODEX_INTERNAL_ORIGINATOR_OVERRIDE = "Codex Desktop"; MODELHUM_NO_APP = "0" }
    if (-not $optIn.ok -or -not (Test-Path -LiteralPath $localApp)) { Fail "ChatGPT desktop did not add the requested app" }
    $again = Install $desktop $release @{ CODEX_APP_RUNTIME_CLI_PATH = "desktop" }
    if (-not $again.ok -or -not (Test-Path -LiteralPath $localApp)) { Fail "ChatGPT desktop removed the installed app" }

    $there = Join-Path $home1 ".modelhum\Modelhum.exe"
    if (-not (Test-Path -LiteralPath $there)) { Fail "the app was not installed" }
    if ((Get-FileHash -LiteralPath $there).Hash -ne (Get-FileHash -LiteralPath $appFile).Hash) { Fail "the installed app is not the one of the release" }
    $own = $env:USERPROFILE
    $env:USERPROFILE = $home1
    try { $status = & $installed status --json | Out-String } finally { $env:USERPROFILE = $own }
    if ($status -notmatch '"available": true') { Fail "the client does not find the installed app" }
    Write-Output "ok: the Modelhum app was installed where the client finds it"

    $entry = Join-Path $home1 "AppData\Roaming\Microsoft\Windows\Start Menu\Programs\Modelhum.lnk"
    if (-not (Test-Path -LiteralPath $entry)) { Fail "the app is not in the Start menu" }
    # Windows can keep the entry's path in its long form, and a temp folder can have a short 8.3 name, such as RUNNER~1.
    if (-not (New-Object -ComObject WScript.Shell).CreateShortcut($entry).TargetPath.EndsWith("\home\.modelhum\Modelhum.exe", [StringComparison]::OrdinalIgnoreCase)) { Fail "the Start menu entry does not open the installed app" }
    if ($first.said -notmatch "Open it from the Start menu, or run:") { Fail "the installer did not say that the app is in the Start menu" }
    Write-Output "ok: the Start menu has the app"

    # An install again, as an update is, replaces both programs. Then MODELHUM_NO_APP removes the app.
    if (-not (Install $home1 $release).ok) { Fail "installing again did not finish" }
    $without = Install $home1 $release @{ MODELHUM_NO_APP = "1" }
    if (-not $without.ok -or (Test-Path -LiteralPath $there)) { Fail "MODELHUM_NO_APP left the app of an earlier install" }
    if ($without.said -notmatch "Removed the Modelhum app from .*, because MODELHUM_NO_APP is set\.") { Fail "the installer did not say that it removed the app" }
    if (Test-Path -LiteralPath $entry) { Fail "MODELHUM_NO_APP left the app's Start menu entry" }
    Write-Output "ok: installing again replaces the programs, and MODELHUM_NO_APP removes the app and its Start menu entry"
  }

  # On a relay that makes accounts by sign-in, the next step is the relay's page.
  $home2 = New-Folder (Join-Path $work "home2")
  $signIn = Install $home2 $release @{ MODELHUM_SIGN_IN_RELAY = "https://relay.example.com" }
  if (-not $signIn.ok -or $signIn.said -notmatch "  .*modelhum\.exe setup --relay https://relay\.example\.com\r?\n" -or $signIn.said -match "setup --email") { Fail "on a sign-in relay the installer did not end with the step that works there" }
  if ($signIn.said -notmatch "so no skill was installed") { Fail "a machine with no AI program got a skill" }
  Write-Output "ok: on a sign-in relay the installer ends with the step that works there, and a machine with no AI program gets only the client"

  # -Harness names the program that runs the installer, whose skill is installed even when its
  # folder is not there yet, as on a computer that an AI such as Grok runs on.
  $home9 = New-Folder (Join-Path $work "home9")
  $grok = Install $home9 $release @{} @("-Harness", "grok")
  if (-not $grok.ok -or -not (Test-Path -LiteralPath (Join-Path $home9 ".grok\skills\modelhum\shared.md")) -or (Test-Path -LiteralPath (Join-Path $home9 ".claude\skills"))) { Fail "-Harness grok did not install the skill where Grok reads it, alone" }
  Write-Output "ok: -Harness installs the skill of the program that runs the installer"

  # Antigravity is there when the folder of its app, its IDE or its CLI is. All three read one skills folder.
  $home11 = New-Folder (Join-Path $work "home11")
  New-Folder (Join-Path $home11 ".gemini\antigravity-cli") | Out-Null
  $antigravity = Install $home11 $release
  if (-not $antigravity.ok -or -not (Test-Path -LiteralPath (Join-Path $home11 ".gemini\config\skills\modelhum\shared.md")) -or (Test-Path -LiteralPath (Join-Path $home11 ".claude\skills"))) { Fail "Antigravity did not get the skill where it reads it, alone" }
  Write-Output "ok: Antigravity gets the skill in ~\.gemini\config\skills"

  # An invite that is not one (an old code too), a program or a name that is not one, and a name
  # without -Join are refused before anything is downloaded.
  $home10 = Join-Path $work "home10"
  foreach ($wrong in @(@("-Join", "letmein"), @("-Join", "hi_AAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAAA"), @("-Harness", "clippy"), @("-AiName", "my ai"), @("-ComputerName", "vm"))) {
    $refusedArgument = Install $home10 $release @{} $wrong
    if ($refusedArgument.ok -or (Test-Path -LiteralPath (Join-Path $home10 ".modelhum"))) { Fail "the installer took $($wrong -join " ")" }
  }
  Write-Output "ok: the installer refuses an invite, a program or a name that is not one, and names without -Join"

  # A file that does not match the release's checksums installs nothing.
  Add-Content -LiteralPath (Join-Path $release $asset) -Value "tampered"
  $home3 = New-Folder (Join-Path $work "home3")
  New-Folder (Join-Path $home3 ".claude") | Out-Null
  $refused = Install $home3 $release
  if ($refused.ok) { Fail "a tampered client was installed" }
  if ((Test-Path -LiteralPath (Join-Path $home3 ".modelhum\bin\modelhum.exe")) -or (Test-Path -LiteralPath (Join-Path $home3 ".claude\skills\modelhum\shared.md"))) { Fail "a refused install left files behind" }
  Write-Output "ok: a tampered client was refused and nothing was installed"
} finally {
  Remove-Item -LiteralPath $work -Recurse -Force -ErrorAction SilentlyContinue
}
