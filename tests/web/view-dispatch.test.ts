/**
 * S-208 — the dispatcher answers every view the client asks for.
 *
 * S-156 wrote `concursosEstudar` but no `case "concursos.estudar"` ever reached
 * `buildView`: the Estudar sub-tab answered `vista 404`. Calling the builder
 * directly in the S-156 tests could not notice a missing route, so this test
 * starts from the other side: it reads the view ids the client itself requests
 * from the page scripts under `web/public` and dispatches each one, as the
 * server would.
 *
 * The fixture is a real profile with one learner database and one evidence
 * database; it holds everything the views need to answer (an exam profile, an
 * open source, a listening segment and one Portuguese interpretation target).
 */
import assert from "node:assert/strict";
import { mkdtempSync, readdirSync, readFileSync, rmSync, statSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";
import { fileURLToPath } from "node:url";

import type { Target } from "../../src/core/types.ts";
import { type CatalogSet, loadCatalogSet } from "../../src/packs/catalog.ts";
import { LANGUAGE_PT_ID, LANGUAGE_PT_VERSION } from "../../src/packs/language-pt/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import { ensureProfile, type ProfilePaths, profilePaths } from "../../src/state/profiles.ts";
import { type ConcursosEstudarView, isViewArea, loadView, type View, type ViewArea } from "../../web/views.ts";

const FIXED_NOW = new Date("2026-12-12T12:00:00.000Z");
const PROFILE_ID = "enade-ecomp-2026";
const SOURCE_ID = "texto-apoio";
const SEGMENT_ID = "segmento-1";
const TEXT = "A energia das marés depende da Lua e do Sol.";
const PUBLIC_DIR = fileURLToPath(new URL("../../web/public", import.meta.url));

interface Fixture {
  paths: ProfilePaths;
  catalog: CatalogSet;
  cleanup(): void;
}

function ptTarget(): Target {
  return {
    targetId: "pt-texto",
    statement: "Responder, com o texto fechado, às perguntas de interpretação.",
    domainId: LANGUAGE_PT_ID,
    domainVersion: LANGUAGE_PT_VERSION,
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: {
      kind: "interpretation",
      sourceId: SOURCE_ID,
      chapterOrd: 1,
      category: "reconhecer",
      itemIds: ["pt-1", "pt-2", "pt-3", "pt-4"],
      criticalItemId: "pt-5",
    },
  };
}

function makeFixture(): Fixture {
  const dataDir = mkdtempSync(join(tmpdir(), "learning-os-view-dispatch-"));
  const paths = profilePaths(dataDir, "default");
  ensureProfile(paths);

  const evidence = new SqliteEvidenceStore(paths.evidenceDb);
  try {
    evidence.addProfile({
      profileId: PROFILE_ID,
      title: "ENADE 2026 — Engenharia de Computação",
      board: "INEP/ENADE",
      year: 2026,
      durationMinutes: 240,
      optionsPerQuestion: 5,
      sections: [{ id: "ce", label: "Componente Específico", kind: "multiple_choice", count: 30 }],
      knowledge: [{ skill: "redes", label: "Redes de computadores" }],
    });
    evidence.addSource({
      sourceId: SOURCE_ID,
      hash: "hash-texto-apoio",
      role: "primary",
      authority: 1,
      lineage: "independent",
      title: "Texto de apoio",
      edition: "1ª",
      pages: 4,
    });
    evidence.addBlocks(SOURCE_ID, [
      { blockId: "bloco-1", locator: "§1", verbatim: TEXT, extractionConfidence: "high" },
    ]);
    evidence.addListeningSegment({
      segmentId: SEGMENT_ID,
      lang: "en",
      url: "https://www.youtube.com/watch?v=abc123",
      startSec: 45,
      endSec: 150,
      title: "Tidal power",
      level: "B1",
      transcriptSourceId: SOURCE_ID,
    });
    evidence.addListeningItems([
      { itemId: "listening-1", segmentId: SEGMENT_ID, prompt: "Ditado.", key: { answer: TEXT }, quote: TEXT },
    ]);
  } finally {
    evidence.close();
  }

  const learner = new SqliteLearnerStore(paths.learnerDb);
  learner.close();

  // The page opens every area on a live profile; a visible source keeps the
  // Caderno open, and a named session is what `study.current` needs to answer.
  writeFileSync(
    join(paths.dir, ".web-state.json"),
    `${JSON.stringify({
      phase: "ClosedAttempt",
      sourceVisibility: "visible",
      sessionId: "sessao-fixture",
      targetId: "pt-texto",
      updatedAt: FIXED_NOW.toISOString(),
    })}\n`,
  );

  const catalog = loadCatalogSet();
  catalog.targets = [...catalog.targets, ptTarget()];

  return {
    paths,
    catalog,
    cleanup(): void {
      rmSync(dataDir, { recursive: true, force: true });
    },
  };
}

interface Answer {
  status: number;
  view?: View;
  error?: string;
}

/** Exactly what `GET /api/view/<area>` does: 200 and a payload, or the error. */
function answer(fixture: Fixture, area: ViewArea): Answer {
  try {
    return { status: 200, view: loadView(fixture.paths, area, { catalog: fixture.catalog, now: FIXED_NOW }) };
  } catch (error) {
    const status = (error as { status?: unknown }).status;
    return {
      status: typeof status === "number" ? status : 500,
      error: error instanceof Error ? error.message : String(error),
    };
  }
}

// The shapes the page uses to name a view: a request path, a tab's `view`,
// the Configurações refresh ids and the menu's `AREA_VIEWS` values.
const VIEW_PATH = /\/api\/view\/([A-Za-z0-9._-]+)/gu;
const TAB_VIEW = /\bview:\s*"([A-Za-z0-9._-]+)"/gu;
const CONFIG_REFRESH = /\brefresh\(\s*"([A-Za-z0-9._-]+)"/gu;
const AREA_VIEWS_BLOCK = /const AREA_VIEWS = \{([\s\S]*?)\};/u;
const QUOTED = /"([A-Za-z0-9._-]+)"/gu;
/** Dots separate a sub-view; an empty segment comes from prose, not a request. */
const VIEW_ID = /^[A-Za-z0-9_-]+(?:\.[A-Za-z0-9_-]+)*$/u;
/** `/api/view/map` is a route of its own (`loadMapView`), not a dispatch area. */
const NOT_A_DISPATCH_VIEW = new Set(["map"]);

function scriptFiles(directory: string): string[] {
  return readdirSync(directory).flatMap((name) => {
    const path = join(directory, name);
    if (statSync(path).isDirectory()) return scriptFiles(path);
    return name.endsWith(".js") ? [path] : [];
  });
}

/** Every view id the client requests from the server. */
function clientViewIds(): string[] {
  const ids = new Set<string>();
  for (const file of scriptFiles(PUBLIC_DIR)) {
    const source = readFileSync(file, "utf8");
    for (const pattern of [VIEW_PATH, TAB_VIEW, CONFIG_REFRESH]) {
      for (const match of source.matchAll(pattern)) {
        const id = match[1];
        if (id !== undefined && VIEW_ID.test(id) && !NOT_A_DISPATCH_VIEW.has(id)) ids.add(id);
      }
    }
    const block = AREA_VIEWS_BLOCK.exec(source);
    if (block?.[1] !== undefined) {
      for (const match of block[1].matchAll(QUOTED)) {
        const id = match[1];
        if (id !== undefined && VIEW_ID.test(id)) ids.add(id);
      }
    }
  }
  return [...ids].sort();
}

describe("S-208 — the client's views are wired in the dispatcher", () => {
  it("concursos.estudar answers 200 with the selected profile", () => {
    const fixture = makeFixture();
    try {
      assert.equal(isViewArea("concursos.estudar"), true, "the Estudar sub-tab is a classified view area");

      const answered = answer(fixture, "concursos.estudar");
      assert.equal(answered.status, 200, `concursos.estudar answered ${answered.status}: ${answered.error ?? ""}`);

      const view = loadView(fixture.paths, "concursos.estudar", {
        catalog: fixture.catalog,
        id: PROFILE_ID,
        now: FIXED_NOW,
      }) as ConcursosEstudarView;
      assert.equal(view.area, "concursos.estudar");
      assert.equal(view.profile?.profileId, PROFILE_ID, "the view opens the concurso the client selected");
      assert.deepEqual(
        view.objects.map((object) => object.skill),
        ["redes"],
        "the edital's objects come from the profile",
      );
      assert.equal(view.search.available, false, "the server owns no model entry, so search stays unavailable");
      assert.ok(view.search.reason !== null, "and the page gets the reason to show");
    } finally {
      fixture.cleanup();
    }
  });

  it("every view id the client requests is answered by the dispatcher", () => {
    const ids = clientViewIds();
    assert.ok(ids.includes("concursos.estudar"), "the scan must see the Concursos › Estudar tab");
    assert.ok(ids.includes("provas.bancos"), "and the Provas › Bancos tab");

    const fixture = makeFixture();
    try {
      for (const id of ids) {
        assert.equal(isViewArea(id), true, `${id} is a view area the server must classify`);
        if (!isViewArea(id)) continue;
        const answered = answer(fixture, id);
        assert.equal(answered.status, 200, `${id} answered ${answered.status}: ${answered.error ?? ""}`);
      }
    } finally {
      fixture.cleanup();
    }
  });
});
