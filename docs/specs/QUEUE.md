# Spec queue

| id | title | status | deps | auto-merge |
|---|---|---|---|---|
| S-01 | Extension loads in Pi and smoke test passes | done | — | false |
| S-02 | Core: `vary` items and `select_model` sets from the pack | done | — | true |
| S-03 | SQLite LearnerStore (node:sqlite) + data dir resolution | done | — | true |
| S-04 | Evidence store + `source_read` tool + context stripping | done | S-03 | true |
| S-05 | Exercise catalog and `/study` target authoring | done | S-02, S-03 | true |
| S-06 | Arithmetic pack (integer addition, V1 UAT) + derived practice | done | S-05 | true |
| S-07 | Schedule + `/retrieve` sessions (three retrievals → archived) | done | S-03 | true |
| S-08 | `/contest`: reviews of verification/diagnosis with history | done | S-03 | true |
| S-09 | Runtime layer test: Pi SDK + stub model saying "marco como fluente" | done | S-01, S-03 | true |
| S-10 | Tooling: Biome, fast-check property tests, lockfile, CI steps | superseded | — | true |
| S-11 | Persist `currentItem` in the SQLite LearnerStore | done | S-02, S-03 | true |
| S-12 | Re-land S-10 tooling: Biome, fast-check property tests, CI steps | done | — | true |
| S-13 | Runtime (Pi) tests actually run: fix stale `/study` binding + CI job | done | S-12 | true |
| S-14 | Persist taint, retrieval sitting, attempt phase and item (migration 3) | done | S-13 | true |
| S-15 | Invariant 4 hardened: no expected value or hidden cue before a reveal | done | S-14 | true |
| S-16 | Only a real production is an attempt; reveal needs two real attempts | done | S-15 | true |
| S-17 | Schedule reachable from the product + `/resume` after a restart | done | S-16 | true |
| S-18 | Contest decisions faithful to the attempt + `/contest-decide` | done | S-17 | true |
| S-19 | Catalog: hidden cues for Bragg targets + lineage for derived practices | done | S-15 | true |
| S-20 | Runtime evidence: source stripping, tool veto, attempt capture, `/resume` | done | S-17 | true |
| S-21 | A retrieval sitting verifies exactly the item it asks (audit B-01) | done | S-18 | true |
| S-22 | Accepted strong hint taints the item at once (audit B-02) | done | S-21 | true |
| S-23 | `adoptReviewedState` accepts only what a contest can change (audit B-03) | done | S-22 | true |
| S-32 | Hidden source: tool allow-list + invariant 4 in Pi (audit B-07, §6) | done | S-23 | true |
| S-33 | A contest judges the exposure recorded at production; `reveal` counts only the current sitting (audit C-01, C-02) | done | S-32 | true |
| S-34 | The varied item's public parameters reach the learner and the tutor (UAT survey) | done | S-33 | true |
| S-35 | Extension commands never shadow or get shadowed by Pi built-ins (`/resume` → `/study-resume`) | done | S-34 | true |
| S-36 | Deterministic UAT runner (`uat:auto`, `uat:report`) | done | S-35 | false |
| S-37 | Optional live UAT with GLM-5.3 Flash (`uat:live`) | done | S-36 | false |
| S-38 | `uat:live` diagnostics: provider errors, breaker, token visibility, OpenCode Go endpoint (infra PR #40) | done | S-37 | false |
| S-39 | An item corrected after a failed attempt fills no new slot until `vary` (live L1a) | done | S-38 | true |
| S-40 | `uat:live` evidence keeps the SQLite snapshots; slot checks judge the attempt that filled the slot | done | S-39 | false |
| S-41 | `advance` only from `Gate`, and never for a `fluente` target with unfilled slots (live L1a) | done | S-40 | true |
| S-42 | `uat:live` follows the tutor's path: adaptive nudges and accepted actions in the evidence | done | S-41 | false |
| S-43 | A spent item cannot be retried; `retry` carries no hint level; tutor skill closes the loop (live L1a run 3) | done | S-42 | true |
| S-44 | The tutor sees the next item before it varies, and a `vary` instruction cannot state another item (live L1a run 4) | done | S-43 | true |
| S-45 | `uat:live` path note wording and the bound item's parameters in the evidence | done | S-44 | false |
| S-46 | One item, one piece of evidence; the tutor closes the cycle when nothing more can be credited (live L1a run 5) | done | S-45 | true |
| S-47 | No `vary`/`select_model` when the slot it could fill is already filled (live L1a run 6) | done | S-46 | true |
| S-48 | The leak check sees through worked arithmetic and narrow intervals (live L1a run 7) | done | S-47 | true |
| S-49 | `uat:live --model` for the production tutor, and transcript labels a reviewer cannot misread | done | S-48 | false |
| S-50 | A `retry` or `hint` instruction cannot state another item than the one the learner will answer (live L1b run 1) | done | S-49 | true |
| S-51 | `/retrieve` shows the question without starting a model run (live L2 run 1) | done | S-50 | false |
| S-52 | Hidden-cue matching ignores spacing and notation; the source formulas cannot ride along a `vary` (live L2 run 2) | pending | S-51 | true |

Post-regularization audit 2026-11-14 (B-01…B-10): S-21 → S-22 → S-23, serial because all three edit `src/core/controller.ts`. They close the Alto findings B-01 and B-02 and the Médio B-03. B-04 (agent killed by OOM billed as a coder round) and B-05 (squash title) are fixed in the scheduler/shipper (infra PR, human merge). B-07 (tool allow-list) and the runtime test of invariant 4 are product code: S-32, after S-23. The V2.1 backlog starts at S-24 and is written to depend on S-32 as well.

Follow-up audit 2026-11-14 (night): S-21/S-22/S-23/S-32 verified, no Critical/High open. S-33 closes the two Médio findings C-01 (taint recorded on the attempt, migration 4) and C-02 (`reveal` counts the current sitting); optional before the UAT, serial after S-32 because it edits `src/core/controller.ts`.

UAT automation (2026-11-14): S-34 and S-35 fix two defects found by the coverage survey (varied item never shown; `/resume` collides with Pi's built-in), serial because both edit `extensions/learning-os/index.ts`. S-36 adds the deterministic runner over `tests/runtime` + new `tests/uat` scenarios; S-37 the optional live run with GLM-5.3 Flash. Both are `auto-merge: false` (scripts/). Wiring `uat:auto` into CI is a separate infra PR by the planner after S-36. Neither runner approves the human UAT.

Done: M0 scaffold (core types, policy, controller, crystallography pack, ponder fixture) — on branch `v2/pi`.

Regularization order (audit 2026-11-11, `LEARN_OS/Learning_OS_v2_Auditoria_2026-11-11.md`, plan R0–R11): PR #13 (complete lockfile) and PR #14 (pipeline fixes) are merged by a human before any spec runs. S-12 (Biome reformat) runs first and is merged by a human before any other spec runs, so every later spec is written on formatted code (its first PR, #16, was built before #13/#14 and was closed; restart with `npm run queue -- clean S-12`). Then S-13 → S-14 → S-15 → S-16 → S-17 → S-18, with S-19 after S-15 and S-20 after S-17 in parallel. The chain is serial on purpose: S-14…S-18 all edit `src/core/controller.ts`. S-14 owns the only migration of the batch (version 3).

S-10 is `superseded`: only its lockfile reached develop (integrator stash was never restored); S-12 re-lands it. S-01 and S-09 acceptance (the four skipped runtime tests) has no passing evidence on develop until S-13 is green.
