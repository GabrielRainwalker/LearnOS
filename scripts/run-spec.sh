#!/usr/bin/env bash
# Run ONE spec through the full pipeline. Thin wrapper over the scheduler (same code path, one worker).
#   scripts/run-spec.sh S-03            # coder → gate → reviewer → ship pr (→ merge if auto-merge)
#   scripts/run-spec.sh S-03 --no-merge
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SPEC_ID="${1:?spec id, e.g. S-03}"
shift
exec node --import tsx "$ROOT/scripts/scheduler.ts" run "$SPEC_ID" --workers 1 "$@"
