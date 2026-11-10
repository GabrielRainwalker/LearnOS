param(
    [Parameter(Mandatory = $true)][string]$CorePython,
    [Parameter(Mandatory = $true)][string]$HermesSource,
    [Parameter(Mandatory = $true)][string]$HermesPython,
    [Parameter(Mandatory = $true)][string]$HermesSitePackages,
    [Parameter(Mandatory = $true)][string]$BrowserNode,
    [Parameter(Mandatory = $true)][string]$BrowserNodeModules,
    [Parameter(Mandatory = $true)][string]$BrowserExecutable,
    [switch]$AuthorizeRealSmoke,
    [switch]$AcknowledgeApplicationBound
)
$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path -Parent $PSScriptRoot
$arguments = @('-B', '-X', 'utf8', '-m', 'learning_os.surface.smoke_launcher',
    '--core-python', $CorePython, '--hermes-source', $HermesSource,
    '--hermes-python', $HermesPython, '--hermes-site-packages', $HermesSitePackages,
    '--browser-node', $BrowserNode, '--browser-node-modules', $BrowserNodeModules,
    '--browser-executable', $BrowserExecutable,
    '--report', (Join-Path $projectDirectory 'docs/setup/learning-os-kimi-smoke-results.json'))
if (-not $AuthorizeRealSmoke -or -not $AcknowledgeApplicationBound) { throw 'Explicit smoke and application-bound authorizations are required.' }
$arguments += @('--authorize-real-smoke', '--acknowledge-application-bound')
Push-Location -LiteralPath $projectDirectory
try { & $CorePython @arguments; $result = $LASTEXITCODE } finally { Pop-Location }
exit $result

