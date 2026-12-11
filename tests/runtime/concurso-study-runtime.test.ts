/**
 * S-156 runtime — `/concurso study <perfil> <skill>`.
 *
 * The command, the SQLite stores and the catalog overlay are real; Pi is a
 * small fake that records commands and the message the tutor receives. An
 * approved source for the skill (S-155) is what links the edital object to a
 * book: when its chapters have reading items (S-139), the command binds the
 * first unmastered chapter target and keeps the profile and skill in its public
 * parameters. Without items it explains how to generate them or find a source.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Target } from "../../src/core/types.ts";
import { mergeIntoOverlay } from "../../src/ingestion/catalog-overlay.ts";
import { chapterTargets, type GeneratedItem } from "../../src/ingestion/reading-items.ts";
import { READING_ID } from "../../src/packs/reading/index.ts";
import type { ReadingItemInput } from "../../src/state/evidence-store.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";

const PROFILE_ID = "enade-ecomp-2026";
const SKILL = "redes";
const SOURCE_ID = "redes-concursos";
const SOURCE_TITLE = "Redes para concursos";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    sendUserMessage(text: string): void;
  };
  paths: {
    learnerDb: string;
    evidenceDb: string;
    sourcesDir: string;
    figuresDir: string;
    catalogDir: string;
  };
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: { snapshot(): { sessionId: string } }; target: Target } | null;
  refreshUi(ctx: unknown): void;
}

interface StubContext {
  ctx: unknown;
  readonly notifications: string[];
  readonly sent: string[];
}

function stubContext(): StubContext {
  const notifications: string[] = [];
  const sent: string[] = [];
  return {
    notifications,
    sent,
    ctx: {
      hasUI: true,
      cwd: process.cwd(),
      model: undefined,
      ui: {
        setStatus: () => {},
        setWidget: () => {},
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

async function loadConcursoCommand(): Promise<{ register(rt: unknown): void }> {
  const url = new URL("../../extensions/learning-os/commands/sources/concurso.ts", import.meta.url).href;
  return (await import(url)) as { register(rt: unknown): void };
}

async function withRuntime(
  run: (context: { rt: FakeRuntime; commands: Map<string, CommandDefinition>; stub: StubContext }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learning-os-s156-"));
  const commands = new Map<string, CommandDefinition>();
  const stub = stubContext();
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      sendUserMessage(text) {
        stub.sent.push(text);
      },
    },
    paths: {
      learnerDb: join(dir, "learner.sqlite"),
      evidenceDb: join(dir, "evidence.sqlite"),
      sourcesDir: join(dir, "sources"),
      figuresDir: join(dir, "figures"),
      catalogDir: join(dir, "catalog"),
    },
    store: new SqliteLearnerStore(join(dir, "learner.sqlite")),
    evidence: new SqliteEvidenceStore(join(dir, "evidence.sqlite")),
    session: null,
    refreshUi: () => {},
  };

  const module = await loadConcursoCommand();
  module.register(rt);

  try {
    await run({ rt, commands, stub });
  } finally {
    rt.store.close();
    rt.evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

function addProfile(rt: FakeRuntime): void {
  rt.evidence.addProfile({
    profileId: PROFILE_ID,
    title: "ENADE 2026 — Engenharia de Computação",
    board: "INEP/ENADE",
    year: 2026,
    durationMinutes: 240,
    optionsPerQuestion: 5,
    sections: [{ id: "ce", label: "Componente Específico", kind: "multiple_choice", count: 30 }],
    knowledge: [
      {
        skill: SKILL,
        label: "Redes de computadores",
        description: "Camadas, protocolos e segurança de redes.",
      },
    ],
  });
}

/** An approved source for the skill, with two chapters but no reading items yet. */
function addApprovedSource(rt: FakeRuntime): void {
  rt.evidence.addSource({
    sourceId: SOURCE_ID,
    hash: "sha256:redes-concursos",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: SOURCE_TITLE,
    pages: 20,
  });
  rt.evidence.setChapters(SOURCE_ID, [
    { ord: 1, title: "Camadas e protocolos", startPage: 1, endPage: 10, origin: "manual" },
    { ord: 2, title: "Segurança de redes", startPage: 11, endPage: 20, origin: "manual" },
  ]);

  const [candidate] = rt.evidence.addSourceCandidates([
    {
      subject: SKILL,
      profileId: PROFILE_ID,
      mode: "suggest",
      title: SOURCE_TITLE,
      author: "Autora Exemplo",
      locator: "cap. 1-2",
    },
  ]);
  assert.ok(candidate);
  rt.evidence.decideSourceCandidate(candidate.candidateId, "approved");
}

function generatedItem(category: GeneratedItem["category"], index: number): GeneratedItem {
  return {
    kind: "short",
    category,
    prompt: `Pergunta ${category} ${index}`,
    key: { kind: "short", answer: `resposta ${category}` },
    citations: [{ blockId: "p1-1", quote: "A camada de rede" }],
  };
}

/** Stores two items per category and writes exactly the overlay `/library items` writes. */
function addChapterItems(rt: FakeRuntime, chapterOrd: number): Target[] {
  const kept = (["reconhecer", "aplicar"] as const).flatMap((category) => [
    generatedItem(category, 1),
    generatedItem(category, 2),
  ]);
  const items: ReadingItemInput[] = kept.map((item, index) => ({
    itemId: `${SOURCE_ID}-cap${chapterOrd}-${item.category}-${(index % 2) + 1}`,
    sourceId: SOURCE_ID,
    chapterOrd,
    kind: item.kind,
    category: item.category,
    prompt: item.prompt,
    key: item.key,
    citations: item.citations,
    origin: "ai",
  }));
  rt.evidence.addReadingItems(items);

  const chapters = rt.evidence.chapters(SOURCE_ID);
  const chapter = chapters.find((candidate) => candidate.ord === chapterOrd);
  assert.ok(chapter);
  const targets = chapterTargets(SOURCE_ID, SOURCE_TITLE, chapter, kept, []);
  mkdirSync(rt.paths.catalogDir, { recursive: true });
  writeFileSync(
    join(rt.paths.catalogDir, `${SOURCE_ID}.${READING_ID}.json`),
    mergeIntoOverlay(null, READING_ID, targets),
    "utf8",
  );
  return targets;
}

describe("S-156 runtime — study by edital", () => {
  it("/concurso study binds a target carrying the profile and skill", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addProfile(rt);
      addApprovedSource(rt);
      const targets = addChapterItems(rt, 1);

      await command(commands, "concurso").handler(`study ${PROFILE_ID} ${SKILL}`, stub.ctx);

      assert.ok(rt.session, "the command starts a study session");
      assert.equal(rt.session.target.targetId, "redes-concursos-cap1-reconhecer");
      assert.equal(rt.session.target.publicParameters["profileId"], PROFILE_ID);
      assert.equal(rt.session.target.publicParameters["skill"], SKILL);
      assert.equal(rt.session.target.publicParameters["sourceId"], SOURCE_ID);
      assert.ok(targets.some((target) => target.targetId === rt.session?.target.targetId));
      assert.match(stub.sent.at(-1) ?? "", /redes-concursos-cap1-reconhecer/);
    });
  });

  it("without items covering the skill it suggests generating them or finding a source", async () => {
    await withRuntime(async ({ rt, commands, stub }) => {
      addProfile(rt);
      addApprovedSource(rt);

      await command(commands, "concurso").handler(`study ${PROFILE_ID} ${SKILL}`, stub.ctx);

      assert.equal(rt.session, null, "no target is bound without reading items");
      const notice = stub.notifications.at(-1) ?? "";
      assert.match(notice, /\/library items redes-concursos --chapter 1/);
      assert.match(notice, /\/sources find "redes"/);
      assert.match(notice, new RegExp(PROFILE_ID));
    });
  });
});
