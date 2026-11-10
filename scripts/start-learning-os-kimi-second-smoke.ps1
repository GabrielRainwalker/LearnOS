param(
    [Parameter(Mandatory = $true)][string]$CorePython,
    [Parameter(Mandatory = $true)][string]$HermesSource,
    [Parameter(Mandatory = $true)][string]$HermesPython,
    [Parameter(Mandatory = $true)][string]$HermesSitePackages,
    [Parameter(Mandatory = $true)][string]$BrowserNode,
    [Parameter(Mandatory = $true)][string]$BrowserNodeModules,
    [Parameter(Mandatory = $true)][string]$BrowserExecutable,
    [switch]$AuthorizeSecondSmoke,
    [switch]$AcknowledgeRetainedHold,
    [switch]$AcknowledgeApplicationBound
)
$ErrorActionPreference = 'Stop'
if (-not $AuthorizeSecondSmoke -or -not $AcknowledgeRetainedHold -or -not $AcknowledgeApplicationBound) {
    throw 'Separate second-smoke approval, retained-hold acknowledgement and application-bound acknowledgement are required.'
}
$projectDirectory = Split-Path -Parent $PSScriptRoot
$arguments = @('-B', '-X', 'utf8', '-m', 'learning_os.surface.second_launcher',
    '--core-python', $CorePython, '--hermes-source', $HermesSource,
    '--hermes-python', $HermesPython, '--hermes-site-packages', $HermesSitePackages,
    '--browser-node', $BrowserNode, '--browser-node-modules', $BrowserNodeModules,
    '--browser-executable', $BrowserExecutable,
    '--report', (Join-Path $projectDirectory 'docs/setup/learning-os-kimi-second-smoke-results.json'),
    '--authorize-second-smoke', '--acknowledge-retained-hold', '--acknowledge-application-bound')
Push-Location -LiteralPath $projectDirectory
try { & $CorePython @arguments; $result = $LASTEXITCODE } finally { Pop-Location }
exit $result
