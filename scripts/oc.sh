#!/usr/bin/env bash
# Run one OpenCode agent headless inside the Docker sandbox (auto/YOLO mode).
#   scripts/oc.sh <agent> "<prompt>"
#   scripts/oc.sh coder "Implemente docs/specs/S-01.md"
#   scripts/oc.sh shipper "Commit and open the PR for the current branch"
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
AGENT="${1:?agent name (coder|tester|reviewer|shipper)}"
shift
PROMPT="${*:?prompt}"

docker compose -f "$ROOT/docker/compose.yml" run --rm -T agent \
  "opencode run --auto --agent '$AGENT' $(printf '%q' "$PROMPT")"
