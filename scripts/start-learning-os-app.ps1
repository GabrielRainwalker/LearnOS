param(
 [string]$CorePython="$env:USERPROFILE\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\pythonw.exe"
)
$ErrorActionPreference='Stop'
$projectDirectory=Split-Path -Parent $PSScriptRoot
Push-Location -LiteralPath $projectDirectory
try {
 if(-not (Test-Path -LiteralPath $CorePython -PathType Leaf)){throw 'The certified Windows Python runtime is unavailable.'}
 & $CorePython -B -X utf8 -m learning_os.app.desktop
 $result=$LASTEXITCODE
} catch {
 Add-Type -AssemblyName System.Windows.Forms
 [System.Windows.Forms.MessageBox]::Show('Não foi possível abrir a versão offline certificada. Nenhum envio foi autorizado.','Learning_OS') | Out-Null
 $result=1
} finally {Pop-Location}
exit $result
