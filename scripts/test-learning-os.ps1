param(
    [Parameter(Mandatory = $true)][string]$CorePython,
    [Parameter(Mandatory = $true)][string]$HermesSource,
    [Parameter(Mandatory = $true)][string]$HermesPython,
    [Parameter(Mandatory = $true)][string]$HermesSitePackages,
    [switch]$Surface,
    [string]$BrowserNode,
    [string]$BrowserNodeModules,
    [string]$BrowserExecutable
)

$ErrorActionPreference = 'Stop'
$projectDirectory = Split-Path -Parent $PSScriptRoot
$testRunner = Join-Path $projectDirectory 'tests\learning_os\run_offline.py'
$reportPath = Join-Path $projectDirectory 'docs\setup\learning-os-slice-results.json'

$arguments = @('-B', '-X', 'utf8', $testRunner, '--hermes-source', $HermesSource,
    '--hermes-python', $HermesPython, '--hermes-site-packages', $HermesSitePackages)
if ($Surface) {
    if (-not $BrowserNode -or -not $BrowserNodeModules -or -not $BrowserExecutable) { throw 'Surface checks require all browser runtime paths.' }
    $reportPath = Join-Path $projectDirectory 'docs/setup/learning-os-surface-results.json'
    $arguments += @('--surface', '--browser-node', $BrowserNode, '--browser-node-modules', $BrowserNodeModules,
        '--browser-executable', $BrowserExecutable)
}
$arguments += @('--report', $reportPath)
& $CorePython @arguments
exit $LASTEXITCODE
