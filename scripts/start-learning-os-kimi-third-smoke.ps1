param(
    [Parameter(Mandatory = $true)][string]$CorePython,
    [Parameter(Mandatory = $true)][string]$HermesSource,
    [Parameter(Mandatory = $true)][string]$HermesPython,
    [Parameter(Mandatory = $true)][string]$HermesSitePackages,
    [Parameter(Mandatory = $true)][string]$BrowserNode,
    [Parameter(Mandatory = $true)][string]$BrowserNodeModules,
    [Parameter(Mandatory = $true)][string]$BrowserExecutable,
    [switch]$AuthorizeThirdAndFinalSmoke,
    [switch]$AcknowledgePriorExposure,
    [switch]$AcknowledgeApplicationBound
)
$ErrorActionPreference = 'Stop'
if (-not $AuthorizeThirdAndFinalSmoke -or -not $AcknowledgePriorExposure -or -not $AcknowledgeApplicationBound) {
    throw 'Fresh third-and-final approval, prior-exposure and application-bound acknowledgements are required.'
}
$projectDirectory = Split-Path -Parent $PSScriptRoot
$arguments = @('-B', '-X', 'utf8', '-m', 'learning_os.surface.third_launcher',
    '--core-python', $CorePython, '--hermes-source', $HermesSource,
    '--hermes-python', $HermesPython, '--hermes-site-packages', $HermesSitePackages,
    '--browser-node', $BrowserNode, '--browser-node-modules', $BrowserNodeModules,
    '--browser-executable', $BrowserExecutable,
    '--report', (Join-Path $projectDirectory 'docs/setup/learning-os-kimi-third-smoke-results.json'),
    '--authorize-third-and-final-smoke', '--acknowledge-prior-exposure', '--acknowledge-application-bound')
Push-Location -LiteralPath $projectDirectory
try { & $CorePython @arguments; $result = $LASTEXITCODE } finally { Pop-Location }
exit $result
