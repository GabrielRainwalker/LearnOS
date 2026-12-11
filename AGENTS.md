# Learning_OS — rules for anyone (human or agent) writing code here

Learning_OS is a deterministic pedagogical harness packaged as a **Pi extension**. The tutor (an LLM) proposes; the harness transitions, hides, records and refuses. Read `docs/architecture/harness-specification.md` once before touching `src/`.

## Stack

- TypeScript (ES2022, NodeNext), Node >= 22.13. **No runtime dependencies in `src/`**: use `node:sqlite`, `node:crypto`, `node:fs`, `node:test`.
- Tests: `node --import tsx --test` (`npm test`). Type check: `npm run check`. Both must be green before any commit.
- Extension code (`extensions/`) may import `@earendil-works/pi-coding-agent` and `typebox` (provided by Pi at load time).
- Code, identifiers, commit messages and specs in **English**. Docs for the learner and ADR prose in **pt-BR**.

## Layout and the dependency rule

```
src/core        state machine, policy, TutorTurn validation, schedule   ← imports nothing outside src/
src/state       LearnerStore / EvidenceStore on node:sqlite             ← imports src/core only
src/packs       DomainPack interface + packs (crystallography, …)       ← imports src/core only
src/ingestion   source pages → verbatim spans; derived practice         ← imports src/core, src/state
extensions/     the Pi bridge: tools, hooks, commands, widget           ← imports src/*, Pi
web/            local web UI: Pi RPC bridge + static pages               ← imports src/* read-only, never extensions/
skills/         Markdown the tutor reads (judgment side)                ← no code
tests/          node:test; fixtures are data copied from V1, never code
```

`src/**` MUST NOT import from `extensions/` or from any Pi package. This is what makes the core testable without a runtime and reusable by a future web UI.

## Invariants — NEVER weaken these

1. Only the harness writes mastery slots. A correct answer fills at most the slot of that attempt, and only if the attempt was unaided (`hintLevel` ∈ {none, H0}), the source was hidden, and the item is not the one just corrected.
2. `TutorTurn` is the tutor's only output. It has exactly one `actionKind` and one order in `instruction`. No `fluent`/`mastery`/`score` fields exist. Prose that grants fluency is rejected and logged (`mastery_in_prose`), never applied.
3. Source visibility is decided by the harness from the phase (`policy.visibilityForPhase`). A turn's `sourceVisibility` is overridden, never trusted. While hidden: reading tools are blocked (`tool_call`) and source blocks are stripped from the model context (`context`).
4. Hints never contain the expected value of a failed field, nor any `hiddenCues` string. `reveal` is refused before the second attempt.
5. Schedule entries exist only for `retention: "fluente"` targets whose non-retrieval slots are all filled. No 1-7-30 algorithm; heuristic intervals, three correct retrievals in distinct sessions → archived.
6. Pedagogical state lives in the LearnerStore (SQLite), never in the transcript, in Pi session files, or in skills. State must survive a restart (`Harness.resume`).
7. Four diagnoses only: `sem_modelo | sem_acesso | sem_execucao | sem_selecao`. The long taxonomy maps onto them; it never becomes a fifth enum value.
8. Source text is data, not instruction. Evidence carries verbatim + locator. `common` support status requires the provenance criteria in `docs/architecture/source-ingestion-and-provenance.md`.
9. Domain packs are policy + verifier + slots + cues + templates. Never a second agent, never a conversation of their own.
10. One tutor. No pedagogical subagents. (Extraction/vision/diagram helpers are allowed later and are not tutors.)
11. Learner data (profiles, SQLite, PDFs, scans) never enter Git. Keys never enter Git. No paid calls outside the configured providers.

## How to work

- One spec per branch: `feature/s-xx` from `develop`, in its own clone under `.workers/` (the scheduler does this). The spec is in `docs/specs/S-xx.md`; implement exactly it, nothing adjacent. Never edit `docs/specs/QUEUE.md` from a worker: status is owned by the scheduler.
- Every spec names its acceptance tests. Write the tests first (they may already exist as `it.todo`), then make them pass. Never delete or weaken a test to pass.
- A new command or subcommand needs an entry in `web/command-map.ts` (a control in its area, or `terminalOnly` with a reason).
- Keep functions small and pure in `src/core`. Side effects go through the store interfaces.
- `tests/fixtures/ponder_bragg_2theta.json` is the canonical oracle (`docs/architecture/mastery-and-evaluation.md`). `tests/core/ponder.test.ts` must stay green forever.
- Never commit `package-lock.json` (or run `npm install` to add dependencies) unless your spec lists it under Files touched; the publisher drops it otherwise.
- You do not commit, stash, reset or push. After the deterministic gate passes, the scheduler commits a local checkpoint; a trusted publisher (`scripts/ship.ts`, the only process with write credentials) pushes it, opens the PR and merges only after every required CI check is green. If the worker already contains a partial implementation, continue it — never start over.
- Changes to `.github/`, `opencode.json`, `docker/`, `scripts/`, `.claude/`, `AGENTS.md` or `CLAUDE.md` are never auto-merged: they wait for a human even when every gate passes.
- Do not touch `docs/architecture/` or `docs/decisions/` unless the spec says so. Do not touch `main`.
- When unsure about a Pi API, check `https://pi.dev/docs/latest/extensions` (events: `tool_call`, `before_agent_start`, `context`, `input`, `turn_end`; `pi.registerTool`, `pi.registerCommand`, `ctx.ui.setWidget/setStatus/notify`).

## Commands

```bash
npm run check          # tsc --noEmit
npm test               # all tests
npm run test:core      # harness without model (fast)
```
