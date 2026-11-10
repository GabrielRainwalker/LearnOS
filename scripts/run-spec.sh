#!/usr/bin/env bash
# Full pipeline for one spec: branch → coder → tester → reviewer → shipper.
#   scripts/run-spec.sh S-03
# Produces a feature branch feature/<spec-id> and a PR to develop. Exit code != 0 means a gate failed.
set -euo pipefail
ROOT="$(cd "$(dirname "${BASH_SOURCE[0]}")/.." && pwd)"
SPEC_ID="${1:?spec id, e.g. S-03}"
SPEC_FILE="docs/specs/${SPEC_ID}.md"
[ -f "$ROOT/$SPEC_FILE" ] || { echo "missing $SPEC_FILE" >&2; exit 2; }
BRANCH="feature/$(echo "$SPEC_ID" | tr '[:upper:]' '[:lower:]')"

cd "$ROOT"
git fetch origin develop 2>/dev/null || true
git checkout -B "$BRANCH" "origin/develop" 2>/dev/null || git checkout -B "$BRANCH"

echo "== coder: $SPEC_FILE"
scripts/oc.sh coder "Implement $SPEC_FILE exactly. Read AGENTS.md first. Run npm run check and npm test until both pass. Do not touch files outside the spec's 'files touched' list. Stop when the acceptance tests pass."

echo "== tester"
scripts/oc.sh tester "Run npm run check and npm test. If anything fails, fix it minimally without weakening tests. Report."

echo "== reviewer"
REVIEW="$(scripts/oc.sh reviewer "Review the working tree diff for $SPEC_FILE against AGENTS.md. Answer with VERDICT: PASS or VERDICT: FAIL on the first line, then findings.")"
echo "$REVIEW"
if echo "$REVIEW" | grep -q "VERDICT: FAIL"; then
  echo "reviewer failed the change; not shipping" >&2
  exit 3
fi

echo "== shipper"
scripts/oc.sh shipper "Commit all work for $SPEC_ID with a Conventional Commit message, push branch $BRANCH, open a PR to develop titled '$SPEC_ID: <summary>' with the spec's acceptance checklist in the body."
echo "== done: $SPEC_ID → $BRANCH"
