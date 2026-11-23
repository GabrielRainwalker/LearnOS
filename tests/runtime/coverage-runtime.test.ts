/**
 * S-97 runtime — `/coverage --course` restricts the report to one course.
 *
 * The Pi host is a small fake that records the command registration (as in the
 * S-70/S-72 runtime tests); the catalog loader, the SQLite evidence store and
 * the command are real. The report shows ids only, so it needs no source text
 * and is allowed in every phase.
 */
import assert from "node:assert/strict";
import { mkdirSync, mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
  };
  paths: { catalogDir: string };
  evidence: SqliteEvidenceStore;
}

interface CoverageModule {
  register(rt: FakeRuntime): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

const COURSE_ID = "coverage-course";
const IN_COURSE_TARGET = "coverage-course-bragg";
const OUTSIDE_TARGET = "coverage-outside-bragg";
const SOURCE_ID = "manual-xrd";

/** A profile overlay with one sourced target in the course and one outside it. */
function writeOverlay(dir: string): string {
  const catalogDir = join(dir, "catalog");
  mkdirSync(catalogDir, { recursive: true });
  writeFileSync(
    join(catalogDir, "coverage.json"),
    JSON.stringify({
      packId: crystallographyPack.id,
      version: crystallographyPack.version,
      targets: [
        {
          targetId: IN_COURSE_TARGET,
          statement: "Calcular d_hkl a partir da fonte indicada.",
          retention: "consultar",
          requiredSlots: ["closed_production"],
          hiddenCues: [],
          publicParameters: { a_nm: 0.4049, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
          discipline: "Cristalografia",
          skills: ["bragg-law"],
          sourceIds: [SOURCE_ID],
        },
        {
          targetId: OUTSIDE_TARGET,
          statement: "Alvo fora do percurso, sem fonte.",
          retention: "consultar",
          requiredSlots: ["closed_production"],
          hiddenCues: [],
          publicParameters: { a_nm: 0.3524, hkl: [2, 0, 0], wavelength_nm: 0.1542, order: 1 },
          discipline: "Cristalografia",
          skills: ["sem-fonte-skill"],
        },
      ],
      courses: [
        {
          courseId: COURSE_ID,
          title: "Percurso de cobertura",
          discipline: "Cristalografia",
          targets: [IN_COURSE_TARGET],
        },
      ],
    }),
    "utf8",
  );
  return catalogDir;
}

function seedSource(evidence: SqliteEvidenceStore): void {
  evidence.addSource({
    sourceId: SOURCE_ID,
    hash: "sha256-s97-manual",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Manual de XRD",
  });
  evidence.addBlocks(SOURCE_ID, [
    { blockId: "p1-1", locator: "p. 1 §1", verbatim: "Lei de Bragg.", extractionConfidence: "high" },
  ]);
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      hasUI: false,
      cwd: process.cwd(),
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

async function loadCoverage(): Promise<CoverageModule> {
  const url = new URL("../../extensions/learning-os/commands/sources/coverage.ts", import.meta.url).href;
  return (await import(url)) as CoverageModule;
}

describe("S-97 runtime — /coverage", () => {
  it("/coverage --course restricts the report to the course", async () => {
    const dir = mkdtempSync(join(tmpdir(), "learning-os-s97-coverage-"));
    const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
    try {
      const catalogDir = writeOverlay(dir);
      seedSource(evidence);

      const commands = new Map<string, CommandDefinition>();
      const rt: FakeRuntime = {
        pi: {
          registerCommand(name, definition) {
            commands.set(name, definition);
          },
        },
        paths: { catalogDir },
        evidence,
      };
      (await loadCoverage()).register(rt);

      const definition = commands.get("coverage");
      assert.ok(definition, "/coverage is registered");

      const ui = captureUi();
      await definition.handler(`--course ${COURSE_ID}`, ui.ctx);

      const message = ui.notifications.at(-1) ?? "";
      const lines = message.split("\n");
      assert.equal(lines[0], `Learning_OS: cobertura do catálogo — percurso '${COURSE_ID}'`);
      assert.ok(lines.includes("Alvos sem fontes: nenhum"), "the course target has an imported source");
      assert.ok(lines.includes("Fontes não importadas: nenhuma"));
      assert.ok(lines.includes("Habilidades sem cobertura: nenhuma"), "bragg-law is covered by the sourced target");
      assert.ok(lines.includes("Fontes importadas sem uso: nenhuma"), "the course references manual-xrd");
      assert.doesNotMatch(message, new RegExp(OUTSIDE_TARGET), "a target outside the course never appears");
      assert.doesNotMatch(message, /ponder-bragg-2theta/, "repository targets outside the course never appear");
    } finally {
      evidence.close();
      rmSync(dir, { recursive: true, force: true });
    }
  });
});
