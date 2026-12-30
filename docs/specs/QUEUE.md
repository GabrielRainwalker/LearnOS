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
| S-52 | Hidden-cue matching ignores spacing and notation; the source formulas cannot ride along a `vary` (live L2 run 2) | done | S-51 | true |
| S-53 | Conflict-aware dispatch and `queue plan` | done | — | false |
| S-54 | Split the extension bridge into modules (behaviour-preserving) | done | — | true |
| S-55 | Migrations as files; one runner for the learner and the evidence databases | done | — | true |
| S-56 | Backup, verified restore, and an automatic backup before any migration | done | S-54, S-55 | true |
| S-57 | Profiles: one data directory per learner; `/profile` switches without restart | done | S-56 | false |
| S-58 | Notebook: `/note` writes Markdown under the profile | done | S-57 | true |
| S-59 | PDF import: verbatim blocks with page locators, hash and edition | done | S-54, S-55 | true |
| S-60 | Figure assets with exactly one ADR-009 class | done | S-59 | true |
| S-61 | `/figure` opens the original only while the source is visible; `/library` lists figures | done | S-60, S-57 | true |
| S-62 | Disciplines, target dependencies and courses in the catalog; a per-profile catalog overlay | done | S-55 | true |
| S-63 | `/next` follows the chosen course; `/study` lists targets by discipline | done | S-62, S-57, S-64 | true |
| S-64 | Explicit stop criterion: the objective is met, the widget says so | done | S-54 | true |
| S-65 | V2.1 in `uat:auto`: scenario manifest, an end-to-end study day, human item H5 | done | S-58, S-61, S-63, S-64 | false |
| S-66 | A merged spec is never run again: done is recorded before the state is dropped | done | — | false |
| S-67 | The tutor knows the target's sources: `study_status.sources` and a `source_outline` tool | done | — | true |
| S-68 | The `context` hook hides by kind: `details.learningOsHidden` | done | — | true |
| S-69 | Transversal skills and typed relations in the catalog | done | — | true |
| S-70 | Recurring errors per skill, as a revisable hypothesis; `/progress` | done | S-69, S-67 | true |
| S-71 | `/map`: the prerequisite tree of a course or discipline, in text | done | S-69 | true |
| S-72 | Confirmed gap and pedagogical block, with free exploration everywhere else | done | S-70, S-71 | true |
| S-73 | Remediation: a derived microlesson and a closed retest that closes the gap | done | S-72 | true |
| S-74 | An upheld contest re-evaluates the gap and the block, without erasing history | done | S-72 | true |
| S-75 | V2.2 in `uat:auto`: scenarios 10.x–12.x and human item H6 | done | S-68, S-71, S-73, S-74 | false |
| S-76 | `src/core` imports nothing outside itself | done | — | true |
| S-77 | A closed gap reopens only on fresh evidence | done | — | true |
| S-78 | Cost ledger: every model call recorded per profile, session and day | done | — | true |
| S-79 | Derivation pack: reconstructing a deduction step by step | done | — | true |
| S-80 | Budget: per-session and per-month limits; a call that would exceed is refused before it starts | done | S-78 | true |
| S-81 | `uat:bakeoff`: the same live scenarios across several models, one report, no winner chosen | done | — | false |
| S-82 | `/explore`: free conversation, never inside a closed attempt | done | — | true |
| S-83 | Per-phase routing chosen by the learner: phase → model and thinking | done | S-80, S-81 | true |
| S-84 | Import classification as proposals: an extraction helper proposes targets; nothing is approved automatically | done | S-80 | true |
| S-85 | `/library review`: the learner approves, edits or rejects each proposal; approved ones become profile catalog | done | S-84 | true |
| S-86 | V2.3 in `uat:auto`: scenarios 13.x–15.x and human item H7 | done | S-76, S-77, S-79, S-82, S-83, S-85 | false |
| S-117 | Registration order expectations split per lane, so parallel specs stop editing one test file | done | — | true |
| S-87 | Synthesis versions in the evidence store | done | — | true |
| S-88 | `/synthesize <targetId>`: a helper drafts a multi-source synthesis from the target's sources | done | S-87, S-117 | true |
| S-89 | `/approve-synthesis`: the learner reviews and approves or rejects a whole version | done | S-88, S-117 | true |
| S-90 | Reading an approved synthesis: hidden with the source, exposure recorded per version | done | S-89, S-91, S-117 | true |
| S-91 | Scan attachments stored in the profile | done | — | true |
| S-92 | `/scan` in a closed attempt: a vision helper transcribes only the image; only confirmed text becomes the attempt | done | S-91, S-117 | true |
| S-93 | V2.3.1 in `uat:auto`: scenarios 16.x–17.x and human item H8 | done | S-90, S-92 | false |
| S-94 | Profile routine: study days, time slots and breaks; a one-day exception | done | S-90, S-117 | true |
| S-95 | Calendar sync plan: a pure, idempotent diff between schedule and calendar | done | — | true |
| S-96 | Google Calendar mirror: `calendar:connect` once, `calendar:sync` any time | done | S-94, S-95 | false |
| S-97 | Coverage gaps: what the catalog asks for that the corpus does not support | done | S-117 | true |
| S-98 | `language.en` pack: vocabulary and reading with deterministic verifiers | done | — | true |
| S-99 | Writing rubric: formative feedback judged by a helper, never a slot | done | S-98, S-117 | true |
| S-100 | `video_segment` evidence: link, interval and provenance; nothing downloaded | done | S-87, S-117 | true |
| S-101 | V2.4 in `uat:auto`: scenarios 18.x and human item H9 | done | S-93, S-96, S-97, S-99, S-100 | false |
| S-102 | `SessionMode`: study, diagnostic training and exam simulation in the harness policy | done | S-94 | true |
| S-103 | Question banks and exam notices: the official key stored apart; AI-generated questions marked and separate | done | S-100, S-117 | true |
| S-104 | `/exam`: a timed simulation from a bank; no help until submission; report afterwards | done | S-102, S-103, S-117 | true |
| S-105 | Discursive answers and essays: graded against the notice rubric; formative unless the rubric is official | done | S-99, S-103 | true |
| S-106 | Investigation (PBL): first solution recorded before any critique; four-state evaluation | done | S-102, S-117 | true |
| S-107 | The AI-predicted solution never reaches the evaluating turn | done | S-106, S-117 | true |
| S-108 | Portfolio and reasoning profile: counts of observed habits, nothing more | done | S-106, S-117 | true |
| S-109 | V2.5 in `uat:auto`: scenarios 19.x and human item H10 | done | S-101, S-104, S-105, S-107, S-108 | false |
| S-110 | Local web server: `127.0.0.1` only, a session token, and a bridge to Pi in RPC mode | done | S-109 | false |
| S-111 | Web conversation and widget: messages, input, slash commands and the harness state | done | S-110 | true |
| S-112 | Web menu and areas: disciplines, courses, library and progress | done | S-111 | true |
| S-113 | Web PDF page and figure viewer that obeys the harness; closure revokes | done | S-111 | true |
| S-114 | Visual map: the prerequisite tree as SVG | done | S-112 | true |
| S-115 | Scanner service (Windows, NAPS2 CLI): a scanned page enters the same `/scan` flow | done | S-111 | true |
| S-116 | Trilha W in `uat:auto`: scenarios 20.x ("no route bypasses the harness") and human item H11 | done | S-109, S-113, S-114, S-115 | false |
| S-118 | `npm run web` starts Pi on Windows | done | — | true |
| S-119 | Exam results are stored; `/exam history` and `/exam report <id>` | done | — | true |
| S-120 | `/progress` shows simulation performance per skill and per bank | done | S-119 | true |
| S-121 | An interrupted simulation resumes after a restart | done | S-119 | true |
| S-122 | `/exam` options: kind filter, tolerant letter answers, regrade, default helper model | done | S-121 | true |
| S-123 | Bank management: `/bank show`, `/bank remove`, `/bank import --replace` | done | — | true |
| S-124 | Figures in bank questions (stimulus figures, ADR-014) | done | S-122, S-123 | true |
| S-125 | Exam profiles (the edital) and `/exam --profile` | done | S-124 | true |
| S-126 | Bank builder 1: exam PDF pages → draft questions | done | S-122 | true |
| S-127 | Bank builder 2: `/bank build` (gabarito, padrão, skills) and `/concurso from-edital` | done | S-126, S-125 | true |
| S-128 | Bank builder 3: crop figures from the exam pages | done | S-127, S-124 | true |
| S-129 | `/bank generate`: new questions in the board's style, never copies | done | S-127 | true |
| S-130 | `npm run study` and a web server that always load the extension | done | — | false |
| S-131 | Web config backend: model catalog, default model, API keys in Pi's auth.json, optional features | done | S-130 | false |
| S-132 | Web Configuração area, model picker, provider errors in the chat | done | S-131 | true |
| S-133 | Web "Provas e concursos" area: Perfis, Bancos, Simulados, Desempenho | done | S-120, S-125, S-128, S-132 | true |
| S-134 | Simulation in the web: question card, options, figures, clock, submit, report | done | S-133, S-122 | true |
| S-136 | A book figure approved as stimulus may accompany a tutor question while the source is closed | done | S-124, S-127 | false |
| S-135 | UAT V3.1 in `uat:auto` and human item H12 | done | S-121, S-122, S-129, S-134, S-136 | false |
| S-137 | Chapters of a source: proposed from the table of contents, or set by hand | done | — | true |
| S-138 | Reading pack `reading.generic`: deterministic verifier over harness-held keys (ADR-016) | done | S-137 | true |
| S-139 | `/library items <fonte> --chapter n`: generate validated reading items and chapter targets | done | S-138 | true |
| S-140 | Study by chapter: `/study <fonte> --chapter n` and the `study.current` view | done | S-139 | true |
| S-141 | The terminal simulation clock ticks every second and warns at 15 and 5 minutes | done | — | true |
| S-142 | Web shell V3.2: the new side menu, three-column layout, design tokens and dark mode | done | S-140 | true |
| S-143 | Formulas rendered with KaTeX in the chat, the source viewer and the exam | done | S-142 | true |
| S-144 | Estudar area: three-column study screen and the Capítulos, Revisar and Investigar sub-tabs | done | S-143 | true |
| S-145 | End-of-activity screen: what was gained, what is scheduled, what to redo | done | S-144 | true |
| S-146 | Biblioteca: books with chapters, chapter split screen, discipline filter and library gaps | done | S-142 | true |
| S-147 | Início: today's plan, "Hoje é diferente" and `/hoje` | done | S-142 | true |
| S-148 | Configurações V3.2: Rotina, Dados e backups, Aparência, budget with restore default, Perfis | done | S-147 | true |
| S-149 | Primeiro uso guiado: model and key, routine, first source, first chapter | done | S-148 | true |
| S-150 | Caderno: the learner's notebook in the web, closed together with the source | done | S-144 | true |
| S-151 | Progresso sub-tabs (Tudo, Estudo, Concursos, Provas, Mapa), and the discipline filter in Percursos and Revisões | done | S-146 | true |
| S-152 | Exam rules with origin: question types, option counts, penalties, weights and eliminatory minimums | done | S-138 | true |
| S-153 | Concursos area: Visão geral with confirmed rules, Provas, Progresso, focus-mode simulation | done | S-154, S-151 | true |
| S-154 | Diagnostic training: `/exam --diagnostic` stops at the gap, diagnoses, remediates and retests | done | S-152 | true |
| S-155 | Source candidates: the AI finds or suggests sources, the learner approves each one | done | S-152 | true |
| S-156 | Concursos → Estudar: study by edital, with source search per knowledge object | done | S-155, S-153 | true |
| S-157 | Video on demand: an optional short video after an attempt, recorded as exposure | done | S-155, S-154, S-148, S-145 | true |
| S-158 | Idiomas area: languages, today's session, vocabulary, and Escuta with a hidden transcript | done | S-155, S-142 | true |
| S-159 | Português: interpretation of real texts, critical reading and weekly writing by rubric | done | S-158 | true |
| S-160 | Aprofundar: comparative synthesis for mastered subjects, with books and papers | done | S-155, S-151 | true |
| S-161 | UAT V3.2 in `uat:auto` and human item H13 | done | S-141, S-145, S-149, S-150, S-156, S-157, S-159, S-160 | false |
| S-162 | Web search through the Moonshot Formula API, with every link checked before it becomes a candidate | done | — | true |
| S-163 | Change clock on both databases: every write advances a counter | done | — | true |
| S-164 | `/sync export`, `/sync import` and `/sync status`: move the progress between two computers without merging | done | S-163 | true |
| S-165 | Synced folder: a "newer progress" notice on Início and a Dois computadores section in Configurações | done | S-164, S-149 | true |
| S-166 | Edital → concurso: a draft profile with quoted objects, rules proposed in the same pass, reviewed before it exists | done | — | true |
| S-167 | Reminders: an .ics calendar file, opening notices in the terminal, and browser notifications while the site is open | done | — | true |
| S-168 | Pace in the simulation: live pace warning, and a report of where the time went | done | — | true |
| S-169 | Concept map with relations: the AI suggests, the learner validates, and only validated prerequisites count | done | S-163 | true |
| S-170 | Editable notebook in the web, and chemistry (mhchem) in KaTeX | done | — | true |
| S-171 | Spanish: pack `language.es` in the same format as English | done | — | true |
| S-172 | UAT V3.3 in `uat:auto` and human item H14 | done | S-162, S-165, S-166, S-167, S-168, S-169, S-170, S-171 | false |
| S-173 | Hotfix: the site does not open because static module imports carry no session token | done | — | true |
| S-174 | A saved API key works right away, and legacy databases without `settings` stay covered by a test | done | — | true |
| S-175 | Command list in the web: typing `/` shows the available commands | done | S-173 | true |
| S-176 | Visual fidelity: the web looks like the approved design (components, forms, every area) | done | S-175, S-174 | false |
| S-177 | Schema repair on open: old databases get every missing table, column, index and trigger | done | S-174 | true |
| S-178 | Web tests use real DOM semantics, so read-only properties and the module graph fail in CI as in the browser | done | S-177 | true |
| S-179 | Pre-run fixes: command results visible in the chat, config.sync view, Poppler check, one row per provider, Início as designed | done | S-178 | false |
| S-180 | Dialogs in the web: confirm, select, input and editor from commands get an answer | done | — | true |
| S-181 | Helper model calls: progress, a time limit and cancel; the learner's own commands shown in the chat | done | S-180 | true |
| S-182 | Reading items that survive real books: format-aware solver check, tolerant quotes, known model cost | done | S-181 | true |
| S-183 | Pre-run round 3: time limit per kind of call, and a chapter that reports why it has no target yet | done | S-182 | true |
| S-184 | First full study cycle in the web: show the item, keep the source closed in the transcript, hide internals, never lose a cost record | done | S-183 | false |
| S-185 | Study cycle polish: whole tutor text, no duplicate echo, learner-facing notices, quotes that survive the PDF | done | S-184 | true |
| S-186 | Diagnostic training and exam rules in the web: visible question, diagnosis buttons, remediation that finds the gap, rules on screen, text without eaten underscores | done | S-185 | false |
| S-187 | Design pass 2: each control only where it is needed, a model picker instead of a long list, no words run together, honest context column | done | S-186 | false |
| S-188 | Clean text from real PDFs: margin notes out of the body, hyphenation joined, control characters removed | done | — | true |
| S-189 | The local gate catches what only CI caught: APIs above ES2022 and the extension type check without Pi | done | — | true |
| S-190 | Diagnostic training never dead-ends: remediation for skills without a catalog target, a way to the retest always on screen | done | S-187 | true |
| S-191 | Fidelity to the approved design: real fonts, light by default, the design's sizes, plain-language side panel, no internal ids | done | S-190 | false |
| S-192 | Small fidelity leftovers, and an official way to send review notes back to the coder | done | S-191 | false |
| S-193 | The suite passes on Windows: portable test helpers, and two real Windows bugs (URLs with & and early 405 replies) | done | — | true |
| S-194 | Dialogs float over the page (chapter picker with checkboxes); training and exams run under Concursos; no duplicate question; figure-dependent questions | done | S-193 | false |
| S-195 | A failed model call says why; the web shows generation progress and refuses double runs (stopReason error/length/empty), long chapters in page windows, unpriced cost shown as unknown | done | S-193 | false |
| S-196 | The question as it looks in the source: page crops for bank questions, visual questions shown as the crop, reading items cite figures | done | S-194 | false |
| S-197 | Command map: every command has a place in the web (or terminalOnly with a reason); the palette shows name and area | done | S-196 | false |
| S-198 | Biblioteca without commands: generic upload to the data inbox, drop a PDF or images to import, a menu per source | done | S-197 | false |
| S-199 | Provas without commands: import an exam by dropping it, build the bank with a cost confirm, profiles by name | done | S-198 | false |
| S-200 | Aprofundar, Progresso, Percursos and Idiomas without commands | done | S-197 | false |
| S-201 | Revisões and Configurações without commands: reminders, backup, sync, budget | done | S-200 | false |
| S-202 | Open without a terminal: desktop shortcut, tray icon, one instance, shutdown from the web | done | S-193 | false |
| S-203 | UAT V3.4: section 24 and H15 | done | S-198, S-199, S-200, S-201, S-202 | false |
| S-204 | promptFigure gets its own column in reading_items (replaces the S-196 encoding inside origin) | done | S-203 | true |
| S-205 | uat:auto, uat:live and uat:bakeoff find Pi on Windows (no bare npm spawn) | done | — | false |
| S-206 | The pending default model is applied reliably after a key restart (flaky key-restart test; header showed another model) | done | — | false |
| S-207 | The chosen model sticks (always saved as default), unpriced model confirmed, header in plain words, one file picker | done | — | false |
| S-208 | Concursos › Estudar opens (concursos.estudar was never wired); every view the client requests exists | done | — | false |
| S-209 | Biblioteca as a bookshelf, one page per material (tabs, folded front/back matter, title fallback) | done | S-203 | false |
| S-210 | The material's history: sessions, attempts and errors of this material only | done | S-209 | false |
| S-211 | Estudar by material: continue where you left off, one conversation per material | done | S-210 | false |
| S-212 | Padrões que se repetem: the only view that crosses materials | done | S-209 | false |
| S-213 | UAT V3.5: two books and a concurso on the same day, without mixing | done | S-211, S-212 | false |
| S-214 | pipeline simulator L10 is stable on the CI runner (state read races the kill) | done | — | false |
| S-215 | A broken models.json is shown with line/column (Pi ignores it silently); missing provider reported | done | — | false |
| S-216 | Bookshelf polish: compact cards, one chapter number, sentence-case titles, gaps folded | done | S-210 | false |
| S-217 | The site notices stale code after git pull and restarts through the launcher (exit 75) | done | — | false |
| S-218 | "Iniciar com o Windows" shows a check mark and a balloon; a Windows start stays in the tray without opening the browser | done | — | false |
| S-219 | Plain words in Progresso: diagnosis labels and comma money (re-scoped 2026-12-14) | done | — | false |
| S-220 | Split the web client: app.js becomes an entry point, shell modules, per-area CSS, design-rule test helper | done | — | false |
| S-221 | Split the web server: route modules, view registry, command map per area, learner filter | done | — | false |
| S-222 | The shell: one-line header, no empty banner, side column useful or hidden, design rules written down | done | S-220, S-253 | false |
| S-224 | Início: one clear next step, a real week, a routine invitation, no demo content | done | S-220, S-221, S-222, S-253 | false |
| S-225 | Revisões: titles and dates people read, clear actions, no demo content | done | S-220, S-221, S-222, S-253 | false |
| S-226 | Percursos: course cards with progress and the next step | done | S-220, S-221, S-222, S-253 | false |
| S-227 | Aprofundar: plain words for what unlocks a subject, no front-matter subjects | done | S-220, S-221, S-222, S-253 | false |
| S-228 | Configurações: sections with sub-navigation, real model prices, Sobre | done | S-220, S-221, S-222, S-253 | false |
| S-229 | Concursos: one selector, a Treinar tab, banks and profiles in their own tab | done | S-220, S-221, S-222, S-253 | false |
| S-230 | Idiomas without file paths; Caderno explains itself when closed | done | S-220, S-221, S-222, S-253 | false |
| S-231 | A session idle for 12 h is suspended; resuming a closed attempt taints the item | done | — | false |
| S-232 | One Pi conversation per material (RPC new_session) | done | S-220, S-221 | false |
| S-233 | Clean up front-matter chapters that already have questions (/library chapters --prune) | done | S-221 | false |
| S-234 | CI: Windows job required, clock test deterministic, version 3.6.0-dev, remove the S-204 placeholder migration | done | — | false |
| S-235 | UAT V3.6: section 26 and H17 | done | S-222, S-224, S-225, S-226, S-227, S-228, S-229, S-230, S-231, S-232, S-233, S-219, S-234 | false |
| S-236 | Voice foundation: notice helpers, action/detail lines in the web, copy lint with per-group allowlists | done | S-222 | false |
| S-237 | Plain pt-BR in adaptive commands (exams, map, investigation, budget) | done | S-236, S-234 | true |
| S-238 | Plain pt-BR in source commands (library, concursos, banks, synthesis, deepen) | done | S-236, S-233, S-242, S-247 | true |
| S-239 | Plain pt-BR in background jobs, hooks, widget and tutor tools | done | S-236, S-231, S-246, S-248 | true |
| S-240 | Plain pt-BR in study, data and course commands | done | S-236, S-244, S-250 | true |
| S-241 | Plain pt-BR in the web client and views (slot names, client errors) | done | S-236, S-219, S-224, S-225, S-226, S-227, S-228, S-229, S-230, S-232, S-233, S-243, S-245, S-247, S-248 | false |
| S-242 | Bookshelf covers: page 1 through a cover route, simple cover on failure or by choice | done | S-221, S-233 | false |
| S-243 | Where Estudar opens (session, today's study, last material); Início routes reviews to Revisões | done | S-224, S-225, S-232, S-242 | false |
| S-244 | Reading blocks: automatic plan, per-learner plans, read → close → answer → read loop to the end of the book (ADR-022) | done | S-221, S-231, S-234 | false |
| S-245 | Estudar shows the reading block and its pages, then returns to reading after the questions | done | S-244, S-243, S-222, S-249 | false |
| S-246 | The tutor proposes reading blocks per learner (reading_plan); the harness validates | done | S-244 | false |
| S-247 | Preparar o livro: questions for every chapter after import, with page-span coverage | done | S-242 | false |
| S-248 | Selective retention: reading targets start as consultar; tutor picks ≤3 per chapter; learner confirms (ADR-023) | done | S-244, S-245, S-247 | false |
| S-249 | The chapter's pages actually appear while the source is open (renderSourceColumn was never wired) | done | S-222, S-231 | false |
| S-250 | Conversation without machinery: button commands as labels, hidden kickoff, plain provider errors, one poll per change | done | S-236, S-244 | false |
| S-251 | /hoje test pinned to a clock: no failure between 23:55 and midnight (Windows job becomes required) | done |  | true |
| S-252 | key-restart tests flaky on Windows (fake catalog answers early, or an unhandled set_model refusal) | done |  | true |
| S-253 | Editorial look (V3.7): Newsreader + Instrument Sans, warm paper, hairlines; tokens and components only | done | S-220 | false |
| S-254 | Queue status writes serialized: parallel workers no longer collide in the status clone | done |  | false |
| S-255 | The web client boots in a real DOM in CI (linkedom smoke) and DOM collections are never used as arrays | done |  | false |
| S-256 | Shell polish: one Contexto toggle, full subtitle, side column only with own content, not-found page, no raw command strip | done |  | false |
| S-257 | Shared controls: choice chips, listbox, status chip, overflow menu, action row, pt-BR formatters; discipline filter as chips | done |  | false |
| S-258 | Progresso: visual overview per material (chapter strip), chapter drill-down, six tabs | done | S-257 | false |
| S-259 | Concursos: index to choose from, detail per concurso with a trail, title once | done | S-257 | false |
| S-260 | Configurações 1/2: one section at a time, grouped model listbox, aligned key rows | done | S-257 | false |
| S-261 | Configurações 2/2: routine by rows, readable backups, budget and reminders laid out | done | S-260 | false |
| S-262 | Revisões: aligned review row, real Lembretes controls (HTMLCollection bug), discipline chips | done | S-255, S-257 | false |
| S-263 | Biblioteca and Caderno: menu off the cover, wrapping titles, real drop zone, plain words | done | S-257 | false |
| S-264 | Estudar and Início: aligned chooser, display names in the model notice, even action groups | done | S-257 | false |
| S-265 | Aprofundar, Idiomas and Percursos: sized buttons, plain words, chips, no floating disclosures | done | S-257 | false |
| S-266 | Polish scan: every area in a standards DOM shows no system names, raw counts or native selects | done | S-255, S-256, S-257, S-258, S-259, S-260, S-261, S-262, S-263, S-264, S-265 | false |
| S-267 | Routine rows keep every time range of a day (S-261 review: multi-slot days collapsed) | done | S-261 | false |
| S-268 | Shell in a real browser: header grows with its text, side column really collapses, switches styled | done |  | false |
| S-269 | Configurações in a real browser: short provider list, one-step model choice, no placeholder dashes | done |  | false |
| S-270 | Areas in a real browser: Concursos index layout, one card menu, discipline names, consistent counts | done |  | false |
| S-271 | Closing the browser closes Learning_OS (SSE idle exit), tray follows, Pi process tree killed on Windows | done | S-269 | false |
| S-272 | A resumed reading session is always bound to a block; the reader never shows the whole chapter (works without the tutor) | done |  | false |
| S-273 | Estudar with a material open fits the window; [hidden] really hides; side column says each thing once | done | S-272 | false |
| S-274 | A real browser in the pipeline: Playwright + Chromium in the sandbox image and CI, smoke test of every screen | done |  | false |
| S-275 | Layout checks in a real browser: nothing overlaps, overflows or shows when hidden | done | S-273, S-274 | false |
| S-276 | Leftovers seen in Chromium: Caderno repeats notes, glued buttons, wrong settings menu values | done | S-273 | false |
| S-277 | Reading gets the room: with a material open, the reader takes most of the window | done | S-273 | false |
| S-278 | Last layout leftovers: side column closes outside Estudar (S-273 regression), layout checks with no exceptions, Windows idle-exit wait | done | S-275, S-276, S-277 | false |
| S-279 | Study stream: a tutor message no longer turns the reading room off, and a message received while the material opens is kept | pending | S-277, S-278 | false |

V2.1 (2026-11-18, `docs/plans/learning-os-v2.1.md`): S-53…S-65 in five waves, written for parallel workers. Wave 0 (S-53, S-54, S-55) shares no file. S-54 gives each command its own module plus one registry per lane (`commands/{data,sources,course}/index.ts`), and S-55 turns migrations into files. Every file overlap left between V2.1 specs is between specs already chained by `deps`. Reserved migration numbers: learner 0005 = S-62; evidence 0002 = S-59, 0003 = S-60. S-59 needs infra PR #70 (Poppler in the sandbox image and CI) merged first. S-53, S-57 and S-65 are `auto-merge: false`. Suggested runs: wave 0 with `--workers 3`; merge S-53; then `--workers 4`.

Post-regularization audit 2026-11-14 (B-01…B-10): S-21 → S-22 → S-23, serial because all three edit `src/core/controller.ts`. They close the Alto findings B-01 and B-02 and the Médio B-03. B-04 (agent killed by OOM billed as a coder round) and B-05 (squash title) are fixed in the scheduler/shipper (infra PR, human merge). B-07 (tool allow-list) and the runtime test of invariant 4 are product code: S-32, after S-23. The V2.1 backlog starts at S-24 and is written to depend on S-32 as well.

Follow-up audit 2026-11-14 (night): S-21/S-22/S-23/S-32 verified, no Critical/High open. S-33 closes the two Médio findings C-01 (taint recorded on the attempt, migration 4) and C-02 (`reveal` counts the current sitting); optional before the UAT, serial after S-32 because it edits `src/core/controller.ts`.

UAT automation (2026-11-14): S-34 and S-35 fix two defects found by the coverage survey (varied item never shown; `/resume` collides with Pi's built-in), serial because both edit `extensions/learning-os/index.ts`. S-36 adds the deterministic runner over `tests/runtime` + new `tests/uat` scenarios; S-37 the optional live run with GLM-5.3 Flash. Both are `auto-merge: false` (scripts/). Wiring `uat:auto` into CI is a separate infra PR by the planner after S-36. Neither runner approves the human UAT.

Done: M0 scaffold (core types, policy, controller, crystallography pack, ponder fixture) — on branch `v2/pi`.

Regularization order (audit 2026-11-11, `LEARN_OS/Learning_OS_v2_Auditoria_2026-11-11.md`, plan R0–R11): PR #13 (complete lockfile) and PR #14 (pipeline fixes) are merged by a human before any spec runs. S-12 (Biome reformat) runs first and is merged by a human before any other spec runs, so every later spec is written on formatted code (its first PR, #16, was built before #13/#14 and was closed; restart with `npm run queue -- clean S-12`). Then S-13 → S-14 → S-15 → S-16 → S-17 → S-18, with S-19 after S-15 and S-20 after S-17 in parallel. The chain is serial on purpose: S-14…S-18 all edit `src/core/controller.ts`. S-14 owns the only migration of the batch (version 3).

S-10 is `superseded`: only its lockfile reached develop (integrator stash was never restored); S-12 re-lands it. S-01 and S-09 acceptance (the four skipped runtime tests) has no passing evidence on develop until S-13 is green.

V2.2 (2026-11-19, `docs/plans/learning-os-v2.2.md`): S-67…S-75 in five waves. Wave 0 (S-67, S-68, S-69) shares no file. The new command lane is `commands/adaptive/` (S-67). Reserved migrations: learner 0006 = S-72, 0007 = S-73. S-73 and S-74 both edit `extensions/learning-os/gaps-sync.ts`; S-53 serializes them. Only S-75 is `auto-merge: false`. Decisions D1–D3 are in the plan §6.

V2.3 (2026-11-20, `docs/plans/learning-os-v2.3.md`): S-76…S-86. Wave 0 holds S-76, S-77, S-78, S-79 and S-81. Reserved migrations: learner 0008 = S-78, 0009 = S-80; evidence 0004 = S-84. S-82 overlaps S-78, S-80 and S-83 in the extension; S-53 serializes them. S-81 and S-86 are `auto-merge: false`. Decisions E1–E4 are in the plan §5.

V2.3.1 (2026-11-22, `docs/plans/learning-os-v2.3.1.md`): S-87…S-93 in two lanes, synthesis (S-87→S-88→S-89→S-90) and scan (S-91→S-92), joined in S-93. Reserved migrations: evidence 0005 = S-87; learner 0010 = S-91, 0011 = S-90 (hence S-90 depends on S-91). Only S-93 is `auto-merge: false`. Decisions F1–F3 are in the plan §4.

V2.4, V2.5 and trilha W (2026-11-22, `docs/plans/learning-os-v2.4-v2.5-w.md`): S-94…S-116, plus S-117, which goes first and splits the pinned registration list per lane so command specs stop colliding on one test file. Reserved migrations: learner 0012 = S-94, 0013 = S-102, 0014 = S-106; evidence 0006 = S-100, 0007 = S-103. The `scenarios.ts` chain is S-93 → S-101 → S-109 → S-116. Trilha W starts after V2.5 (S-110 depends on S-109). Human merge: S-96, S-101, S-109, S-110, S-116.

V3.1 (2026-11-29, `docs/plans/learning-os-v3.1.md`): S-119…S-136, from the ENADE week. Lanes: simulations (S-119→S-122), banks (S-123→S-125), builder (S-126→S-129), models/keys (S-130→S-132), screens (S-133→S-134), then S-136 and the UAT S-135. Reserved migrations: learner 0015 = S-119; evidence 0008 = S-124, 0009 = S-125, 0010 = S-127, 0011 = S-136. ADR-014 (stimulus figures) and ADR-015 (keys in Pi's auth.json). Human merge: S-130, S-131, S-136, S-135. Wave 0 (S-119, S-123, S-130) shares no file.

V3.2 wave A (2026-11-30, `docs/plans/learning-os-v3.2.md`): S-137→S-138→S-139→S-140, the backend for studying a real book by chapter (ADR-016). Reserved migrations: evidence 0012 = S-137, 0013 = S-138. Wave B (redesigned web screens) is written after Gabriel approves the design canvas.

V3.2 wave B (2026-11-30, Gabriel approved the canvas; design copied to `docs/design/v3.2/`, ADR-017): S-142…S-161. S-142 goes first and splits `web/public/app.js` into `web/public/areas/*.js` and `web/views.ts` into `web/views/*.ts`, so screen specs stop colliding (as S-117 did for registrations). Lanes: study (S-143→S-144→S-145, S-150), library and progress (S-146→S-151), home and config (S-147→S-148→S-149), exams (S-152→S-154→S-153→S-156), outside material (S-155 → S-157, S-158→S-159, S-160), then the UAT S-161. Reserved migrations: evidence 0014 = S-152, 0015 = S-155, 0016 = S-158; learner 0016 = S-154, 0017 = S-157. Human merge: S-143 (adds `katex` to package.json) and S-161.

V3.3 (2026-12-02, scope chosen by Gabriel; plan `docs/plans/learning-os-v3.3.md`, ADR-018): S-162…S-172. Wave 0: S-162, S-163, S-166, S-167, S-168, S-170, S-171. Reserved migrations: learner 0018 and evidence 0017 = S-163 (change clock; every later table needs its triggers), evidence 0018 = S-169. Human merge: S-172.

V3.4 (2026-12-10, Gabriel: "sem comandos" and no terminal; plan `docs/plans/learning-os-v3.4.md`, ADR-019): S-197…S-203. S-197 (command map) first; S-198→S-199 share `web/server.ts`, S-200→S-201 share `app.js`; S-202 (launcher) runs in parallel after S-193. All stop in review: area specs are checked in the browser; S-197 touches AGENTS.md, S-202 adds `launcher/` and `scripts/`. No migrations reserved.

V3.5 (2026-12-11, Gabriel: "cada material no seu lugar"; plan `docs/plans/learning-os-v3.5.md`, ADR-020): S-209…S-213. Runs after V3.4 closes (S-203). S-209 first; S-210 → S-211; S-212 parallel to S-210 (both touch biblioteca.js — the scheduler serialises them by shared paths). All stop in review for a browser check.

V3.6 (2026-12-14, Gabriel: "analise melhorias no projeto e no UI, inclusive no design, specs paralelas"; plan `docs/plans/learning-os-v3.6.md`, ADR-021): S-219…S-235 (S-223 unused). Wave A (no deps, disjoint files): S-219, S-220, S-221, S-231, S-234. Wave B (after S-220/S-221, disjoint files): S-222, S-224…S-230, S-232, S-233. Wave C: S-235. Run with `--workers 5` to use the parallelism.

V3.6 copy pass (2026-12-14, Gabriel: "escrita muito crua, com mistura de comandos internos com texto"; guide `docs/design/v3.7/voz.md`): S-236 builds the notice helpers and a copy lint with one allowlist per group; S-237…S-240 rewrite the extension strings in parallel (disjoint file groups); S-241 rewrites the web strings after the V3.6 area specs. The S-235 UAT does not wait for them.

V3.6 additions (2026-12-14, Gabriel on the V3.7 canvas): S-242 (covers from page 1 with a simple fallback), S-243 (where Estudar opens; reviews go to Revisões), S-244 + S-245 (reading blocks, ADR-022). S-238 waits for S-242 and S-240 for S-244, because they share `library.ts` and `study.ts`.

Method pass (2026-12-14, Gabriel: "blocos pelo PDF, fechar leitura, perguntas, voltar a ler até acabar o livro; a IA define blocos e o que revisar; não quero um Anki"): ADR-022 revised (tutor-proposed blocks, validated; whole-book loop; questions at import) and ADR-023 (selective retention). S-244 → S-246; S-247 → S-248. Learner migrations reserved: 0020 = S-244, 0021 = S-248.

Browser test of the method (2026-12-14, Gabriel's machine, Callister ch. 1): the chapter pages never render (S-249); button commands, the tutor kickoff and a raw provider 429 fill the conversation (S-250); Biblioteca "Estudar" does not navigate (S-243 §5); reading waits for the model (S-244 §7); all-caps chapter titles keep 4-letter words in caps (S-242 §5). The Moonshot account had no balance, so no tutor turn ran.

V3.7 visual (2026-12-16, Gabriel approved the editorial canvas): S-253 sets the tokens and fonts; S-222 and the area specs S-224…S-230 follow the boards in `docs/design/v3.7/` and wait for S-253.

V3.8 polish (2026-12-21, Gabriel: "vamos deixar o site o mais polido possível" before the tutor test; plan `docs/plans/learning-os-v3.8.md`): S-256…S-266. Wave 1: S-256 and S-257 (disjoint). Wave 2 after S-257: S-258, S-259, S-260, S-262, S-263, S-264, S-265 touch disjoint files (S-262 also waits for S-255). S-261 follows S-260 (same `config.js`). S-266 closes. All stop in review for a browser check. No migrations.

V3.8 browser pass (2026-12-26, planner audit of Gabriel's browser at 1366×768/1440×900 after S-266): S-268, S-269, S-270 touch disjoint files and run in parallel.
