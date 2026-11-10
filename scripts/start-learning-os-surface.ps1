param(
    [Parameter(Mandatory = $true)][string]$CorePython,
    [Parameter(Mandatory = $true)][string]$HermesSource,
    [Parameter(Mandatory = $true)][string]$HermesPython,
    [Parameter(Mandatory = $true)][string]$HermesSitePackages,
    [Parameter(Mandatory = $true)][string]$BrowserNode,
    [Parameter(Mandatory = $true)][string]$BrowserNodeModules,
    [Parameter(Mandatory = $true)][string]$BrowserExecutable,
    [switch]$EnableOfflineSurface,
    [string]$StateDirectory
)
$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path -Parent $PSScriptRoot
$arguments = @('-B', '-X', 'utf8', '-m', 'learning_os.surface.certification',
    '--core-python', $CorePython, '--hermes-source', $HermesSource,
    '--hermes-python', $HermesPython, '--hermes-site-packages', $HermesSitePackages,
    '--browser-node', $BrowserNode, '--browser-node-modules', $BrowserNodeModules,
    '--browser-executable', $BrowserExecutable,
    '--report', (Join-Path $projectDirectory 'docs/setup/learning-os-surface-results.json'))
if ($EnableOfflineSurface) { $arguments += '--enable-offline-surface' }
if ($StateDirectory) { $arguments += @('--state-directory', $StateDirectory) }
Push-Location -LiteralPath $projectDirectory
try { & $CorePython @arguments; $result = $LASTEXITCODE } finally { Pop-Location }
exit $result
