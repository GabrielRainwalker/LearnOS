/**
 * S-172 — V3.3 in `uat:auto`: two computers, Kimi web search, edital → concurso,
 * the .ics calendar, simulation pace, validated relations, the editable
 * notebook and Spanish reading.
 *
 * The state stores, the HTTP-free sync bundle, the calendar writer, the pace
 * report, the notebooks and the language pack are real; Pi, the helper model
 * and every network call are scripted. Nothing here reaches a live model, a
 * real PDF or the network.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { nextTarget } from "../../src/core/course.ts";
import { buildExamResult, type ExamItemInput } from "../../src/core/exam.ts";
import { toIcs } from "../../src/core/ics.ts";
import { paceNow, paceReport, paceWarningDue, paceWarningKey } from "../../src/core/pace.ts";
import { reminderEvents } from "../../src/core/reminders.ts";
import type { Routine, RoutineException, Slot } from "../../src/core/routine.ts";
import type { Attempt, ExerciseState, ScheduleEntry, Target } from "../../src/core/types.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { appendNote, deleteNote, editNote, readNotes } from "../../src/state/notebook.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { exportBundle, importBundle, prepareImport } from "../../src/state/sync.ts";
import { CadernoClosedError } from "../../web/views/caderno.ts";
import { loadView } from "../../web/views.ts";

// --- shared fixtures -------------------------------------------------------

const NOW = new Date("2026-12-03T12:00:00.000Z");

function tempDataDir(prefix: string): { dir: string; paths: ProfilePaths } {
  const dir = mkdtempSync(join(tmpdir(), prefix));
  const paths = profilePaths(dir, "default");
  ensureProfile(paths);
  return { dir, paths };
}

function target(targetId = "sync-23"): Target {
  return {
    targetId,
    statement: "Continuar do ponto exato em outro computador.",
    domainId: "reading.generic",
    domainVersion: "1.0.0",
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: { sourceId: "livro-23" },
  };
}

function exercise(sessionId: string, itemId: string, options: { mode?: ExerciseState["mode"] } = {}): ExerciseState {
  const chosen = target("sync-23");
  const attempt: Attempt = {
    attemptId: `${sessionId}-attempt`,
    targetId: chosen.targetId,
    sessionId,
    phase: "ClosedAttempt",
    itemId,
    production: "resposta certa",
    values: { answer: "resposta certa" },
    sourceVisibility: "hidden",
    hintLevel: "none",
    verification: { ok: true, fields: [], failedFields: [] },
    createdAt: "2026-12-03T09:00:00.000Z",
  };
  return {
    sessionId,
    target: chosen,
    phase: "ClosedAttempt",
    sourceVisibility: "hidden",
    hintLevel: "none",
    currentItem: { itemId, publicParameters: chosen.publicParameters, kind: "original" },
    attempts: [attempt],
    slots: [
      {
        targetId: chosen.targetId,
        slot: "closed_production",
        attemptId: attempt.attemptId,
        filledAt: attempt.createdAt,
      },
    ],
    violations: [],
    lastDiagnosis: null,
    schedule: null,
    itemTainted: false,
    retrievalSessionId: null,
    rejectionStreak: 0,
    mode: options.mode ?? "study",
    deadlineAt: null,
    submittedAt: null,
  };
}

function writeHarnessState(
  paths: ProfilePaths,
  phase: string | null,
  sourceVisibility: "visible" | "hidden",
  sessionId: string | null,
  targetId: string | null,
): void {
  writeFileSync(
    join(paths.dir, ".web-state.json"),
    JSON.stringify({ phase, sourceVisibility, sessionId, targetId, updatedAt: NOW.toISOString() }),
    "utf8",
  );
}

// --- 23.1 ------------------------------------------------------------------

describe("S-172 — V3.3 in uat:auto", () => {
  it("23.1 sync carries attempts and slots and a two-sided change is a conflict", () => {
    const root = mkdtempSync(join(tmpdir(), "learning-os-23-1-"));
    const first = join(root, "pc");
    const second = join(root, "notebook");
    const folder = join(root, "drive");
    const a = profilePaths(first, "default");
    const b = profilePaths(second, "default");
    ensureProfile(a);
    ensureProfile(b);

    try {
      const aStore = newLearnerStore(a);
      try {
        aStore.save(exercise("session-pc", "item-pc"));
      } finally {
        aStore.close();
      }
      const aEvidence = new SqliteEvidenceStore(a.evidenceDb);
      aEvidence.close();
      exportBundle({ ...a, dataDir: first, folder, now: NOW });

      // The notebook's databases exist before the first import, as a loaded
      // profile always does; a missing file would read as a change.
      const bEvidence = new SqliteEvidenceStore(b.evidenceDb);
      bEvidence.close();
      const bFresh = newLearnerStore(b);
      bFresh.close();

      // The notebook imports the bundle; the attempt and its slot arrive.
      const imported = importBundle({ ...b, dataDir: second }, folder);
      assert.equal(
        imported.applied,
        true,
        `the bundle was applied on the second computer (${JSON.stringify(imported.decision)})`,
      );
      assert.equal(imported.decision.kind, "import");

      const bStore = newLearnerStore(b);
      try {
        const state = bStore.load("session-pc");
        assert.ok(state, "the imported session loads");
        assert.equal(state.attempts.length, 1, "the attempt came with the bundle");
        assert.equal(state.attempts[0]?.itemId, "item-pc");
        assert.deepEqual(
          state.slots.map((slot) => slot.slot),
          ["closed_production"],
          "the filled slot came with the bundle",
        );

        // Both computers change after the shared base: one local write here…
        bStore.save(exercise("session-notebook", "item-notebook"));
      } finally {
        bStore.close();
      }

      // …and one on the PC, which exports again.
      const aAgain = newLearnerStore(a);
      try {
        aAgain.save(exercise("session-pc-2", "item-pc-2"));
      } finally {
        aAgain.close();
      }
      exportBundle({ ...a, dataDir: first, folder, now: new Date("2026-12-03T13:00:00.000Z") });

      const prepared = prepareImport({ ...b, dataDir: second }, folder);
      assert.equal(prepared.decision.kind, "conflict", "both sides changed since the base");
      if (prepared.decision.kind !== "conflict") return;
      assert.ok(prepared.decision.local.learner > 0 && prepared.decision.remote.learner > 0, "both sides have changes");

      // The conflict writes nothing: both sides keep their own data.
      const untouched = newLearnerStore(b);
      try {
        assert.ok(untouched.load("session-pc"), "the imported work is still on the notebook");
        assert.ok(untouched.load("session-notebook"), "the notebook's own work was not replaced");
      } finally {
        untouched.close();
      }
      assert.equal(
        existsSync(join(folder, "learning-os-sync", "default", "learner.db")),
        true,
        "the PC's bundle is intact",
      );
    } finally {
      rmSync(root, { recursive: true, force: true });
    }
  });

  // --- 23.2 ----------------------------------------------------------------

  it("23.2 web search drops dead links before candidates", async () => {
    const module = (await import(new URL("../../extensions/learning-os/search-moonshot.ts", import.meta.url).href)) as {
      moonshotSearchAdapter(deps: {
        fetch: typeof fetch;
        baseUrl: string;
        apiKey: () => Promise<string | undefined>;
        modelId: string;
        record: () => void;
        onDropped: (dropped: readonly { url: string; reason?: string }[]) => void;
      }): (subject: string, ctx: { exclude: readonly unknown[] }) => Promise<{ title: string; url?: string }[]>;
    };

    const calls: string[] = [];
    const dropped: { url: string; reason?: string }[] = [];
    let chat = 0;
    const fakeFetch = (async (input: string | URL | Request, init?: RequestInit) => {
      const url = String(input);
      const method = init?.method ?? "GET";
      calls.push(`${method} ${url}`);
      if (method === "GET" && url.endsWith("/tools")) {
        return new Response(JSON.stringify({ tools: [{ type: "function", function: { name: "web_search" } }] }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (url.endsWith("/chat/completions")) {
        chat += 1;
        const body =
          chat === 1
            ? {
                choices: [
                  {
                    message: {
                      role: "assistant",
                      content: "",
                      tool_calls: [
                        {
                          id: "web_search:0",
                          type: "function",
                          function: { name: "web_search", arguments: '{"query":"redes"}' },
                        },
                      ],
                    },
                  },
                ],
              }
            : {
                choices: [
                  {
                    message: {
                      role: "assistant",
                      content: JSON.stringify([
                        { title: "Viva", url: "https://example.org/live", why: "abre" },
                        { title: "Morta", url: "https://example.org/dead", why: "não abre" },
                        { title: "Livro", why: "sem URL" },
                      ]),
                    },
                  },
                ],
              };
        return new Response(JSON.stringify(body), { status: 200, headers: { "content-type": "application/json" } });
      }
      if (url.endsWith("/fibers")) {
        return new Response(JSON.stringify({ status: "succeeded", context: { encrypted_output: "cifrado" } }), {
          status: 200,
          headers: { "content-type": "application/json" },
        });
      }
      if (method === "HEAD" && url === "https://example.org/live") return new Response(null, { status: 200 });
      if (method === "HEAD" || method === "GET") return new Response(null, { status: 404 });
      throw new Error(`unexpected request ${method} ${url}`);
    }) as typeof fetch;

    const adapter = module.moonshotSearchAdapter({
      fetch: fakeFetch,
      baseUrl: "https://api.moonshot.ai/v1",
      apiKey: async () => "SENTINELA_FICTICIA",
      modelId: "kimi-k3",
      record: () => {},
      onDropped: (links) => dropped.push(...links),
    });
    const found = await adapter("redes", { exclude: [] });

    assert.deepEqual(
      calls.slice(0, 4),
      [
        "GET https://api.moonshot.ai/v1/formulas/moonshot/web-search:latest/tools",
        "POST https://api.moonshot.ai/v1/chat/completions",
        "POST https://api.moonshot.ai/v1/formulas/moonshot/web-search:latest/fibers",
        "POST https://api.moonshot.ai/v1/chat/completions",
      ],
      "tools, chat, fiber and the final answer run in that order",
    );
    assert.equal(calls[4], "HEAD https://example.org/live", "the live link is checked before it stays");
    assert.deepEqual(
      found.map((source) => source.title),
      ["Viva", "Livro"],
      "the dead link never becomes a candidate",
    );
    assert.equal(dropped.length, 1);
    assert.equal(dropped[0]?.url, "https://example.org/dead");
  });

  // --- 23.3 ----------------------------------------------------------------

  it("23.3 an edital draft drops fake quotes and adds nothing before accept", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-23-3-"));
    const learner = new SqliteLearnerStore(":memory:");
    const evidence = new SqliteEvidenceStore(":memory:");
    const draftId = "concurso-23";
    try {
      const runtime = {
        pi: { registerCommand: () => {}, on: () => {}, sendUserMessage: () => {} },
        paths: {
          profile: "default",
          dir,
          dataDir: dir,
          learnerDb: join(dir, "learner.sqlite"),
          evidenceDb: join(dir, "evidence.sqlite"),
          sourcesDir: join(dir, "sources"),
          figuresDir: join(dir, "figures"),
          notesDir: join(dir, "notes"),
          backupsDir: join(dir, "backups"),
          catalogDir: join(dir, "catalog"),
          profileLocked: true,
        },
        store: learner,
        evidence,
        session: null,
        refreshUi: () => {},
      };

      const responses = [
        JSON.stringify({
          fields: {
            title: "Concurso de Tecnologia 2026",
            board: "CEBRASPE",
            year: 2026,
            durationMinutes: 240,
            optionsPerQuestion: 5,
            sections: [{ id: "objetivas", label: "Objetivas", kind: "multiple_choice", count: 40 }],
          },
          objects: [
            { skill: "redes", label: "Redes", quote: "conhecimentos de redes de computadores", page: 1 },
            { skill: "inventado", label: "Inventado", quote: "uma frase que o edital nunca escreveu", page: 1 },
          ],
        }),
        JSON.stringify({ fields: {}, objects: [] }),
        JSON.stringify([]),
      ];
      let calls = 0;
      const model = {
        provider: "stub",
        id: "edital-23",
        api: "stub-edital",
        name: "Stub edital",
        cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
      };
      const ctx = {
        hasUI: false,
        cwd: process.cwd(),
        model,
        ui: { setStatus: () => {}, setWidget: () => {}, notify: () => {} },
        modelRegistry: {
          find: () => model,
          async complete() {
            const text = responses[Math.min(calls, responses.length - 1)] ?? "[]";
            calls += 1;
            return {
              role: "assistant",
              api: model.api,
              provider: model.provider,
              model: model.id,
              content: [{ type: "text", text }],
              usage: {
                input: 100,
                output: 50,
                cacheRead: 0,
                cacheWrite: 0,
                totalTokens: 150,
                cost: { input: 0, output: 0, cacheRead: 0, cacheWrite: 0, total: 0 },
              },
              stopReason: "stop",
              timestamp: Date.now(),
            };
          },
        },
      };

      const bank = (await import(new URL("../../extensions/learning-os/bank-build.ts", import.meta.url).href)) as {
        proposeEditalDraft(
          rt: unknown,
          ctx: unknown,
          input: { editalPath: string; draftId: string; pages: readonly { page: number; text: string }[] },
        ): Promise<
          | {
              kind: "ok";
              draft: { objects: { skill: string }[]; dropped: { skill: string }[]; rules: unknown[] };
            }
          | { kind: "refused"; message: string }
        >;
        acceptEditalDraft(rt: unknown, draftId: string): { kind: "ok" | "refused"; message?: string };
      };

      const pages = Array.from({ length: 13 }, (_, index) => ({
        page: index + 1,
        text: `Página ${index + 1} do edital. O concurso exige conhecimentos de redes de computadores e banco de dados.`,
      }));
      const outcome = await bank.proposeEditalDraft(runtime, ctx, {
        editalPath: join(dir, "edital.pdf"),
        draftId,
        pages,
      });

      assert.equal(outcome.kind, "ok", outcome.kind === "refused" ? outcome.message : "");
      if (outcome.kind !== "ok") return;
      assert.equal(calls, 3, "two page chunks plus the rules pass");
      assert.deepEqual(
        outcome.draft.objects.map((entry) => entry.skill),
        ["redes"],
        "only the object quoted verbatim on its page survives",
      );
      assert.deepEqual(
        outcome.draft.dropped.map((entry) => entry.skill),
        ["inventado"],
        "the fake quote is dropped",
      );
      assert.deepEqual(outcome.draft.rules, [], "no rule was invented");

      // Nothing exists before accept: no profile, no rule, no exam target.
      assert.equal(evidence.getProfile(draftId), null, "no profile before accept");
      assert.deepEqual(evidence.listExamRules(draftId), [], "no rule row before accept");
      assert.equal(learner.listExamResults().length, 0, "no exam target before accept");
      assert.equal(existsSync(join(dir, "drafts", `${draftId}.json`)), true, "the draft waits beside the PDF");

      const accepted = bank.acceptEditalDraft(runtime, draftId);
      assert.equal(accepted.kind, "ok", accepted.message ?? "");
      const profile = evidence.getProfile(draftId);
      assert.ok(profile, "accept creates the profile");
      assert.deepEqual(
        profile.knowledge.map((entry) => entry.skill),
        ["redes"],
        "the dropped object never reaches the profile",
      );
      assert.equal(profile.knowledge[0]?.quote, "conhecimentos de redes de computadores");
      assert.equal(profile.knowledge[0]?.page, 1);
    } finally {
      learner.close();
      evidence.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- 23.4 ----------------------------------------------------------------

  it("23.4 the ics file has alarms and no question text", () => {
    const slot: Slot = { start: "19:00", end: "20:00" };
    const routine: Routine = {
      timeZone: "UTC",
      week: { 0: [slot], 1: [slot], 2: [slot], 3: [slot], 4: [slot], 5: [slot], 6: [slot] },
    };
    const questions = ["Qual é o 2θ do alvo segredo-alfa?", "Explique o segredo-beta."];
    const schedule: ScheduleEntry[] = [
      {
        targetId: "alfa",
        dueAt: "2026-12-02T10:00:00.000Z",
        question: questions[0] ?? "",
        retrievals: 0,
        archived: false,
      },
      {
        targetId: "beta",
        dueAt: "2026-12-02T12:00:00.000Z",
        question: questions[1] ?? "",
        retrievals: 0,
        archived: false,
      },
      {
        targetId: "arquivado",
        dueAt: "2026-12-04T10:00:00.000Z",
        question: "segredo-arquivado",
        retrievals: 3,
        archived: true,
      },
    ];
    const exceptions: RoutineException[] = [{ date: "2026-12-05", slots: [{ start: "21:00", end: "22:00" }] }];

    const events = reminderEvents({ routine, exceptions, schedule, from: "2026-12-01", days: 14, tz: "UTC" });
    const routineEvents = events.filter((event) => event.key.startsWith("learning-os:routine:"));
    const reviewEvents = events.filter((event) => event.key.startsWith("learning-os:reviews:"));
    assert.equal(routineEvents.length, 14, "one study event per day of the 14-day horizon");
    assert.equal(reviewEvents.length, 1, "the two due reviews are grouped in one day");
    assert.equal(reviewEvents[0]?.title, "2 revisões");
    assert.equal(
      events.some((event) => event.key.includes("2026-12-14")),
      true,
      "the last covered day is included",
    );
    assert.equal(
      events.some((event) => event.key.includes("2026-12-15")),
      false,
      "the horizon stops after 14 days",
    );

    const ics = toIcs(events, { alarmMinutes: 15, now: NOW.toISOString(), calName: "Learning_OS" });
    assert.equal((ics.match(/BEGIN:VALARM/g) ?? []).length, events.length, "every event carries an alarm");
    assert.equal((ics.match(/TRIGGER:-PT15M/g) ?? []).length, events.length);
    for (const question of questions) {
      assert.equal(ics.includes(question), false, "the retrieval question never reaches the calendar");
    }
    assert.equal(ics.includes("segredo-"), false, "no fragment of a question leaks");
    assert.equal(ics.includes("segredo-arquivado"), false, "an archived entry is no reminder");
  });

  // --- 23.5 ----------------------------------------------------------------

  it("23.5 pace warns once and names the costliest section", () => {
    const slow = paceNow({ minutes: 30, elapsedMin: 6, answered: 1, total: 10 });
    assert.equal(slow.perQuestionMin, 6);
    assert.equal(slow.warn, true, "six minutes per question no longer fits the remaining time");

    const shown = new Set<string>();
    assert.equal(paceWarningDue(shown, "objetiva", slow.warn), true);
    shown.add(paceWarningKey("objetiva"));
    assert.equal(paceWarningDue(shown, "objetiva", slow.warn), false, "the same section warns only once");
    assert.equal(paceWarningDue(shown, "discursiva", slow.warn), true, "another section warns on its own");

    const startedAt = "2026-12-03T10:00:00.000Z";
    const item = (questionId: string, offset: number, section: string): ExamItemInput => ({
      questionId,
      kind: "multiple_choice",
      skills: ["bragg-law"],
      answer: "A",
      ok: true,
      answeredAt: new Date(Date.parse(startedAt) + offset * 1000).toISOString(),
      section,
    });
    const result = buildExamResult({
      examId: "exam-23-5",
      bankId: "concurso-23",
      profileId: "concurso-23",
      startedAt,
      submittedAt: "2026-12-03T10:30:00.000Z",
      minutes: 30,
      skills: null,
      reportText: "",
      questions: [
        item("q-obj-1", 10, "objetiva"),
        item("q-obj-2", 20, "objetiva"),
        item("q-disc-1", 60, "discursiva"),
        item("q-disc-2", 100, "discursiva"),
      ],
    });

    const report = paceReport(result, { objetiva: 3, discursiva: 1 });
    assert.deepEqual(
      report.bySection.map((section) => section.section),
      ["objetiva", "discursiva"],
    );
    assert.equal(report.slowest[0]?.questionId, "q-disc-1");
    assert.equal(report.costliest, "as discursivas levaram 80% do tempo e valem 25%");
  });

  // --- 23.6 ----------------------------------------------------------------

  it("23.6 only approved prerequisites change the course order", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-23-6-"));
    const storesModule = (await import(new URL("../../extensions/learning-os/stores.ts", import.meta.url).href)) as {
      resolveDataPaths(env: Record<string, string | undefined>): ProfilePaths & { dataDir: string };
      openStores(paths: unknown): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
    };
    const paths = storesModule.resolveDataPaths({
      LEARNING_OS_DATA_DIR: dir,
      LEARNING_OS_PROFILE_DIR: dir,
    });
    const handles = storesModule.openStores(paths);
    const commands = new Map<string, { handler(args: string | undefined, ctx: unknown): Promise<void> }>();
    const runtime = {
      pi: {
        registerCommand(name: string, definition: { handler(args: string | undefined, ctx: unknown): Promise<void> }) {
          commands.set(name, definition);
        },
      },
      paths,
      store: handles.store,
      evidence: handles.evidence,
      session: null,
      refreshUi: () => {},
    };
    const notifications: string[] = [];
    const ctx = {
      hasUI: true,
      cwd: process.cwd(),
      ui: { setStatus: () => {}, setWidget: () => {}, notify: (message: string) => notifications.push(message) },
    };

    try {
      const map = (await import(
        new URL("../../extensions/learning-os/commands/adaptive/map.ts", import.meta.url).href
      )) as {
        register(rt: unknown): void;
      };
      map.register(runtime);
      const command = commands.get("map");
      assert.ok(command, "/map is registered");

      const catalog = (await import("../../src/packs/catalog.ts")).loadCatalogSet;
      const arithmetic = "adicao-tres-grupos";
      const aluminium = "aluminium-bragg-200";
      const nickel = "nickel-bragg-220";
      const ponder = "ponder-bragg-2theta";
      const known = catalog().targets.map((entry) => entry.targetId);
      const course = catalog().courses.find((entry) => entry.courseId === "crystallography-cubic-bragg");
      assert.ok(course, "the crystallography course exists");
      const filled = new Map([
        [ponder, catalog().targets.find((entry) => entry.targetId === ponder)?.requiredSlots ?? []],
      ]);
      const byId = new Map(catalog().targets.map((entry) => [entry.targetId, entry]));
      const before = nextTarget(course, byId, filled);

      const [proposed] = handles.evidence.addConceptRelations(
        [{ from: arithmetic, to: aluminium, kind: "prerequisite", justification: "somar antes de Bragg" }],
        known,
      );
      assert.ok(proposed, "the suggestion was stored");
      assert.equal(handles.evidence.getConceptRelation(proposed.relationId)?.status, "proposed");

      const withProposed = catalog(undefined, handles.evidence.listConceptRelations());
      const proposedById = new Map(withProposed.targets.map((entry) => [entry.targetId, entry]));
      assert.deepEqual(proposedById.get(aluminium)?.deps, byId.get(aluminium)?.deps, "a proposal changes no deps");
      assert.deepEqual(nextTarget(course, proposedById, filled), before, "a proposal changes no course order");

      await command.handler(`relations approve ${proposed.relationId}`, ctx);
      assert.match(notifications.at(-1) ?? "", /aprovada/);
      assert.equal(handles.evidence.getConceptRelation(proposed.relationId)?.status, "approved");

      const withApproved = catalog(undefined, handles.evidence.listConceptRelations("approved"));
      const approvedById = new Map(withApproved.targets.map((entry) => [entry.targetId, entry]));
      assert.ok(approvedById.get(aluminium)?.deps?.includes(arithmetic), "the approved prerequisite joins deps");
      assert.deepEqual(nextTarget(course, approvedById, filled), { kind: "start", targetId: nickel });

      // nickel already depends on ponder; nickel before ponder closes the cycle.
      const [cycle] = handles.evidence.addConceptRelations(
        [{ from: nickel, to: ponder, kind: "prerequisite", justification: "tentativa de fechar o ciclo" }],
        known,
      );
      assert.ok(cycle, "the cycle candidate was stored");
      await command.handler(`relations approve ${cycle.relationId}`, ctx);
      assert.match(notifications.at(-1) ?? "", /ciclo/);
      assert.equal(
        handles.evidence.getConceptRelation(cycle.relationId)?.status,
        "proposed",
        "the refused relation stays undecided",
      );
    } finally {
      handles.store.close();
      handles.evidence.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- 23.7 ----------------------------------------------------------------

  it("23.7 notes are editable and closed during an attempt", () => {
    const { dir, paths } = tempDataDir("learning-os-23-7-");
    try {
      appendNote(paths.notesDir, { at: new Date(2026, 11, 3, 9, 5), text: "primeira nota", targetId: "sync-23" });
      appendNote(paths.notesDir, { at: new Date(2026, 11, 3, 10, 30), text: "nota a apagar" });
      const notes = readNotes(paths.notesDir, { limit: 10 });
      const kept = notes.find((note) => note.text === "primeira nota");
      const doomed = notes.find((note) => note.text === "nota a apagar");
      assert.ok(kept, "the first note is readable");
      assert.ok(doomed, "the second note is readable");

      editNote(paths.notesDir, kept.id, "primeira nota editada");
      assert.equal(
        readNotes(paths.notesDir, { limit: 10 }).find((note) => note.id === kept.id)?.text,
        "primeira nota editada",
        "the note was edited",
      );

      const { trashedTo } = deleteNote(paths.notesDir, doomed.id, NOW);
      assert.equal(existsSync(trashedTo), true, "the deleted note is kept in the trash");
      assert.deepEqual(
        readNotes(paths.notesDir, { limit: 10 }).map((note) => note.text),
        ["primeira nota editada"],
        "the deleted note leaves the daily file",
      );
      assert.ok(readFileSync(trashedTo, "utf8").includes("nota a apagar"), "the trash keeps the deleted text");

      writeHarnessState(paths, "Input", "visible", "session-23-7", "sync-23");
      const open = loadView(paths, "caderno", { now: NOW }) as { area: string; notes: { text: string }[] };
      assert.equal(open.area, "caderno");
      assert.deepEqual(
        open.notes.map((note) => note.text),
        ["primeira nota editada"],
      );

      writeHarnessState(paths, "ClosedAttempt", "hidden", "session-23-7", "sync-23");
      assert.throws(
        () => loadView(paths, "caderno", { now: NOW }),
        (error: unknown) => error instanceof CadernoClosedError && error.status === 423,
        "the notebook closes with the source",
      );

      const learner = new SqliteLearnerStore(paths.learnerDb);
      try {
        learner.save(exercise("session-23-7-exam", "item-exam", { mode: "exam_simulation" }));
      } finally {
        learner.close();
      }
      writeHarnessState(paths, "ClosedAttempt", "visible", "session-23-7-exam", "sync-23");
      assert.throws(
        () => loadView(paths, "caderno", { now: NOW }),
        (error: unknown) => error instanceof CadernoClosedError && error.status === 423,
        "the notebook stays closed during a simulation",
      );
    } finally {
      rmSync(dir, { recursive: true, force: true });
    }
  });

  // --- 23.8 ----------------------------------------------------------------

  it("23.8 Spanish reading is verified by the stored key", async () => {
    const pack = await import("../../src/packs/language-es/index.ts");
    const item = pack.READING_ITEMS[0];
    assert.ok(item, "the Spanish pack has a reading item");
    const reading: Target = {
      targetId: "es-reading-short",
      statement: "Responder, com a fonte fechada, às perguntas de compreensão do texto.",
      domainId: pack.LANGUAGE_ES_ID,
      domainVersion: pack.LANGUAGE_ES_VERSION,
      retention: "consultar",
      requiredSlots: pack.languageEsPack.defaultSlots("consultar"),
      hiddenCues: [],
      publicParameters: pack.readingParameters(item),
    };

    const correct = pack.parseSubmission(
      item.questions.map((question, position) => `${position + 1}. ${question.accepted[0]}`).join("\n"),
    );
    assert.equal(correct.formatError, null);
    const verified = pack.languageEsPack.verify(reading, correct.values);
    assert.equal(verified.ok, true, "the stored key accepts the pack's own answers");
    assert.deepEqual(
      verified.fields.map((field: { field: string }) => field.field),
      item.questions.map((_question: unknown, position: number) => `q${position + 1}`),
    );

    const wrong = pack.parseSubmission(
      item.questions
        .map((_question: unknown, position: number) => `${position + 1}. una respuesta equivocada`)
        .join("\n"),
    );
    const rejected = pack.languageEsPack.verify(reading, wrong.values);
    assert.equal(rejected.ok, false, "an answer outside the stored key never verifies");
    assert.deepEqual(
      rejected.failedFields,
      item.questions.map((_question: unknown, position: number) => `q${position + 1}`),
    );
  });
});

// --- helpers ---------------------------------------------------------------

function newLearnerStore(paths: ProfilePaths): SqliteLearnerStore {
  return new SqliteLearnerStore(paths.learnerDb);
}
