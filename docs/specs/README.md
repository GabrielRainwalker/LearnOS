# Specs — the contract between the planner (Claude) and the coder (OpenCode)

One file per unit of work, `S-xx.md`, small enough to land in one PR. A spec without named acceptance tests does not enter the queue. `QUEUE.md` holds the order and the status.

## Template

```markdown
# S-xx — <title>
status: pending | running | review | done | blocked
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

`pending` → `running` → `done` (merged into develop after required CI). Stops: `paused` (automatic recovery exhausted — the next run resumes by itself), `review` (PR open; needs a human merge: infra/permission change or auto-merge off), `blocked` (assisted recovery exhausted or a human-category failure; reason in `.opencode/state/logs/S-xx-blocked.txt`). Setting `blocked`/`review` back to `pending` resumes from the saved phase; `npm run queue -- clean S-xx` restarts from scratch.
