#!/usr/bin/env bash
# Sandbox entrypoint: wire git/gh credentials from env, then run the command.
set -euo pipefail

# The repo is bind-mounted and owned by the host user; tell git it is safe.
git config --global --add safe.directory /work >/dev/null 2>&1 || true
git config --global user.name  "${GIT_AUTHOR_NAME:-learnos-agent}"  >/dev/null 2>&1 || true
git config --global user.email "${GIT_AUTHOR_EMAIL:-agent@learnos.local}" >/dev/null 2>&1 || true

# gh reads GH_TOKEN directly; setup-git makes `git push` over https use it too.
if [ -n "${GH_TOKEN:-}" ]; then
  gh auth setup-git >/dev/null 2>&1 || echo "warn: gh auth setup-git failed" >&2
fi

# Sanity: every volume-mounted home dir must be writable by the agent user. A named volume created
# before the image had its mount point (or by another image) can be root-owned; fail loudly with the
# fix instead of letting npm/OpenCode fail later in a way that looks like the coder's fault.
for pair in learnos-npm:.npm learnos-pi:.pi learnos-opencode-config:.config/opencode \
  learnos-opencode-data:.local/share/opencode learnos-opencode-state:.local/state/opencode \
  learnos-opencode-cache:.cache/opencode; do
  vol="${pair%%:*}"; d="$HOME/${pair#*:}"
  if [ -d "$d" ] && [ ! -w "$d" ]; then
    echo "LEARNOS_SANDBOX_BROKEN: $d is not writable by $(id -un) (owner: $(stat -c %U "$d")); volume $vol. Fix once on the host:" >&2
    echo "  docker run --rm -u root --entrypoint chown -v $vol:$d learnos-sandbox:latest -R agent:agent $d" >&2
    exit 98
  fi
done

# Sanity: make sure we are running OpenCode V2 (opencode.json is V2 format).
if command -v opencode >/dev/null 2>&1; then
  v="$(opencode --version 2>/dev/null || true)"
  case "$v" in
    *" 1."*|1.*) echo "error: OpenCode V1 detected ($v); this repo's opencode.json is V2. Rebuild the image." >&2; exit 1 ;;
  esac
fi

exec bash -lc "$*"
