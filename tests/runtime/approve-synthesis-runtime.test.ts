/**
 * S-89 runtime — `/approve-synthesis` and `/reject-synthesis`.
 *
 * The command, the SQLite stores and the catalog overlay are real; Pi is a
 * small fake that records the handlers, as in the S-85 runtime test. No model
 * is involved: the review only reads statements and the locators of the blocks
 * they cite, never the block text.
 */
import assert from "node:assert/strict";
import { existsSync, mkdirSync, mkdtempSync, readdirSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import { SqliteEvidenceStore, type SynthesisVersion } from "../../src/state/evidence-store.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import type { ProfilePaths } from "../../src/state/profiles.ts";

const TARGET_ID = "synth-bragg-review";
const OTHER_TARGET_ID = "synth-bragg-other";
const CLEAN_CLAIM = "claim-clean";
const FLAGGED_CLAIM = "claim-flagged";
const CLEAN_TEXT = "O ângulo de difração cresce com o espaçamento entre planos.";
const FLAGGED_TEXT = "A ordem de difração é sempre um número inteiro.";
const SOURCE_TEXT = "A Lei de Bragg relaciona o ângulo de difração com o espaçamento entre planos.";

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

interface Paths extends ProfilePaths {
  dataDir: string;
  profileLocked: boolean;
}

interface FakeRuntime {
  pi: { registerCommand(name: string, definition: CommandDefinition): void };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(): void;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

interface Module {
  register(runtime: FakeRuntime): void;
}

function target(targetId: string = TARGET_ID): Target {
  return {
    targetId,
    statement: "Relacionar a Lei de Bragg com o espaçamento entre planos e o ângulo de difração.",
    domainId: crystallographyPack.id,
    domainVersion: crystallographyPack.version,
    retention: "consultar",
    requiredSlots: ["closed_production"],
    hiddenCues: [],
    publicParameters: { material: "Cu", wavelength_nm: 0.1542 },
    sourceIds: ["manual", "notes"],
  };
}

function withTempDir(run: (dir: string) => Promise<void>): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-s89-approve-"));
  return run(dir).finally(() => rmSync(dir, { recursive: true, force: true }));
}

function openRuntime(dir: string): FakeRuntime {
  const catalogDir = join(dir, "catalog");
  mkdirSync(catalogDir, { recursive: true });
  writeFileSync(
    join(catalogDir, "overlay.json"),
    JSON.stringify({
      packId: crystallographyPack.id,
      version: crystallographyPack.version,
      targets: [target(), target(OTHER_TARGET_ID)],
      courses: [],
    }),
  );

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
      verbatim: SOURCE_TEXT,
      extractionConfidence: "high",
    },
  ]);
  evidence.addSource({
    sourceId: "notes",
    hash: "sha256:notes",
    role: "notes",
    authority: 2,
    lineage: "independent",
  });
  evidence.addBlocks("notes", [
    {
      blockId: "n1-1",
      locator: "nota 1",
      verbatim: "A ordem de difração é um número inteiro.",
      extractionConfidence: "medium",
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

/** One clean statement and one that the store later marks as flagged. */
function addDraft(rt: FakeRuntime, targetId: string = TARGET_ID, suffix: string = ""): SynthesisVersion {
  return rt.evidence.addSynthesisDraft({
    targetId,
    helperModel: "stub/synthesize",
    statements: [
      {
        claimId: `${CLEAN_CLAIM}${suffix}`,
        text: CLEAN_TEXT,
        evidence: [{ sourceId: "manual", blockId: "p1-1", relation: "supports" }],
      },
      {
        claimId: `${FLAGGED_CLAIM}${suffix}`,
        text: FLAGGED_TEXT,
        evidence: [{ sourceId: "notes", blockId: "n1-1", relation: "supports" }],
      },
    ],
  });
}

function bindClosedSession(rt: FakeRuntime): void {
  const bound = target();
  const harness = Harness.begin(crystallographyPack, rt.store, "s89-hidden", bound);
  harness.closeSource();
  rt.session = { harness, target: bound };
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

async function commandsFor(rt: FakeRuntime): Promise<Map<string, CommandDefinition>> {
  const commands = new Map<string, CommandDefinition>();
  rt.pi.registerCommand = (name, definition) => {
    commands.set(name, definition);
  };
  const url = new URL("../../extensions/learning-os/commands/sources/approve-synthesis.ts", import.meta.url).href;
  const module = (await import(url)) as Module;
  module.register(rt);
  return commands;
}

async function runCommand(
  commands: Map<string, CommandDefinition>,
  name: string,
  ui: CapturedUi,
  args: string,
): Promise<void> {
  const command = commands.get(name);
  assert.ok(command, `the ${name} command was registered`);
  await command.handler(args, ui.ctx);
}

function lastMessage(ui: CapturedUi): string {
  return ui.notifications.at(-1) ?? "";
}

function notesText(notesDir: string): string {
  if (!existsSync(notesDir)) return "";
  return readdirSync(notesDir)
    .filter((name) => name.endsWith(".md"))
    .map((name) => readFileSync(join(notesDir, name), "utf8"))
    .join("\n");
}

describe("S-89 runtime — /approve-synthesis", () => {
  it("the review lists each statement with status and locators and marks flagged ones", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const draft = addDraft(rt);
      rt.evidence.setSupportStatus(FLAGGED_CLAIM, "conflict");
      const ui = captureUi();
      try {
        const commands = await commandsFor(rt);
        await runCommand(commands, "approve-synthesis", ui, draft.synthesisId);
        const message = lastMessage(ui);
        const lines = message.split("\n");

        assert.ok(
          lines.includes(`1. ${CLEAN_TEXT} — single_source · manual p. 1, §1`),
          "the clean statement is one line with status and locator",
        );
        assert.ok(
          lines.includes(`2. ${FLAGGED_TEXT} — conflict · notes nota 1 ⚠`),
          "the flagged statement carries the warning mark",
        );
        assert.match(message, new RegExp(`Síntese ${draft.synthesisId}`));
        assert.match(message, /2 afirmações \(1 marcada\)/);
        assert.match(message, new RegExp(`/approve-synthesis ${draft.synthesisId} --confirm`));
        assert.match(message, new RegExp(`/approve-synthesis ${draft.synthesisId} --confirm --accept-flagged`));
        assert.match(message, new RegExp(`/reject-synthesis ${draft.synthesisId}`));
        assert.ok(!message.includes(SOURCE_TEXT), "the review never shows block text");
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("approval without --accept-flagged is refused when a statement is flagged", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const draft = addDraft(rt);
      rt.evidence.setSupportStatus(FLAGGED_CLAIM, "conflict");
      const ui = captureUi();
      try {
        const commands = await commandsFor(rt);
        await runCommand(commands, "approve-synthesis", ui, `${draft.synthesisId} --confirm`);

        assert.equal(lastMessage(ui), "a versão tem afirmações marcadas; revise e use --accept-flagged");
        const stored = rt.evidence.getSynthesis(draft.synthesisId);
        assert.equal(stored?.status, "draft", "a refused approval decides nothing");
        assert.equal(stored?.decidedAt, null);
        assert.equal(rt.evidence.latestApproved(TARGET_ID), null);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("a confirmed approval freezes the version; a second decision is refused", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const draft = addDraft(rt);
      const ui = captureUi();
      try {
        const commands = await commandsFor(rt);
        await runCommand(commands, "approve-synthesis", ui, `${draft.synthesisId} --confirm`);

        const approved = rt.evidence.getSynthesis(draft.synthesisId);
        assert.equal(approved?.status, "approved");
        assert.equal(typeof approved?.decidedAt, "string");
        assert.equal(approved?.flaggedAccepted, false);
        assert.equal(rt.evidence.latestApproved(TARGET_ID)?.synthesisId, draft.synthesisId);

        await runCommand(commands, "approve-synthesis", ui, `${draft.synthesisId} --confirm`);
        assert.match(lastMessage(ui), /já foi decidida/);

        await runCommand(commands, "reject-synthesis", ui, `${draft.synthesisId} "não serve mais"`);
        assert.match(lastMessage(ui), /já foi decidida/);
        assert.deepEqual(rt.evidence.getSynthesis(draft.synthesisId), approved, "the version stays frozen");
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("reject stores the reason and the version is never approved later", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const draft = addDraft(rt);
      const ui = captureUi();
      try {
        const commands = await commandsFor(rt);
        await runCommand(commands, "reject-synthesis", ui, `${draft.synthesisId} "não cobre a ordem de difração"`);

        const rejected = rt.evidence.getSynthesis(draft.synthesisId);
        assert.equal(rejected?.status, "rejected");
        assert.equal(typeof rejected?.decidedAt, "string");
        assert.equal(rt.evidence.latestApproved(TARGET_ID), null);

        const notes = notesText(rt.paths.notesDir);
        assert.match(notes, new RegExp(draft.synthesisId), "the note names the version");
        assert.match(notes, /não cobre a ordem de difração/, "the reason is stored as a note");
        assert.match(notes, /rejeitada/);

        await runCommand(commands, "approve-synthesis", ui, `${draft.synthesisId} --confirm`);
        assert.match(lastMessage(ui), /já foi decidida/);
        assert.equal(rt.evidence.getSynthesis(draft.synthesisId)?.status, "rejected");
        assert.equal(rt.evidence.latestApproved(TARGET_ID), null, "a rejected version never becomes approved");
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("while the source is closed the review hides statement text", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const draft = addDraft(rt);
      rt.evidence.setSupportStatus(FLAGGED_CLAIM, "conflict");
      bindClosedSession(rt);
      const ui = captureUi();
      try {
        assert.ok(rt.session, "the exercise is bound");
        assert.equal(rt.session.harness.snapshot().sourceVisibility, "hidden");
        const commands = await commandsFor(rt);
        await runCommand(commands, "approve-synthesis", ui, draft.synthesisId);
        const message = lastMessage(ui);

        assert.ok(!message.includes(CLEAN_TEXT), "the clean statement text is hidden");
        assert.ok(!message.includes(FLAGGED_TEXT), "the flagged statement text is hidden");
        assert.ok(!message.includes("p. 1, §1"), "only ids and counts are listed");
        assert.match(message, new RegExp(draft.synthesisId));
        assert.match(message, /claim-clean/);
        assert.match(message, /claim-flagged/);
        assert.match(message, /1 bloco/);
        assert.match(message, /abra a fonte para revisar/);
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });

  it("without an id it lists the drafts of the current target, or of every target", async () => {
    await withTempDir(async (dir) => {
      const rt = openRuntime(dir);
      const draft = addDraft(rt);
      const other = addDraft(rt, OTHER_TARGET_ID, "-other");
      const ui = captureUi();
      try {
        const commands = await commandsFor(rt);
        await runCommand(commands, "approve-synthesis", ui, "");
        const all = lastMessage(ui);
        assert.match(all, new RegExp(draft.synthesisId));
        assert.match(all, new RegExp(other.synthesisId));
        assert.match(all, new RegExp(TARGET_ID));
        assert.match(all, new RegExp(OTHER_TARGET_ID));

        bindClosedSession(rt);
        await runCommand(commands, "approve-synthesis", ui, "");
        const current = lastMessage(ui);
        assert.match(current, new RegExp(draft.synthesisId));
        assert.ok(!current.includes(other.synthesisId), "with an exercise loaded only its target is listed");
      } finally {
        rt.store.close();
        rt.evidence.close();
      }
    });
  });
});
