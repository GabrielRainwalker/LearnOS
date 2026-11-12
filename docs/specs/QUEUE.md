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
| S-10 | Tooling: Biome, fast-check property tests, lockfile, CI steps | blocked | — | true |
| S-11 | Persist `currentItem` in the SQLite LearnerStore | done | S-02, S-03 | true |
| S-12 | Re-land S-10 tooling: Biome, fast-check property tests, CI steps | running | — | true |
| S-13 | Runtime (Pi) tests actually run: fix stale `/study` binding + CI job | pending | S-12 | true |

Done: M0 scaffold (core types, policy, controller, crystallography pack, ponder fixture) — on branch `v2/pi`.

S-10 is `blocked`, not done: only its lockfile reached develop (integrator stash was never restored); S-12 re-lands it. S-01 and S-09 acceptance (the four skipped runtime tests) has no passing evidence on develop until S-13 is green.
