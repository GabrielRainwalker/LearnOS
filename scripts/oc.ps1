# PowerShell wrapper for manual use on Windows (Claude Code uses scripts/oc.sh via Git Bash).
#   scripts\oc.ps1 coder "Implemente docs/specs/S-01.md"
param(
  [Parameter(Mandatory = $true)][string]$Agent,
  [Parameter(Mandatory = $true, ValueFromRemainingArguments = $true)][string[]]$Prompt
)
$root = Split-Path -Parent (Split-Path -Parent $MyInvocation.MyCommand.Path)
$text = ($Prompt -join " ").Replace("'", "'\''")
docker compose -f "$root/docker/compose.yml" run --rm -T agent "opencode run --auto --agent '$Agent' '$text'"
