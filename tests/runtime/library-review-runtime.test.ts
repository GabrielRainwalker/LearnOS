/**
 * S-85 runtime — `/library review` drives the pending proposals of one source.
 *
 * The library command, the SQLite stores, `loadCatalogSet` and the profile
 * overlay files are real; Pi itself is a small fake that records the handlers,
 * as in the S-84 runtime test. No model is involved: the command never reads
 * block text and does not call a helper.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import type { Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

interface Paths extends ProfilePaths {
  dataDir: string;
  profileLocked: boolean;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface FakeRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: null;
  refreshUi(): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

interface Module {
  register(runtime: FakeRuntime): void;
}

const PROPOSAL_ID = "prop-nickel-222";
const OVERLAY_FILE = `manual.${crystallographyPack.id}.json`;

function target(overrides: Partial<Target> = {}): Target {
  return {
    targetId: "proposed-nickel-222",
    statement: "Calcular d_hkl, θ e 2θ do Ni (222) pela Lei de Bragg",
    domainId: crystallographyPack.id,
    domainVersion: crystallographyPack.version,
    retention: "fluente",
    requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
    hiddenCues: ["Bragg"],
    publicParameters: { material: "Ni", a_nm: 0.3524, hkl: [2, 2, 2], wavelength_nm: 0.1542, order: 1 },
    discipline: "Cristalografia",
    skills: ["dhkl-cubic", "bragg-law"],
    deps: ["ponder-bragg-2theta"],
    sourceIds: ["manual"],
    ...overrides,
  };
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s85-review-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function openRuntime(dir: string): FakeRuntime {
  const catalogDir = join(dir, "catalog");
  mkdirSync(catalogDir, { recursive: true });

  const evidence = new SqliteEvidenceStore(join(dir, "evidence.sqlite"));
  evidence.addSource({
    sourceId: "manual",
    hash: "sha256:manual",
    role: "primary",
    authority: 1,
    lineage: "independent",
    title: "Manual de XRD",
    pages: 1,
  });
  evidence.addBlocks("manual", [
    {
      blockId: "p1-1",
      locator: "p. 1, §1",
      verbatim: "A Lei de Bragg relaciona o ângulo com o espaçamento.",
      extractionConfidence: "high",
    },
    {
      blockId: "p1-2",
      locator: "p. 1, §2",
      verbatim: "O espaçamento cúbico depende dos índices de Miller.",
      extractionConfidence: "high",
    },
  ]);

  return {
    pi: { registerCommand: () => {} },
    paths: {
      dataDir: dir,
      dir,
      profile: "default",
      profileLocked: true,
      learnerDb: join(dir, "learner.sqlite"),
      evidenceDb: join(dir, "evidence.sqlite"),
      sourcesDir: join(dir, "sources"),
      figuresDir: join(dir, "figures"),
      notesDir: join(dir, "notes"),
      backupsDir: join(dir, "backups"),
      catalogDir,
    },
    store: new SqliteLearnerStore(join(dir, "learner.sqlite")),
    evidence,
    session: null,
    refreshUi: () => {},
  };
}

function addPending(rt: FakeRuntime, proposed: Target = target()): void {
  rt.evidence.addProposal({
    proposalId: PROPOSAL_ID,
    sourceId: "manual",
    fromBlocks: ["p1-1", "p1-2"],
    target: proposed,
    uncertainty: "medium",
    rationale: "O bloco enuncia a lei para uma célula cúbica.",
    helperModel: "stub/classify",
  });
}

function captureUi(): CapturedUi {
  const notifications: string[] = [];
  return {
    notifications,
    ctx: {
      ui: {
        notify: (message: string) => {
          notifications.push(message);
        },
      },
    },
  };
}

async function loadModule(path: string): Promise<Module> {
  const url = new URL(`../../extensions/learning-os/${path}`, import.meta.url).href;
  return (await import(url)) as Module;
}

/** Registers `/library` and `/study`, returns their handlers by command name. */
async function commandsFor(rt: FakeRuntime): Promise<Map<string, CommandDefinition>> {
  const commands = new Map<string, CommandDefinition>();
  rt.pi.registerCommand = (name, definition) => {
    commands.set(name, definition);
  };
  await (await loadModule("commands/sources/library.ts")).register(rt);
  await (await loadModule("commands/study.ts")).register(rt);
  return commands;
}

async function runReview(commands: Map<string, CommandDefinition>, ui: CapturedUi, args: string): Promise<void> {
  const library = commands.get("library");
  assert.ok(library, "the library command was registered");
  await library.handler(`review ${args}`, ui.ctx);
}

function overlayPath(rt: FakeRuntime): string {
  return join(rt.paths.catalogDir, OVERLAY_FILE);
}

describe("S-85 runtime — /library review", () => {
  it("approve writes the target into the profile catalog and /study lists it", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      addPending(rt);
      const ui = captureUi();
      try {
        const commands = await commandsFor(rt);
        await runReview(commands, ui, "manual approve");

        assert.equal(existsSync(overlayPath(rt)), true, "the overlay file was written");
        const document = JSON.parse(readFileSync(overlayPath(rt), "utf8")) as {
          packId: string;
          targets: Target[];
        };
        assert.equal(document.packId, crystallographyPack.id);
        assert.equal(document.targets.length, 1);
        assert.equal(document.targets[0]?.targetId, "proposed-nickel-222");

        const decided = rt.evidence.getProposal(PROPOSAL_ID);
        assert.equal(decided?.status, "approved");
        assert.equal(typeof decided?.decidedAt, "string", "the decision time is stored");

        const catalog = loadCatalogSet(rt.paths.catalogDir);
        assert.ok(catalog.targets.some((entry) => entry.targetId === "proposed-nickel-222"));

        const study = commands.get("study");
        assert.ok(study, "the study command was registered");
        await study.handler("", ui.ctx);
        const listing = ui.notifications.at(-1) ?? "";
        assert.match(listing, /proposed-nickel-222/);
        assert.match(listing, /Calcular d_hkl/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("an approval that would break catalog validation writes nothing and stays pending", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      addPending(rt, target({ deps: ["missing-target"] }));
      const ui = captureUi();
      try {
        const commands = await commandsFor(rt);
        await runReview(commands, ui, "manual approve");

        assert.equal(existsSync(overlayPath(rt)), false, "no overlay file was written");
        assert.deepEqual(readdirSync(rt.paths.catalogDir), [], "the catalog directory is untouched");
        const proposal = rt.evidence.getProposal(PROPOSAL_ID);
        assert.equal(proposal?.status, "pending");
        assert.equal(proposal?.decidedAt, null);
        assert.match(ui.notifications.at(-1) ?? "", /missing-target/);
        assert.match(ui.notifications.at(-1) ?? "", /continua pendente/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("reject keeps the proposal as rejected with its reason", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      addPending(rt);
      const ui = captureUi();
      try {
        const commands = await commandsFor(rt);
        await runReview(commands, ui, 'manual reject "fonte fraca"');

        const proposal = rt.evidence.getProposal(PROPOSAL_ID);
        assert.equal(proposal?.status, "rejected");
        assert.equal(typeof proposal?.decidedAt, "string");
        assert.match(proposal?.rationale ?? "", /O bloco enuncia a lei/);
        assert.match(proposal?.rationale ?? "", /fonte fraca/);
        assert.equal(existsSync(overlayPath(rt)), false, "rejecting writes no catalog file");
        assert.match(ui.notifications.at(-1) ?? "", /nenhuma proposta pendente/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("edit changes the pending payload before approval", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      addPending(rt);
      const ui = captureUi();
      try {
        const commands = await commandsFor(rt);

        await runReview(commands, ui, "manual edit skills dhkl-cubic, two-theta");
        let proposal = rt.evidence.getProposal(PROPOSAL_ID);
        assert.deepEqual(proposal?.target.skills, ["dhkl-cubic", "two-theta"]);
        assert.equal(proposal?.status, "pending", "editing does not decide");

        await runReview(commands, ui, 'manual edit statement "Enunciado revisto pelo aprendiz"');
        proposal = rt.evidence.getProposal(PROPOSAL_ID);
        assert.equal(proposal?.target.statement, "Enunciado revisto pelo aprendiz");
        assert.match(ui.notifications.at(-1) ?? "", /Enunciado revisto pelo aprendiz/, "the proposal is shown again");

        await runReview(commands, ui, "manual approve");
        const document = JSON.parse(readFileSync(overlayPath(rt), "utf8")) as { targets: Target[] };
        assert.equal(document.targets.length, 1);
        assert.equal(document.targets[0]?.statement, "Enunciado revisto pelo aprendiz");
        assert.deepEqual(document.targets[0]?.skills, ["dhkl-cubic", "two-theta"]);
        assert.equal(rt.evidence.getProposal(PROPOSAL_ID)?.status, "approved");
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });
});
