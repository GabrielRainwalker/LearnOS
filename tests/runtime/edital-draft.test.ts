/**
 * S-166 — edital → concurso as a reviewed import.
 *
 * The pure merge/quote check and the orchestration are real; Pi is the small
 * fake the other runtime tests use and the helper is scripted. Nothing reaches
 * the EvidenceStore until `acceptEditalDraft` runs, and a quote that is not on
 * its page never becomes a knowledge object.
 */
import assert from "node:assert/strict";
import { existsSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { type DraftObject, mergeEditalChunks, validateQuotes } from "../../extensions/learning-os/edital-draft.ts";
import { DEFAULT_LIMITS } from "../../src/core/budget.ts";
import type { ExamProfile } from "../../src/core/exam.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const PROFILE_ID = "concurso-edital-2026";

const BANK_BUILD_URL = new URL("../../extensions/learning-os/bank-build.ts", import.meta.url).href;

/** The orchestration imports Pi for its command context only; load it at run time like the other runtime tests. */
interface EditalPage {
  page: number;
  text: string;
}

interface ProposedDraft {
  draftId: string;
  objects: DraftObject[];
  dropped: DraftObject[];
  conflicts: string[];
  rules: { key: string; value: unknown; origin: { kind: string; ref: string } }[];
}

type DraftOutcome =
  | { kind: "ok"; draft: ProposedDraft; path: string }
  | { kind: "refused"; message: string; draft?: ProposedDraft; path?: string };

type AcceptOutcome =
  | { kind: "ok"; profileId: string; objects: number; message: string }
  | { kind: "refused"; message: string };

interface BankBuildModule {
  proposeEditalDraft(
    rt: unknown,
    ctx: unknown,
    input: { editalPath: string; draftId: string; pages: readonly EditalPage[]; maxUsd?: number },
  ): Promise<DraftOutcome>;
  acceptEditalDraft(
    rt: unknown,
    draftId: string,
    edits?: { remove?: readonly string[]; rename?: Readonly<Record<string, string>> },
  ): AcceptOutcome;
  runFromEdital(rt: unknown, ctx: unknown, tokens: readonly string[]): Promise<void>;
}

async function loadBankBuild(): Promise<BankBuildModule> {
  return (await import(BANK_BUILD_URL)) as BankBuildModule;
}

const SECTIONS: ExamProfile["sections"] = [{ id: "objetivas", label: "Objetivas", kind: "multiple_choice", count: 40 }];

const FIELDS = {
  title: "Concurso de Tecnologia 2026",
  board: "CEBRASPE",
  year: 2026,
  durationMinutes: 240,
  optionsPerQuestion: 5 as const,
  sections: SECTIONS,
};

interface StubHelper {
  readonly calls: number;
  readonly prompts: string[];
  readonly ctx: unknown;
}

/** A helper model that returns one scripted reply per call. */
function stubHelper(responses: readonly string[]): StubHelper {
  const prompts: string[] = [];
  let calls = 0;
  const model = {
    provider: "stub",
    id: "edital",
    api: "stub-edital",
    name: "Stub edital helper",
    cost: { input: 1, output: 2, cacheRead: 0, cacheWrite: 0 },
  };
  const ctx = {
    hasUI: false,
    cwd: process.cwd(),
    model,
    ui: { setStatus: () => {}, setWidget: () => {}, notify: () => {} },
    modelRegistry: {
      find() {
        return model;
      },
      async complete(_model: unknown, request: { messages: { content: string }[] }) {
        prompts.push(request.messages[0]?.content ?? "");
        const text = responses[Math.min(calls, responses.length - 1)] ?? "";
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
  return {
    get calls() {
      return calls;
    },
    prompts,
    ctx,
  };
}

interface Fixture {
  rt: unknown;
  evidence: SqliteEvidenceStore;
  store: SqliteLearnerStore;
  dir: string;
  cleanup(): void;
}

function fixture(): Fixture {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s166-"));
  const learnerDb = join(dir, "learner.sqlite");
  const evidenceDb = join(dir, "evidence.sqlite");
  const store = new SqliteLearnerStore(":memory:");
  const evidence = new SqliteEvidenceStore(":memory:");
  const rt = {
    pi: { registerCommand: () => {}, on: () => {}, sendUserMessage: () => {} },
    paths: {
      profile: "default",
      dir,
      learnerDb,
      evidenceDb,
      sourcesDir: join(dir, "sources"),
      figuresDir: join(dir, "figures"),
      notesDir: join(dir, "notes"),
      backupsDir: join(dir, "backups"),
      catalogDir: join(dir, "catalog"),
      dataDir: dir,
      profileLocked: true,
    },
    store,
    evidence,
    session: null,
    refreshUi: () => {},
  };
  return {
    rt,
    evidence,
    store,
    dir,
    cleanup(): void {
      store.close();
      evidence.close();
      rmSync(dir, { recursive: true, force: true });
    },
  };
}

function pageText(index: number): string {
  return (
    `Página ${index} do edital. ` +
    `O concurso ${PROFILE_ID} exige conhecimentos de redes de computadores e banco de dados. ` +
    `A prova tem quarenta questões objetivas e dura quatro horas.`
  );
}

function pages(count: number): EditalPage[] {
  return Array.from({ length: count }, (_, index) => ({ page: index + 1, text: pageText(index + 1) }));
}

function chunkResponse(objects: DraftObject[], fields: Partial<ExamProfile> = FIELDS): string {
  return JSON.stringify({ fields, objects });
}

function object(skill: string, page: number, quote: string): DraftObject {
  return { skill, label: skill.toUpperCase(), quote, page };
}

describe("S-166 — edital draft", () => {
  it("a long edital is read in chunks and merged by skill", async () => {
    const f = fixture();
    const bank = await loadBankBuild();
    try {
      const all = pages(30);
      const stub = stubHelper([
        chunkResponse([
          object("redes", 1, "conhecimentos de redes de computadores"),
          object("banco_dados", 2, "banco de dados"),
        ]),
        chunkResponse([object("redes", 13, "redes de computadores"), object("seguranca", 13, "Página 13 do edital")]),
        chunkResponse([object("compiladores", 25, "Página 25 do edital")]),
        JSON.stringify([]),
      ]);

      const outcome = await bank.proposeEditalDraft(f.rt, stub.ctx, {
        editalPath: join(f.dir, "edital.pdf"),
        draftId: PROFILE_ID,
        pages: all,
      });

      assert.equal(outcome.kind, "ok");
      if (outcome.kind !== "ok") return;
      assert.equal(stub.prompts.length, 4, "three chunks plus the rules pass");
      assert.match(stub.prompts[0] ?? "", /páginas 1 a 12/);
      assert.match(stub.prompts[1] ?? "", /páginas 13 a 24/);
      assert.match(stub.prompts[2] ?? "", /páginas 25 a 30/);
      assert.deepEqual(
        outcome.draft.objects.map((entry) => entry.skill),
        ["redes", "banco_dados", "seguranca", "compiladores"],
        "objects are merged by skill, first proposal winning",
      );
      assert.equal(outcome.draft.dropped.length, 0);
      assert.ok(existsSync(join(f.dir, "drafts", `${PROFILE_ID}.json`)), "the draft lives beside the PDF");
      const saved = JSON.parse(readFileSync(join(f.dir, "drafts", `${PROFILE_ID}.json`), "utf8")) as {
        objects: unknown[];
      };
      assert.equal(saved.objects.length, 4);
    } finally {
      f.cleanup();
    }
  });

  it("an object whose quote is not in its page is dropped and listed", async () => {
    const f = fixture();
    const bank = await loadBankBuild();
    try {
      const all = pages(1);
      const stub = stubHelper([
        chunkResponse([
          object("redes", 1, "conhecimentos de redes de computadores"),
          object("inventado", 1, "uma frase que o edital nunca escreveu"),
          object("fora_da_pagina", 9, "Página 1 do edital"),
        ]),
        JSON.stringify([]),
      ]);

      const outcome = await bank.proposeEditalDraft(f.rt, stub.ctx, {
        editalPath: join(f.dir, "edital.pdf"),
        draftId: PROFILE_ID,
        pages: all,
      });

      assert.equal(outcome.kind, "ok");
      if (outcome.kind !== "ok") return;
      assert.deepEqual(
        outcome.draft.objects.map((entry) => entry.skill),
        ["redes"],
        "only the object whose quote is verbatim on its page survives",
      );
      assert.deepEqual(
        outcome.draft.dropped.map((entry) => entry.skill),
        ["inventado", "fora_da_pagina"],
        "the dropped objects are listed, never silently trusted",
      );

      const tolerant = validateQuotes(
        [object("redes", 1, "redes de computadores"), object("linha_quebrada", 2, "computação distribuída")],
        new Map([
          [1, "conhecimentos de redes de computadores"],
          [2, "o curso cobre computa-\nção distribuída"],
        ]),
      );
      assert.deepEqual(
        tolerant.kept.map((entry) => entry.skill),
        ["redes", "linha_quebrada"],
      );
    } finally {
      f.cleanup();
    }
  });

  it("conflicting fields are listed and left empty", () => {
    const merged = mergeEditalChunks([
      {
        objects: [object("redes", 1, "redes")],
        fields: { ...FIELDS, durationMinutes: 240 },
      },
      {
        objects: [object("banco_dados", 2, "banco de dados")],
        fields: { ...FIELDS, durationMinutes: 180 },
      },
    ]);

    assert.deepEqual(merged.conflicts, ["durationMinutes"]);
    assert.equal(merged.fields.durationMinutes, undefined, "the learner fills the conflicting field");
    assert.equal(merged.fields.title, FIELDS.title, "an agreeing field is kept");
    assert.deepEqual(
      merged.objects.map((entry) => entry.skill),
      ["redes", "banco_dados"],
      "a conflict in the fields never loses the objects",
    );
  });

  it("nothing is added to the store before accept", async () => {
    const f = fixture();
    const bank = await loadBankBuild();
    try {
      const stub = stubHelper([
        chunkResponse([object("redes", 1, "conhecimentos de redes de computadores")]),
        JSON.stringify([{ key: "wrongPenalty", value: 1, origin: { kind: "learner", ref: "nota do aprendiz" } }]),
      ]);

      const outcome = await bank.proposeEditalDraft(f.rt, stub.ctx, {
        editalPath: join(f.dir, "edital.pdf"),
        draftId: PROFILE_ID,
        pages: pages(1),
      });

      assert.equal(outcome.kind, "ok");
      assert.equal(f.evidence.getProfile(PROFILE_ID), null, "no profile exists yet");
      assert.deepEqual(f.evidence.listExamRules(PROFILE_ID), [], "no rule row exists yet");
      assert.equal(f.store.listExamResults().length, 0, "no exam or target was created");
      assert.ok(existsSync(join(f.dir, "drafts", `${PROFILE_ID}.json`)));
    } finally {
      f.cleanup();
    }
  });

  it("accept adds the profile and keeps the draft rules as drafts", async () => {
    const f = fixture();
    const bank = await loadBankBuild();
    try {
      const stub = stubHelper([
        chunkResponse([
          object("redes", 1, "conhecimentos de redes de computadores"),
          object("banco_dados", 1, "banco de dados"),
        ]),
        JSON.stringify([
          { key: "wrongPenalty", value: 1, origin: { kind: "learner", ref: "uma errada anula uma certa" } },
        ]),
      ]);
      const proposed = await bank.proposeEditalDraft(f.rt, stub.ctx, {
        editalPath: join(f.dir, "edital.pdf"),
        draftId: PROFILE_ID,
        pages: pages(1),
      });
      assert.equal(proposed.kind, "ok");
      if (proposed.kind !== "ok") return;
      assert.equal(proposed.draft.rules.length, 1, "the rule was proposed in the same pass");

      const accepted = bank.acceptEditalDraft(f.rt, PROFILE_ID, {
        remove: ["banco_dados"],
        rename: { redes: "Redes e protocolos" },
      });
      assert.equal(accepted.kind, "ok", accepted.kind === "refused" ? accepted.message : "");

      const profile = f.evidence.getProfile(PROFILE_ID);
      assert.ok(profile, "accept created the profile");
      assert.equal(profile.title, FIELDS.title);
      assert.deepEqual(
        profile.knowledge.map((entry) => entry.skill),
        ["redes"],
        "the removed object never reaches the profile",
      );
      assert.equal(profile.knowledge[0]?.label, "Redes e protocolos");
      assert.equal(profile.knowledge[0]?.quote, "conhecimentos de redes de computadores");
      assert.equal(profile.knowledge[0]?.page, 1);

      const rules = f.evidence.listExamRules(PROFILE_ID);
      assert.equal(rules.length, 1);
      assert.equal(rules[0]?.status, "draft", "an accepted import never confirms a rule");
      assert.equal(rules[0]?.confirmedAt, null);
      assert.equal(rules[0]?.origin.kind, "learner");
    } finally {
      f.cleanup();
    }
  });

  it("a chunk is refused when the budget is exhausted", async () => {
    const f = fixture();
    const bank = await loadBankBuild();
    try {
      f.store.recordModelUsage({
        at: new Date().toISOString(),
        sessionId: null,
        task: "other",
        provider: "stub",
        model: "edital",
        inputTokens: 1000,
        outputTokens: 100,
        cacheReadTokens: 0,
        cacheWriteTokens: 0,
        costUsd: DEFAULT_LIMITS.sessionUsd,
      });
      const stub = stubHelper([chunkResponse([object("redes", 1, "redes")])]);

      const outcome = await bank.proposeEditalDraft(f.rt, stub.ctx, {
        editalPath: join(f.dir, "edital.pdf"),
        draftId: PROFILE_ID,
        pages: pages(20),
      });

      assert.equal(outcome.kind, "refused");
      if (outcome.kind !== "refused") return;
      assert.match(outcome.message, /orçamento da sessão esgotado/);
      assert.equal(stub.calls, 0, "a refused chunk never reaches the model");
      assert.equal(f.evidence.getProfile(PROFILE_ID), null);
      assert.equal(existsSync(join(f.dir, "drafts", `${PROFILE_ID}.json`)), false);

      const edital = join(f.dir, "edital.txt");
      writeFileSync(edital, pageText(1), "utf8");
      const notifications: string[] = [];
      const ctx = {
        ...(stub.ctx as Record<string, unknown>),
        ui: { setStatus: () => {}, setWidget: () => {}, notify: (message: string) => notifications.push(message) },
      };
      await bank.runFromEdital(f.rt, ctx, [edital]);
      assert.match(notifications.at(-1) ?? "", /orçamento da sessão esgotado/);
    } finally {
      f.cleanup();
    }
  });
});
