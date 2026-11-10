$ErrorActionPreference = "Stop"
$RepoRoot = (Resolve-Path -LiteralPath (Join-Path $PSScriptRoot "..")).Path
Set-Location -LiteralPath $RepoRoot

$candidates = @(
    (Join-Path $env:LOCALAPPDATA "hermes\bin\hermes.exe"),
    (Join-Path $env:LOCALAPPDATA "hermes\bin\hermes.cmd"),
    (Join-Path $env:LOCALAPPDATA "hermes\bin\hermes")
)
$hermes = $candidates | Where-Object { Test-Path -LiteralPath $_ } | Select-Object -First 1
if (-not $hermes) {
    $cmd = Get-Command hermes -ErrorAction SilentlyContinue
    if ($cmd) { $hermes = $cmd.Source }
}
if (-not $hermes) {
    throw "Comando hermes nao encontrado. Veja docs/setup/hermes-setup.md."
}

& $hermes -p learning-os @args
if ($null -ne $LASTEXITCODE) { exit $LASTEXITCODE }
