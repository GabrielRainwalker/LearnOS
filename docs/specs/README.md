# Specs — the contract between the planner (Claude) and the coder (OpenCode)

One file per unit of work, `S-xx.md`, small enough to land in one PR. A spec without named acceptance tests does not enter the queue. `QUEUE.md` holds the order and the status.

## Template

```markdown
# S-xx — <title>
status: pending | running | paused | review | done | blocked | superseded
deps: [S-yy]
auto-merge: true   # policy: merge into develop automatically after gates + CI; set false to stop at review

## Goal
One sentence.

## Files touched
- src/… (new|edit)

## Public interface
Signatures the rest of the system will call. Keep them stable.

## Acceptance tests
- tests/…/<file>.test.ts — `it("…")` names. The coder writes them first.

## Non-goals
What NOT to do, even if tempting.

## Notes
Pointers to docs/architecture sections, Pi API docs, V1 behaviour to preserve.
```

## Status flow

`pending` → `running` → `done` (merged into develop after required CI). Stops: `paused` (automatic recovery exhausted — the next run resumes by itself), `review` (PR open; needs a human merge: infra/permission change or auto-merge off), `blocked` (assisted recovery exhausted or a human-category failure; reason in `.opencode/state/logs/S-xx-blocked.txt`). Setting `blocked`/`review` back to `pending` resumes from the saved phase with fresh retry budgets; `npm run queue -- clean S-xx` restarts from scratch. `superseded` = replaced by another spec (named in its `status:` line); never run again.

## Delivery contract (checked by the scheduler)

After the gate passes, the scheduler compares the delivery with this file before the reviewer runs: every path marked `(new…)` under **Files touched** must exist, at least one listed path must change, and every `it("…")` named under **Acceptance tests** must be declared in `tests/` and must not fail. A mismatch goes back to the coder as feedback. `npm run queue -- audit [--run-tests]` runs the same check over every spec in the queue.

## Test sentinels (secrets scan)
CI runs gitleaks on every PR. A test constant whose **name** contains any gitleaks keyword (`key`, `api`, `auth`, `access`, `credential`, `creds`, `secret`, `token`, `passwd`, `password`) is flagged as a leak even when the value is fake (S-103, S-123). Name sentinels after their meaning (`SENTINEL_ANSWER`, `SENTINELA_FICTICIA`) — S-131 showed that even `CREDENTIAL` trips the rule and keep the values readable, not random-looking.
