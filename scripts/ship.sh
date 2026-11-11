#!/usr/bin/env bash
# Deterministic publisher. Runs inside the `shipper` container (the only place with GH_TOKEN).
# No model is involved: what gets committed is whatever the gated worker tree contains.
#
#   scripts/ship.sh pr    <SPEC_ID> "<title>" [base]   # commit, push feature branch, open/refresh PR → prints "PR <n> <url>"
#   scripts/ship.sh merge <PR_NUMBER>                  # wait for checks, squash-merge, delete branch
#   scripts/ship.sh push-status                        # commit docs/specs/QUEUE.md + S-*.md status lines on develop and push
set -euo pipefail
cd /work

usage() { sed -n '2,8p' "$0"; exit 2; }
[ $# -ge 1 ] || usage
cmd="$1"; shift

refuse_secrets() {
  local bad
  bad="$(git diff --cached --name-only | grep -E '(^|/)\.env($|\.)|\.sqlite|\.db$|\.pem$|\.key$|(^|/)data/' || true)"
  if [ -n "$bad" ]; then
    echo "refusing to commit sensitive paths:" >&2; echo "$bad" >&2; exit 5
  fi
}

case "$cmd" in
  pr)
    spec="${1:?spec id}"; title="${2:?title}"; base="${3:-develop}"
    branch="$(git branch --show-current)"
    [ "$branch" != "$base" ] && [ "$branch" != "main" ] || { echo "refusing to ship from $branch" >&2; exit 6; }
    git add -A
    # The lockfile belongs to the spec that lists it (S-10). A coder's stray `npm install` must not leak into other PRs.
    if ! grep -qE '^- package-lock\.json' "docs/specs/${spec}.md"; then
      if git cat-file -e "${base}:package-lock.json" 2>/dev/null; then
        # tracked on the base: put the base version back (never delete it, never accept a coder's edit)
        git checkout "$base" -- package-lock.json
      else
        git rm -q --cached --ignore-unmatch package-lock.json
      fi
    fi
    refuse_secrets
    if git diff --cached --quiet; then
      echo "nothing new to commit on $branch"
    else
      git commit -q -m "feat: ${spec} ${title}

Implemented by the OpenCode coder agent from docs/specs/${spec}.md; gated by npm run check + npm test."
    fi
    git push -q --force-with-lease -u origin "$branch"
    body="$(mktemp)"
    {
      echo "Spec: \`docs/specs/${spec}.md\`"; echo
      awk '/^## Acceptance tests/{f=1} /^## Non-goals/{f=0} f' "docs/specs/${spec}.md" | sed 's/^- /- [x] /'
      echo; echo "Gates passed in the worker: deterministic \`npm run check && npm test\`, reviewer VERDICT: PASS."
    } > "$body"
    if ! gh pr view "$branch" --json number >/dev/null 2>&1; then
      gh pr create --base "$base" --head "$branch" --title "${spec}: ${title}" --body-file "$body" >/dev/null
    else
      # REST instead of `gh pr edit`: its GraphQL query touches Projects (classic) and fails on this repo.
      num="$(gh pr view "$branch" --json number --jq .number)"
      gh api -X PATCH "repos/{owner}/{repo}/pulls/${num}" -F "body=@${body}" >/dev/null
    fi
    gh pr view "$branch" --json number,url --jq '"PR \(.number) \(.url)"'
    ;;
  merge)
    pr="${1:?pr number}"
    # Wait for CI. "no checks" (repo without workflows yet) is tolerated; a failing check is not.
    if out="$(gh pr checks "$pr" --watch 2>&1)"; then :; else
      if echo "$out" | grep -qi "no checks"; then echo "no CI checks on PR $pr; merging on worker gates only"; else echo "$out" >&2; exit 7; fi
    fi
    gh pr merge "$pr" --squash --delete-branch >/dev/null
    echo "MERGED $pr"
    ;;
  push-status)
    git add docs/specs/QUEUE.md docs/specs/S-*.md
    if git diff --cached --quiet; then echo "status unchanged"; exit 0; fi
    git commit -q -m "docs(specs): queue status update [scheduler]"
    git pull -q --rebase origin develop
    git push -q origin HEAD:develop
    echo "status pushed"
    ;;
  *) usage ;;
esac
