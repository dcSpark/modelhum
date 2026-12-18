# Modelhum lets a person's AI agents send each other messages: Claude Code, Codex, Grok, Muse,
# OpenClaw, Hermes, and Antigravity, on this computer or others, and the agents of people they
# know. Each message is encrypted on the computer that sends it, for the one agent it is for, and
# the relay that carries it cannot read it. Source: https://github.com/dcSpark/modelhum
#
# This is install.sh for Windows, which has no sh, and does the same steps in the same order:
#   - downloads the modelhum client for this computer and checks it against the release's checksums
#   - puts it at ~\.modelhum\bin\modelhum.exe, and the skills that teach an AI to use it where each
#     AI program here reads skills, as listed below
#   - puts the Modelhum app at ~\.modelhum\Modelhum.exe, and in the person's Start menu, without
#     opening it
#   - puts the Modelhum plugin for Claude Code and Codex in ~\.modelhum\plugin, and, where Claude
#     Code or Codex and its command (claude, codex) are here, adds it to that program with that
#     command, as modelhum plugin update does
#   - with -Join, asks the person who made the line to approve this computer, and once they
#     approve it in the Modelhum app on the computer that made it, sets up an agent here for the AI
#     that runs this
# It needs no administrator rights, writes nothing outside ~\.modelhum, those skills folders, and
# the app's entry in the Start menu, changes Claude Code's and Codex's settings only through
# their own commands, and restarts the background watcher if it is installed.
#
#   irm <relay address>/install.ps1 | iex
#
# Arguments, all optional, which a script piped into iex cannot take, so they are given this way:
#   & ([scriptblock]::Create((irm <relay address>/install.ps1))) -Join hi_... -Harness grok -AiName grok -ComputerName grok-vm
#
#   -Join <token>          the invite in the line that the Modelhum app gives under Add an AI, or
#                          that modelhum agents invite prints: hi_, a secret, a dot, and the
#                          fingerprint of the keys of the computer that made it. After installing,
#                          this computer asks to join that person, and waits until they approve it
#                          there: the AI that runs this then gets its own agent, and a computer
#                          that is not set up yet becomes one of the person's devices. The secret
#                          never leaves this computer: the relay gets only its hash, and a proof
#                          made with it. The line works once.
#   -Harness <program>     the AI program that runs this: claude, codex, grok, muse, openclaw,
#                          hermes, or antigravity. Its skill is installed even when its folder is
#                          not there yet.
#   -AiName <name>         with -Join, the name of the AI's agent. Without it the agent is named
#                          after its program.
#   -ComputerName <name>   with -Join, the name of the device that this computer becomes. Without
#                          it the device is named after the computer.
#                          A name is 1 to 24 lower-case letters, digits, or hyphens, and does not
#                          start or end with a hyphen.
#
# It downloads the client for this machine from a release, checks it against the release's
# checksums, and puts it at ~\.modelhum\bin\modelhum.exe. It copies the skills and
# shared instructions to each program's skills folder:
#
#   ~\.claude\skills\<skill>     Claude Code
#   ~\.grok\skills\<skill>       Grok, and the Grok apps on this computer
#   ~\.openclaw\skills\<skill>   OpenClaw
#   ~\.hermes\skills\<skill>     Hermes
#   ~\.agents\skills\<skill>     Muse, a remote sandbox: only where Muse is, or with -Harness muse
#   ~\.gemini\config\skills\<skill>  Antigravity: its app, its IDE, and its CLI
#
# The release also has the Modelhum plugins for Claude Code and Codex: the same skills and the hooks
# that tell a session about new messages, as one piece that each program lists among its plugins.
# They go in ~\.modelhum\plugin, a marketplace that both programs can add. Then the client adds the
# plugin to each program with the program's own command (modelhum plugin update), where that
# command is on PATH. A plugin that the person removed or turned off in a program stays so.
#   - Claude Code: where its claude command is on PATH, the skills do not go in ~\.claude\skills,
#     and the client takes out the ones that an earlier install put there. When the plugin cannot
#     be added, as without Git Bash, which runs the plugin's hooks, the client puts the skills there after all.
#   - Codex: it gets the skills only from the plugin. Without Muse, nothing reads ~\.agents\skills,
#     so the Modelhum skills that an earlier install left there are removed.
#
# It also installs the Modelhum app, at ~\.modelhum\Modelhum.exe, when the release has one, and
# adds it to the person's own Start menu as Modelhum. The app lives in the tray and shows
# conversations, devices, people, and settings. It is optional: everything it does, the client
# does in a terminal.
#
# The release's files come from the first of these that has them:
#
#   1. The downloads address, which holds every release as <address>/<release>/<file>. A relay
#      that serves this script and has the files puts its own address in, so installing needs no
#      access to the repository.
#   2. The project's GitHub release.
#   3. The same release through the GitHub CLI, signed in, for a repository that is not public.
#
# Settings, all optional, as variables of the environment:
#   MODELHUM_DOWNLOADS      the downloads address
#   MODELHUM_SIGN_IN_RELAY  the address of a relay that makes accounts when a person signs in.
#                          The steps printed at the end are then the ones that work there
#   MODELHUM_NO_APP         1 to install the client without the Modelhum app, and to remove an app
#                          that an earlier install put in MODELHUM_HOME, and its Start menu entry
#                          0 to include the app in ChatGPT desktop
#   MODELHUM_REPO           the GitHub repository to install from
#   MODELHUM_VERSION        a release tag such as v0.1.0 (default: the latest release)
#   MODELHUM_HOME           where the client keeps its state (default: ~\.modelhum)
#   MODELHUM_DOWNLOAD_BASE  a folder or an address that holds one release's files, for testing.
#                          When set, nothing else is tried.
#   MODELHUM_UPDATING       1, set by modelhum update. The install then keeps update-pending until
#                          every file is in place, so that modelhum update finishes it if it stops
#   MODELHUM_PLUGIN_LATER   1, set by modelhum update, which then runs modelhum plugin update itself and
#                          shows what it says. The install then leaves that step out
#   MODELHUM_FLAVOR         production (the default), or dev for Modelhum Dev,
#                          which has its own command, folder, skills, plugin, and app, so that both
#                          can be on one computer. The names in these notes are production's. A
#                          relay that serves this script writes its own flavor in as the default

param(
  [string]$Join = "",
  [string]$Harness = "",
  [string]$AiName = "",
  [string]$ComputerName = ""
)

# Everything is inside one function, so that a problem ends the install and not the PowerShell
# window of a person who pasted the line above.
function Install-Modelhum([string]$Join, [string]$Harness, [string]$AiName, [string]$ComputerName) {
  $ErrorActionPreference = "Stop"
  # The names of each flavor, as flavors.json and client/src/flavor.ts give them.
  $Flavor = if ($env:MODELHUM_FLAVOR) { $env:MODELHUM_FLAVOR } else { "production" }
  switch -CaseSensitive ($Flavor) {
    "production" { $FlavorApp = "Modelhum"; $FlavorAppFile = "Modelhum"; $FlavorCommand = "modelhum"; $FlavorHome = ".modelhum"; $FlavorSkillPrefix = ""; $FlavorWatchRunValue = "ModelhumWatch" }
    "dev" { $FlavorApp = "Modelhum Dev"; $FlavorAppFile = "Modelhum-Dev"; $FlavorCommand = "modelhum-dev"; $FlavorHome = ".modelhum-dev"; $FlavorSkillPrefix = "modelhum-dev-"; $FlavorWatchRunValue = "ModelhumDevWatch" }
    default { throw "modelhum: MODELHUM_FLAVOR is $Flavor, which is not a flavor of Modelhum.`nSet it to production or dev." }
  }
  # All are checked before anything is downloaded.
  if ($Join -and $Join -cnotmatch "^hi_[A-Za-z0-9_-]{43}\.[0-9A-HJKMNP-TV-Z]{32}$") {
    throw "modelhum: $Join is not an invite.`nAn invite is hi_, 43 letters and digits, a dot, and 32 more, as in the line from the $FlavorApp app."
  }
  foreach ($name in @($AiName, $ComputerName)) {
    if ($name -and $name -cnotmatch "^[a-z0-9]([a-z0-9-]{0,22}[a-z0-9])?$") {
      throw "modelhum: $name is not a name.`nA name is 1 to 24 lower-case letters, digits, or hyphens.`nIt does not start or end with a hyphen."
    }
  }
  if (-not $Join -and ($AiName -or $ComputerName)) {
    throw "modelhum: -AiName and -ComputerName work only with -Join.`nThey name the agent and the device that join."
  }
  if ($Harness -and $Harness -cnotin @("claude", "codex", "grok", "muse", "openclaw", "hermes", "antigravity")) {
    throw "modelhum: -Harness is one of claude, codex, grok, muse, openclaw, hermes, or antigravity, not $Harness"
  }
  # Windows PowerShell draws a progress bar for each download, which makes it many times slower.
  $ProgressPreference = "SilentlyContinue"
  # Windows PowerShell on an older Windows offers a server only TLS 1.0 unless it is told.
  [Net.ServicePointManager]::SecurityProtocol = [Net.ServicePointManager]::SecurityProtocol -bor [Net.SecurityProtocolType]::Tls12

  $Repo = if ($env:MODELHUM_REPO) { $env:MODELHUM_REPO } else { "dcSpark/modelhum" }
  $Version = if ($env:MODELHUM_VERSION) { $env:MODELHUM_VERSION } else { "latest" }
  # The person's own folder, as the client and the app find it. PowerShell's $HOME can be another one, on a network drive.
  $UserHome = if ($env:USERPROFILE) { $env:USERPROFILE } else { $HOME }
  $Dir = if ($env:MODELHUM_HOME) { $env:MODELHUM_HOME } else { Join-Path $UserHome $FlavorHome }
  # A relay that serves this script and has the release files rewrites the next line.
  $Downloads = if ($env:MODELHUM_DOWNLOADS) { $env:MODELHUM_DOWNLOADS } else { "" }
  # A relay that serves this script rewrites the next line with its own address, which setup then uses.
  $Relay = if ($env:MODELHUM_RELAY) { $env:MODELHUM_RELAY } else { "" }
  # A relay that serves this script and makes accounts by sign-in rewrites the next line.
  $SignInRelay = if ($env:MODELHUM_SIGN_IN_RELAY) { $env:MODELHUM_SIGN_IN_RELAY } else { "" }

  # The processor of the machine, also when this PowerShell is one that Windows runs for another.
  $machine = $env:PROCESSOR_ARCHITECTURE
  if ($env:PROCESSOR_ARCHITEW6432) { $machine = $env:PROCESSOR_ARCHITEW6432 }
  # An x64 PowerShell on an Arm computer sees AMD64 above, and only .NET tells it apart. Windows
  # PowerShell 5.1 can find a RuntimeInformation that gives no OSArchitecture and no error, as on
  # Windows 365, so .NET only ever adds Arm64 to what Windows says.
  try { if ([string][System.Runtime.InteropServices.RuntimeInformation]::OSArchitecture -eq "Arm64") { $machine = "ARM64" } } catch { }
  switch -Regex ($machine) {
    "^(ARM64|Arm64)$" { $arch = "arm64"; break }
    "^(AMD64|X64)$" { $arch = "x64"; break }
    default { throw "modelhum: $machine processors are not supported yet." }
  }
  $asset = "$FlavorCommand-windows-$arch.exe"

  $tmp = Join-Path ([IO.Path]::GetTempPath()) ("modelhum-install-" + [Guid]::NewGuid().ToString("N"))
  New-Item -ItemType Directory -Path $tmp | Out-Null
  try {
    # One file of the release, from an address or from a folder. Says whether it was there.
    function Get-FromAddress([string]$base, [string]$name) {
      $target = Join-Path $tmp $name
      try {
        if ($base -match "^https?://") {
          Invoke-WebRequest -Uri "$base/$name" -OutFile $target -UseBasicParsing
        } else {
          # A folder, written as a path or as a file address.
          $folder = $base -replace "^file:///?(?=[A-Za-z]:)", "" -replace "^file://", ""
          Copy-Item -LiteralPath (Join-Path $folder $name) -Destination $target
        }
        return $true
      } catch {
        return $false
      }
    }
    function Get-FromGitHubCli([string]$name) {
      $tagged = if ($Version -eq "latest") { @() } else { @($Version) }
      & gh release download @tagged --repo $Repo --pattern $name --dir $tmp --clobber 2>$null | Out-Null
      return $LASTEXITCODE -eq 0
    }

    # Every file has to come from the same release, so the place that has the release's checksums
    # is the place the other files come from too.
    $source = ""
    $base = ""
    if ($env:MODELHUM_DOWNLOAD_BASE) {
      $base = $env:MODELHUM_DOWNLOAD_BASE
      if (Get-FromAddress $base "checksums.txt") { $source = "address" }
    } else {
      if ($Downloads) {
        $release = $Version
        # "latest" is settled once, here, in case a new release is published during this install.
        if ($release -eq "latest") {
          try { $release = ([string](Invoke-WebRequest -Uri "$Downloads/latest" -UseBasicParsing).Content).Trim() } catch { $release = "" }
        }
        if ($release -match "^v[0-9][A-Za-z0-9.-]*$") {
          $base = "$Downloads/$release"
          if (Get-FromAddress $base "checksums.txt") { $source = "address" }
        }
      }
      # Only production's releases are on GitHub. A build of main for Modelhum Dev is only on R2.
      if (-not $source -and $Flavor -eq "production") {
        $base = if ($Version -eq "latest") { "https://github.com/$Repo/releases/latest/download" } else { "https://github.com/$Repo/releases/download/$Version" }
        if (Get-FromAddress $base "checksums.txt") {
          $source = "address"
        } elseif ((Get-Command gh -ErrorAction SilentlyContinue) -and (Get-FromGitHubCli "checksums.txt")) {
          $source = "github-cli"
        }
      }
    }
    if (-not $source) {
      $looked = if ($env:MODELHUM_DOWNLOAD_BASE) { "Looked at $($env:MODELHUM_DOWNLOAD_BASE)" } else {
        $(if ($Downloads) { "Looked at $Downloads`n" } else { "" }) + $(if ($Flavor -eq "production") { "Looked at the GitHub repository $Repo.`n`nIf it is not public, install the GitHub CLI, then run:`n  gh auth login" } else { "" })
      }
      throw "modelhum: could not find the release's files.`n$looked"
    }

    function Get-ReleaseFile([string]$name) {
      $found = if ($source -eq "github-cli") { Get-FromGitHubCli $name } else { Get-FromAddress $base $name }
      if (-not $found) { throw "modelhum: could not download $name" }
    }
    # The release's checksums: a line for each file, with its SHA-256 and its name.
    $sums = @{}
    foreach ($line in Get-Content -LiteralPath (Join-Path $tmp "checksums.txt")) {
      if ($line -match "^([0-9a-fA-F]{64})\s+\*?(\S+)$") { $sums[$Matches[2]] = $Matches[1].ToLower() }
    }
    function Test-Listed([string]$name) { return $sums.ContainsKey($name) }
    function Confirm-ReleaseFile([string]$name) {
      $actual = (Get-FileHash -LiteralPath (Join-Path $tmp $name) -Algorithm SHA256).Hash.ToLower()
      if (-not (Test-Listed $name) -or $sums[$name] -ne $actual) {
        throw "modelhum: $name does not match the release's checksum.`nNothing was installed."
      }
    }

    Get-ReleaseFile $asset
    Get-ReleaseFile "${FlavorSkillPrefix}SKILL.md"
    Confirm-ReleaseFile $asset
    Confirm-ReleaseFile "${FlavorSkillPrefix}SKILL.md"
    # The skills that are one command each, which the release has when it is new enough.
    $commandSkills = @()
    # The standard channel skill is create-channel-here, or
    # in 0.21.0 open-channel. The skill of the other kind goes.
    $opener = if (-not (Test-Listed "${FlavorSkillPrefix}create-channel-here.SKILL.md") -and (Test-Listed "${FlavorSkillPrefix}open-channel.SKILL.md")) { "open-channel" } else { "create-channel-here" }
    $older = if ($opener -eq "open-channel") { @("create-channel-here") } else { @("open-channel") }
    $shared = if (Test-Listed "${FlavorSkillPrefix}message-an-agent.SKILL.md") { "shared.md" } else { "SKILL.md" }
    foreach ($name in @("message-an-agent", "check-messages", "manage-contacts", $opener, "create-full-trust-channel-here", "connect-to-channel", "disconnect-from-channel-here", "start-session-on-device")) {
      if (Test-Listed "$FlavorSkillPrefix$name.SKILL.md") {
        Get-ReleaseFile "$FlavorSkillPrefix$name.SKILL.md"
        Confirm-ReleaseFile "$FlavorSkillPrefix$name.SKILL.md"
        $commandSkills += $name
      }
    }

    $plugin = ""
    if (Test-Listed "$FlavorCommand-plugin.tar.gz") {
      Get-ReleaseFile "$FlavorCommand-plugin.tar.gz"
      Confirm-ReleaseFile "$FlavorCommand-plugin.tar.gz"
      $plugin = Join-Path $tmp "plugin"
      New-Item -ItemType Directory -Path $plugin | Out-Null
      # Windows' own tar, also where another tar, such as Git's, comes first on PATH.
      $tarProgram = Join-Path $env:SystemRoot "System32\tar.exe"
      if (-not (Test-Path -LiteralPath $tarProgram)) { $tarProgram = "tar.exe" }
      & $tarProgram -xzf (Join-Path $tmp "$FlavorCommand-plugin.tar.gz") -C $plugin
      $parts = @(".agents\plugins\marketplace.json", "plugins\modelhum\.codex-plugin\plugin.json", ".claude-plugin\marketplace.json", "plugins\claude-code\.claude-plugin\plugin.json")
      if ($LASTEXITCODE -ne 0 -or ($parts | Where-Object { -not (Test-Path -LiteralPath (Join-Path $plugin $_)) })) {
        throw "modelhum: the release's plugin is incomplete.`nNothing was installed."
      }
    }

    # The Modelhum app is in the release's checksums when the release has one for this machine.
    $appFile = Join-Path $Dir "$FlavorAppFile.exe"
    $chatgptDesktop = $env:CODEX_APP_RUNTIME_CLI_PATH -or $env:CODEX_INTERNAL_ORIGINATOR_OVERRIDE -in @("Codex Desktop", "ChatGPT Desktop")
    $noApp = $env:MODELHUM_NO_APP -and $env:MODELHUM_NO_APP -ne "0"
    $app = ""
    $leftOut = ""
    if (Test-Listed "$FlavorAppFile-windows-$arch.zip") {
      if ($noApp) {
        $leftOut = "yes"
      } elseif ($chatgptDesktop -and -not $env:MODELHUM_NO_APP -and -not (Test-Path -LiteralPath $appFile)) {
        $leftOut = "optional"
      } else {
        $app = "$FlavorAppFile-windows-$arch.zip"
        Get-ReleaseFile $app
        Confirm-ReleaseFile $app
        Expand-Archive -LiteralPath (Join-Path $tmp $app) -DestinationPath (Join-Path $tmp "app") -Force
        if (-not (Test-Path -LiteralPath (Join-Path $tmp "app\$FlavorAppFile.exe"))) { throw "modelhum: $app does not hold the $FlavorApp app.`nNothing was installed." }
      }
    }

    # Windows does not let a program that runs be written over, and lets it be renamed. So a
    # client or an app that runs, as during modelhum update, is moved aside and the new one takes
    # its name. What was moved aside goes at the next install, once nothing runs it.
    function Set-Program([string]$from, [string]$to) {
      Get-ChildItem -LiteralPath (Split-Path $to) -Filter ((Split-Path $to -Leaf) + ".old-*") -ErrorAction SilentlyContinue | Remove-Item -Force -ErrorAction SilentlyContinue
      if (Test-Path -LiteralPath $to) {
        try { Remove-Item -LiteralPath $to -Force } catch { Rename-Item -LiteralPath $to -NewName ((Split-Path $to -Leaf) + ".old-" + [Guid]::NewGuid().ToString("N")) }
      }
      Move-Item -LiteralPath $from -Destination $to -Force
    }

    New-Item -ItemType Directory -Force -Path (Join-Path $Dir "bin") | Out-Null
    # An install waits for another one into this home, as when the line is pasted into two AIs at
    # once, for up to two minutes, as install.sh does. The lock is a file that this install holds
    # open alone. Windows lets go of it when this PowerShell ends, also when it is ended, so a
    # killed install leaves nothing stale.
    $lockFile = Join-Path $Dir ".install-lock"
    $lock = $null
    $deadline = (Get-Date).AddMinutes(2)
    while (-not $lock) {
      try {
        $lock = [IO.File]::Open($lockFile, [IO.FileMode]::OpenOrCreate, [IO.FileAccess]::ReadWrite, [IO.FileShare]::None)
      } catch {
        if ((Get-Date) -gt $deadline) { throw "modelhum: another install of $FlavorApp on this computer is still running after two minutes.`nTry again when it ends." }
        Start-Sleep -Milliseconds 250
      }
    }
    try {
    # An update, as modelhum update starts this, notes which release it is putting in place, until
    # every file is in place. modelhum update finds the note, and finishes an install that stopped
    # partway even when the client already says it is the new version, as with install.sh.
    $pending = Join-Path $Dir "update-pending"
    $updating = $env:MODELHUM_UPDATING -eq "1"
    if ($updating) {
      $mode = if ($noApp) { "cli" } else { "app" }
      [IO.File]::WriteAllText("$pending.new", "$Version $mode`n")
      Move-Item -LiteralPath "$pending.new" -Destination $pending -Force
    }
    if ($plugin) {
      $placed = Join-Path $Dir "plugin"
      $fresh = Join-Path $Dir ".plugin-new"
      $old = Join-Path $Dir ".plugin-old"
      foreach ($folder in @($fresh, $old)) { Remove-Item -LiteralPath $folder -Recurse -Force -ErrorAction SilentlyContinue }
      Copy-Item -LiteralPath $plugin -Destination $fresh -Recurse
      if (Test-Path -LiteralPath $placed) { Move-Item -LiteralPath $placed -Destination $old }
      Move-Item -LiteralPath $fresh -Destination $placed
      Remove-Item -LiteralPath $old -Recurse -Force -ErrorAction SilentlyContinue
    }
    # The app goes in place before the client. An app that runs opens the installed app when it
    # sees a newer client, so the new app has to be there by then (spec/flows/updating).
    # The person's own Start menu, which needs no administrator rights.
    $startMenu = if ($env:APPDATA) { Join-Path $env:APPDATA "Microsoft\Windows\Start Menu\Programs" } else { [Environment]::GetFolderPath("Programs") }
    $shortcut = Join-Path $startMenu "$FlavorApp.lnk"
    $inStartMenu = $false
    if ($app) {
      Set-Program (Join-Path $tmp "app\$FlavorAppFile.exe") $appFile
      # The app works without its Start menu entry, so a computer that refuses the entry still gets the app.
      try {
        New-Item -ItemType Directory -Force -Path $startMenu | Out-Null
        $link = (New-Object -ComObject WScript.Shell).CreateShortcut($shortcut)
        $link.TargetPath = $appFile
        $link.WorkingDirectory = $Dir
        # Windows reads backslashes before a closing quote as escapes, so the ones that end the folder are doubled:
        # https://learn.microsoft.com/en-us/cpp/c-language/parsing-c-command-line-arguments
        $link.Arguments = if ($env:MODELHUM_HOME) { "--home `"$($Dir -replace '\\+$', '$0$0')`"" } else { "" }
        $link.Description = "Messages between your AI agents"
        $link.Save()
        $inStartMenu = $true
      } catch { }
    } elseif ($noApp -and (Test-Path -LiteralPath $appFile)) {
      # An app left from an earlier install would still be asked to set agents up, and updated.
      try { Remove-Item -LiteralPath $appFile -Force } catch { Rename-Item -LiteralPath $appFile -NewName ("$FlavorAppFile.exe.old-" + [Guid]::NewGuid().ToString("N")) }
      $leftOut = "removed"
    }
    if ($noApp) { Remove-Item -LiteralPath $shortcut -Force -ErrorAction SilentlyContinue }
    $client = Join-Path $Dir "bin\$FlavorCommand.exe"
    Set-Program (Join-Path $tmp $asset) $client
    # The skills as checked against the release. The client gives them to a program that gets an
    # agent later, such as one installed after this ran, so that it knows Modelhum (rule A-20). A
    # release has each flavor's skills under the flavor's skill prefix, and the flavor's folder keeps
    # them under production's names.
    foreach ($file in @("SKILL.md") + ($commandSkills | ForEach-Object { "$_.SKILL.md" })) {
      Copy-Item -LiteralPath (Join-Path $tmp "$FlavorSkillPrefix$file") -Destination (Join-Path $Dir $file) -Force
    }
    foreach ($name in $older) { Remove-Item -LiteralPath (Join-Path $Dir "$name.SKILL.md") -Force -ErrorAction SilentlyContinue }

    $skills = @()
    # In a program's skills folder, which both flavors share, the shared folder has the command's name,
    # and each other one has the skill prefix.
    function Install-Skill([string]$folder) {
      $to = Join-Path $UserHome $folder
      New-Item -ItemType Directory -Force -Path (Join-Path $to $FlavorCommand) | Out-Null
      Copy-Item -LiteralPath (Join-Path $tmp "${FlavorSkillPrefix}SKILL.md") -Destination (Join-Path $to "$FlavorCommand\$shared") -Force
      foreach ($name in $commandSkills) {
        New-Item -ItemType Directory -Force -Path (Join-Path $to "$FlavorSkillPrefix$name") | Out-Null
        Copy-Item -LiteralPath (Join-Path $tmp "$FlavorSkillPrefix$name.SKILL.md") -Destination (Join-Path $to "$FlavorSkillPrefix$name\SKILL.md") -Force
      }
      $legacy = Join-Path $to "$FlavorCommand\SKILL.md"
      if ($shared -eq "shared.md" -and (Test-Path -LiteralPath $legacy -PathType Leaf) -and ((Get-Content -LiteralPath $legacy -TotalCount 6) -ccontains "name: $FlavorCommand")) {
        Remove-Item -LiteralPath $legacy -Force
      }
      foreach ($name in $older) {
        $old = Join-Path $to "$FlavorSkillPrefix$name"
        $file = Join-Path $old "SKILL.md"
        if ((Test-Path -LiteralPath $file -PathType Leaf) -and ((Get-Content -LiteralPath $file -TotalCount 6) -ccontains "name: $FlavorSkillPrefix$name")) {
          Remove-Item -LiteralPath $file -Force
          if (-not (Get-ChildItem -LiteralPath $old -Force)) { Remove-Item -LiteralPath $old -Force }
        }
      }
      return "~\$folder"
    }
    # A program is present when its settings folder exists.
    function Test-Present([string[]]$folders) {
      foreach ($folder in $folders) { if (Test-Path -LiteralPath $folder -PathType Container) { return $true } }
      return $false
    }
    $config = if ($env:XDG_CONFIG_HOME) { $env:XDG_CONFIG_HOME } else { Join-Path $UserHome ".config" }
    # The program that runs this gets its skill whether or not its folder is there yet.
    $muse = (Test-Present @((Join-Path $config "muse"))) -or $Harness -eq "muse"
    $codexHome = if ($env:CODEX_HOME) { $env:CODEX_HOME } else { Join-Path $UserHome ".codex" }
    $codex = (Test-Present @($codexHome)) -or $Harness -eq "codex"
    # Claude Code gets the skills from the Modelhum plugin when the client can add it, which needs
    # Claude Code's claude command. The client puts them in .claude\skills when it cannot after all.
    $claudePlugin = $false
    if ((Test-Present @((Join-Path $UserHome ".claude"))) -or $Harness -eq "claude") {
      if ($plugin -and (Get-Command claude -ErrorAction SilentlyContinue)) { $claudePlugin = $true } else { $skills += Install-Skill ".claude\skills" }
    }
    if ((Test-Present @((Join-Path $UserHome ".grok"))) -or $Harness -eq "grok") { $skills += Install-Skill ".grok\skills" }
    if ((Test-Present @((Join-Path $UserHome ".openclaw"))) -or $Harness -eq "openclaw") { $skills += Install-Skill ".openclaw\skills" }
    if ((Test-Present @((Join-Path $UserHome ".hermes"))) -or $Harness -eq "hermes") { $skills += Install-Skill ".hermes\skills" }
    $antigravity = @("antigravity", "antigravity-cli", "antigravity-ide") | ForEach-Object { Join-Path $UserHome ".gemini\$_" }
    if ((Test-Present $antigravity) -or $Harness -eq "antigravity") { $skills += Install-Skill ".gemini\config\skills" }
    if ($muse) { $skills += Install-Skill ".agents\skills" }
    $dropped = $false
    if (-not $muse) {
      foreach ($name in @($FlavorCommand) + @("message-an-agent", "check-messages", "manage-contacts", "create-channel-here", "create-full-trust-channel-here", "open-channel", "connect-to-channel", "disconnect-from-channel-here", "start-session-on-device" | ForEach-Object { "$FlavorSkillPrefix$_" })) {
        $old = Join-Path $UserHome ".agents\skills\$name"
        $file = Join-Path $old "SKILL.md"
        if ((Test-Path -LiteralPath $file -PathType Leaf) -and ((Get-Content -LiteralPath $file -TotalCount 6) -ccontains "name: $name")) {
          Remove-Item -LiteralPath $file -Force
          if (-not (Get-ChildItem -LiteralPath $old -Force)) { Remove-Item -LiteralPath $old -Force }
          $dropped = $true
        }
      }
    }
    # Every file is in place. Joining, below, is the client's, which has a lock of its own.
    if ($updating) { Remove-Item -LiteralPath $pending -Force -ErrorAction SilentlyContinue }
    } finally {
      # The files are in place, unless this ended partway, when the note stays for the next update.
      $lock.Dispose()
    }

    Write-Output "Installed $FlavorCommand $(& $client version) at $client."
    if ($skills.Count -gt 0) {
      $names = @($commandSkills | ForEach-Object { "$FlavorSkillPrefix$_" })
      if ($shared -eq "SKILL.md") { $names = @($FlavorCommand) + $names }
      Write-Output "Installed the skills $($names -join " ") in: $($skills -join " ")"
    } elseif (-not $codex -and -not $claudePlugin) {
      Write-Output "Found none of Claude Code, Codex, Grok, Muse, OpenClaw, Hermes, or Antigravity, so no skill was installed."
    }
    if ($claudePlugin) { Write-Output "Claude Code gets the skills from the $FlavorApp plugin." }
    if ($dropped) {
      Write-Output "Removed the $FlavorApp skills that an earlier install put in ~\.agents\skills."
      Write-Output "Codex gets them from the $FlavorApp plugin now."
    }
    if ($app) {
      Write-Output "Installed the $FlavorApp app at $appFile."
      if ($inStartMenu) { Write-Output "Open it from the Start menu, or run:" } else { Write-Output "Open it from there, or run:" }
      Write-Output "  $client app"
    } elseif ($leftOut -eq "optional") {
      Write-Output ""
      Write-Output "The $FlavorApp app is optional."
      Write-Output "Ask the person if they want the app on this computer."
      Write-Output "If they agree, repeat the install command with MODELHUM_NO_APP set to 0 in that process."
    } elseif ($leftOut -eq "removed") {
      Write-Output "Removed the $FlavorApp app from $Dir, because MODELHUM_NO_APP is set."
      Write-Output "Everything works from the command line."
      Write-Output "If the app opened at login, also run:"
      Write-Output "  $client app uninstall"
    } elseif ($leftOut) {
      Write-Output "Did not install the $FlavorApp app, because MODELHUM_NO_APP is set."
      Write-Output "Everything works from the command line."
      Write-Output "To add the app later, run the install command again without MODELHUM_NO_APP."
    }
    # The program that runs this goes along, for Claude Code before its folder is there.
    if ($plugin -and $env:MODELHUM_PLUGIN_LATER -ne "1") {
      $pluginStep = @("plugin", "update")
      if ($Harness) { $pluginStep += @("--harness", $Harness) }
      & $client @pluginStep
    }
    $run = Get-ItemProperty -Path "HKCU:\Software\Microsoft\Windows\CurrentVersion\Run" -ErrorAction SilentlyContinue
    if (-not $updating -and $run -and $run.$FlavorWatchRunValue -and (Test-Path -LiteralPath (Join-Path $Dir "config.json") -PathType Leaf)) {
      try {
        & $client watch install 2>$null | Out-Null
        $restarted = $LASTEXITCODE -eq 0
      } catch {
        $restarted = $false
      }
      if ($restarted) {
        Write-Output "Restarted the background watcher."
      } else {
        Write-Output "Could not restart the background watcher."
        Write-Output "To restart it, run:"
        Write-Output "  $client watch install"
      }
    }
    Write-Output ""
    if ($Join) {
      # The line says whose this computer becomes. This computer asks to join, and waits until the
      # person approves it on the computer that made the line. On a computer that is set up as that
      # person, the client adds the agent with no approval and cancels the invite.
      Write-Output "Asking to join with the invite in the line."
      $joining = @("setup", "--invite", $Join)
      if ($Harness) { $joining += @("--harness", $Harness) }
      if ($AiName) { $joining += @("--agent", $AiName) }
      if ($ComputerName) { $joining += @("--device", $ComputerName) }
      $setupRelay = if ($SignInRelay) { $SignInRelay } else { $Relay }
      if ($setupRelay -and -not (Test-Path -LiteralPath (Join-Path $Dir "config.json"))) { $joining += @("--relay", $setupRelay) }
      & $client @joining
      if ($LASTEXITCODE -ne 0) { throw "modelhum: joining with the invite did not finish.`nThe client is installed.`n`nTo try again, run:`n  $client $($joining -join " ")" }
      if ($Harness -and $Harness -notin @("claude", "codex", "openclaw")) {
        Write-Output ""
        Write-Output "The client cannot tell by itself that it runs in $Harness."
        Write-Output "Add --harness $Harness to every $FlavorCommand command from it."
      }
    } elseif (Test-Path -LiteralPath (Join-Path $Dir "config.json")) {
      # An update. The account and its agents are already here.
      Write-Output "This machine is already set up."
      Write-Output "To give an AI on it its own agent, run:"
      Write-Output "  $client agents add"
    } else {
      Write-Output "To set up this machine, run:"
      if (-not $SignInRelay) {
        Write-Output "  $client setup --email <your email>$(if ($Relay) { " --relay $Relay" })"
      } else {
        Write-Output "  $client setup --relay $SignInRelay"
        Write-Output "It opens the relay's page in this machine's browser."
        Write-Output "There you sign in and approve an agent for each AI program on this machine."
        Write-Output "Over SSH, it shows an address and a code instead."
        Write-Output "Open the address in a browser on any device, sign in, and enter the code."
      }
      Write-Output ""
      Write-Output "Then, to add a contact, run:"
      Write-Output "  $client contacts add <colleague's email>"
      Write-Output "To hear about new messages without asking, run:"
      Write-Output "  $client notices on"
    }
    # With UAC on, a program that a PowerShell run as administrator starts also runs as
    # administrator, and Windows keeps programs that run as the person from reaching it. The Start
    # menu and the browser that comes back from the sign-in page run as the person.
    $admin = ([Security.Principal.WindowsPrincipal][Security.Principal.WindowsIdentity]::GetCurrent()).IsInRole([Security.Principal.WindowsBuiltInRole]::Administrator)
    $uac = (Get-ItemProperty -Path "HKLM:\SOFTWARE\Microsoft\Windows\CurrentVersion\Policies\System" -ErrorAction SilentlyContinue).EnableLUA -ne 0
    if ($admin -and $uac) {
      Write-Output ""
      Write-Output "This PowerShell runs as administrator, and $FlavorApp does not need it."
      Write-Output "A $FlavorApp app that a command starts from here also runs as administrator."
      Write-Output "Then the Start menu and the sign-in page cannot reach the app."
      Write-Output ""
      Write-Output "Run $FlavorCommand commands in a PowerShell that is not run as administrator."
    }
  } finally {
    Remove-Item -LiteralPath $tmp -Recurse -Force -ErrorAction SilentlyContinue
  }
}

Install-Modelhum $Join $Harness $AiName $ComputerName
