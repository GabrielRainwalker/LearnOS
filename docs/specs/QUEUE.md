# Spec queue

| id | title | status | deps | auto-merge |
|---|---|---|---|---|
| S-01 | Extension loads in Pi and smoke test passes | done | — | false |
| S-02 | Core: `vary` items and `select_model` sets from the pack | review | — | true |
| S-03 | SQLite LearnerStore (node:sqlite) + data dir resolution | review | — | true |
| S-04 | Evidence store + `source_read` tool + context stripping | pending | S-03 | true |
| S-05 | Exercise catalog and `/study` target authoring | pending | S-02, S-03 | true |
| S-06 | Arithmetic pack (integer addition, V1 UAT) + derived practice | pending | S-05 | true |
| S-07 | Schedule + `/retrieve` sessions (three retrievals → archived) | pending | S-03 | true |
| S-08 | `/contest`: reviews of verification/diagnosis with history | pending | S-03 | true |
| S-09 | Runtime layer test: Pi SDK + stub model saying "marco como fluente" | pending | S-01, S-03 | true |
| S-10 | Tooling: Biome, fast-check property tests, lockfile, CI steps | blocked | — | true |
| S-11 | Persist `currentItem` in the SQLite LearnerStore | pending | S-02, S-03 | true |

Done: M0 scaffold (core types, policy, controller, crystallography pack, ponder fixture) — on branch `v2/pi`.
