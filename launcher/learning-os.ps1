# Learning_OS launcher (S-202).
#
# The Desktop shortcut runs this hidden:
#   powershell -NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File launcher/learning-os.ps1
#
# It opens the running instance, or starts the web server (which writes
# <data>/web-instance.json and opens the browser) and keeps a tray icon.
# It never reads a dotenv file and never prints the session token: the token
# lives only in the instance file and in the URL handed to the browser.

$ErrorActionPreference = "Stop"

$repoRoot = Split-Path -Parent $PSScriptRoot
$icoPath = Join-Path $PSScriptRoot "learning-os.ico"

function Get-DataDir {
  if (-not [string]::IsNullOrWhiteSpace($env:LEARNING_OS_DATA_DIR)) {
    return $env:LEARNING_OS_DATA_DIR
  }
  $localFile = Join-Path $repoRoot "learnos.local.json"
  if (Test-Path -LiteralPath $localFile) {
    try {
      $local = Get-Content -LiteralPath $localFile -Raw | ConvertFrom-Json
      if (-not [string]::IsNullOrWhiteSpace($local.dataDir)) {
        return $local.dataDir
      }
    } catch {
      # A malformed local config falls through to the platform default.
    }
  }
  if (-not [string]::IsNullOrWhiteSpace($env:LOCALAPPDATA)) {
    return (Join-Path $env:LOCALAPPDATA "LearnOS")
  }
  return (Join-Path $env:USERPROFILE "AppData\Local\LearnOS")
}

$dataDir = Get-DataDir
$instanceFile = Join-Path $dataDir "web-instance.json"
$logDir = Join-Path $dataDir "logs"
$logFile = Join-Path $logDir "web.log"

function Read-Instance {
  if (-not (Test-Path -LiteralPath $instanceFile)) {
    return $null
  }
  try {
    $raw = Get-Content -LiteralPath $instanceFile -Raw
    if ([string]::IsNullOrWhiteSpace($raw)) {
      return $null
    }
    return $raw | ConvertFrom-Json
  } catch {
    return $null
  }
}

function Test-Live($candidate) {
  if ($null -eq $candidate -or $null -eq $candidate.pid) {
    return $false
  }
  $process = Get-Process -Id ([int]$candidate.pid) -ErrorAction SilentlyContinue
  return ($null -ne $process)
}

function Get-InstanceUrl($candidate) {
  return "http://127.0.0.1:$($candidate.port)/?t=$($candidate.token)"
}

function Start-Browser($candidate) {
  Start-Process (Get-InstanceUrl $candidate) | Out-Null
}

# 1. A live instance is reused: open it and leave the tray to that launcher.
$current = Read-Instance
if (Test-Live $current) {
  Start-Browser $current
  exit 0
}

# 2. Start the server hidden, in the repo root, with the S-130 environment.
#    S-217 — the same function starts it again when the page asks for a restart.
New-Item -ItemType Directory -Force -Path $logDir | Out-Null
$node = Get-Command node -ErrorAction SilentlyContinue
if ($null -eq $node) {
  exit 1
}
$env:LEARNING_OS_DATA_DIR = $dataDir
$env:LEARNING_OS_WEB_LOG = $logFile

function Start-Server([switch]$OpenBrowser) {
  $arguments = @("--import", "tsx", "web/server.ts")
  if ($OpenBrowser) {
    $arguments += "--open"
  }
  return Start-Process -FilePath $node.Source `
    -ArgumentList $arguments `
    -WorkingDirectory $repoRoot `
    -WindowStyle Hidden `
    -PassThru
}

# 3. Wait up to 60 s for the instance file.
function Wait-Instance([int]$seconds, $process) {
  $deadline = (Get-Date).AddSeconds($seconds)
  while ((Get-Date) -lt $deadline) {
    Start-Sleep -Milliseconds 500
    $candidate = Read-Instance
    if (Test-Live $candidate) {
      return $candidate
    }
    if ($null -ne $process -and $process.HasExited) {
      break
    }
  }
  return $null
}

$server = Start-Server -OpenBrowser
$instance = Wait-Instance 60 $server
if ($null -eq $instance) {
  exit 1
}

# 4. Tray icon and menu.
Add-Type -AssemblyName System.Windows.Forms
Add-Type -AssemblyName System.Drawing

$tray = New-Object System.Windows.Forms.NotifyIcon
$tray.Text = "Learning_OS"
if (Test-Path -LiteralPath $icoPath) {
  $tray.Icon = New-Object System.Drawing.Icon($icoPath)
} else {
  $tray.Icon = [System.Drawing.SystemIcons]::Application
}

$menu = New-Object System.Windows.Forms.ContextMenuStrip
$openItem = $menu.Items.Add("Abrir")
$stopItem = $menu.Items.Add("Encerrar")
$startupItem = $menu.Items.Add("Iniciar com o Windows")
$tray.ContextMenuStrip = $menu

$startupShortcut = Join-Path ([Environment]::GetFolderPath("Startup")) "Learning_OS.lnk"

function Set-StartupShortcut([bool]$enable) {
  if ($enable) {
    $shell = New-Object -ComObject WScript.Shell
    $shortcut = $shell.CreateShortcut($startupShortcut)
    $shortcut.TargetPath = (Get-Command powershell.exe).Source
    $shortcut.Arguments = "-NoProfile -WindowStyle Hidden -ExecutionPolicy Bypass -File `"$PSScriptRoot\learning-os.ps1`""
    $shortcut.WorkingDirectory = $repoRoot
    $shortcut.IconLocation = $icoPath
    $shortcut.Description = "Learning_OS"
    $shortcut.Save()
  } elseif (Test-Path -LiteralPath $startupShortcut) {
    Remove-Item -LiteralPath $startupShortcut -Force
  }
}

$openItem.add_Click({
  Start-Browser $instance
})

$stopItem.add_Click({
  try {
    $headers = @{ "X-Learning-OS-Token" = $instance.token }
    Invoke-WebRequest -Uri "http://127.0.0.1:$($instance.port)/api/shutdown" `
      -Method Post `
      -Headers $headers `
      -UseBasicParsing `
      -TimeoutSec 10 | Out-Null
  } catch {
    # The server already stopped, or never answered: closing the tray is enough.
  }
  $tray.Visible = $false
  $tray.Dispose()
  exit 0
})

# Off by default: only a click creates the shortcut in shell:startup.
$startupItem.add_Click({
  Set-StartupShortcut (-not (Test-Path -LiteralPath $startupShortcut))
})

# 5. If the server dies, tell the learner and show the tail of the log.
#    S-217 — exit code 75 is different: the page asked for a restart, so start
#    the same server again, wait for its instance file and open the new URL.
#    Every other exit code keeps today's balloon.
$watch = New-Object System.Windows.Forms.Timer
$watch.Interval = 2000
$watch.add_Tick({
  if (Test-Live $instance) {
    return
  }
  $watch.Stop()
  $server.Refresh()
  if ($null -ne $server -and $server.HasExited -and $server.ExitCode -eq 75) {
    $script:server = Start-Server
    $script:instance = Wait-Instance 60 $script:server
    if ($null -ne $script:instance) {
      Start-Browser $script:instance
      $watch.Start()
      return
    }
  }
  $tail = ""
  if (Test-Path -LiteralPath $logFile) {
    $tail = (Get-Content -LiteralPath $logFile -Tail 20 -ErrorAction SilentlyContinue) -join "`r`n"
  }
  $tray.ShowBalloonTip(10000, "Learning_OS", "o Learning_OS parou`r`n$tail", [System.Windows.Forms.ToolTipIcon]::Error)
})
$watch.Start()

$tray.Visible = $true
[System.Windows.Forms.Application]::Run()
