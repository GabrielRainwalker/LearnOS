/**
 * S-82 runtime — `/explore`: free conversation, never inside a closed attempt.
 *
 * The Pi host is the small fake used by the other runtime tests; the harness,
 * the SQLite store, the commands and the hooks are the real modules. The
 * exploration state is deliberately memory-only, so every test builds it
 * through `/explore` instead of seeding it.
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { Harness } from "../../src/core/controller.ts";
import type { Target } from "../../src/core/types.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import { crystallographyPack } from "../../src/packs/crystallography/index.ts";
import type { SqliteEvidenceStore } from "../../src/state/evidence-store.ts";
import type { SqliteLearnerStore } from "../../src/state/learner-store.ts";

interface Paths {
  dataDir: string;
  profile: string;
  dir: string;
  learnerDb: string;
  evidenceDb: string;
  sourcesDir: string;
  figuresDir: string;
  notesDir: string;
  backupsDir: string;
  catalogDir: string;
  profileLocked: boolean;
}

interface CommandDefinition {
  description?: string;
  handler(args: string | undefined, ctx: unknown): Promise<void>;
}

type HookHandler = (event: unknown, ctx: unknown) => Promise<unknown> | unknown;

interface FakeRuntime {
  pi: {
    registerCommand(name: string, definition: CommandDefinition): void;
    on(event: string, handler: HookHandler): void;
    sendUserMessage(text: string): void;
    sendMessage(message: unknown, options?: unknown): void;
  };
  paths: Paths;
  store: SqliteLearnerStore;
  evidence: SqliteEvidenceStore;
  session: { harness: Harness; target: Target } | null;
  refreshUi(ctx: unknown): void;
  exploring?: { since: string; topic?: string } | null;
}

interface StoresModule {
  resolveDataPaths(env: Record<string, string | undefined>): Paths;
  openStores(paths: Paths): { store: SqliteLearnerStore; evidence: SqliteEvidenceStore };
}

interface RegisterModule {
  register(rt: FakeRuntime): void;
}

interface AdaptiveModule {
  registerAdaptiveCommands(rt: FakeRuntime): void;
}

interface WidgetModule {
  stateLine(rt: FakeRuntime): string;
}

interface CapturedUi {
  ctx: unknown;
  notifications: string[];
}

interface ToolCallDecision {
  block?: boolean;
  reason?: string;
}

const FIRST_TARGET = "ponder-bragg-2theta";
/** The canonical closed production of the Ponder fixture (docs/architecture). */
const CLOSED_ATTEMPT = "d = 0.2087 nm, θ = 21.68°, 2θ = 43.36°";

function catalogTarget(targetId: string): Target {
  const target = loadCatalogSet().targets.find((candidate) => candidate.targetId === targetId);
  assert.ok(target, `${targetId} is in the repository catalogs`);
  return target;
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

async function loadStores(): Promise<StoresModule> {
  const url = new URL("../../extensions/learning-os/stores.ts", import.meta.url).href;
  return (await import(url)) as StoresModule;
}

async function loadStudy(): Promise<RegisterModule> {
  const url = new URL("../../extensions/learning-os/commands/study.ts", import.meta.url).href;
  return (await import(url)) as RegisterModule;
}

async function loadStudyResume(): Promise<RegisterModule> {
  const url = new URL("../../extensions/learning-os/commands/study-resume.ts", import.meta.url).href;
  return (await import(url)) as RegisterModule;
}

async function loadAdaptive(): Promise<AdaptiveModule> {
  const url = new URL("../../extensions/learning-os/commands/adaptive/index.ts", import.meta.url).href;
  return (await import(url)) as AdaptiveModule;
}

async function loadHooks(): Promise<RegisterModule> {
  const url = new URL("../../extensions/learning-os/hooks.ts", import.meta.url).href;
  return (await import(url)) as RegisterModule;
}

async function loadWidget(): Promise<WidgetModule> {
  const url = new URL("../../extensions/learning-os/widget.ts", import.meta.url).href;
  return (await import(url)) as WidgetModule;
}

async function withRuntime(
  run: (context: {
    rt: FakeRuntime;
    commands: Map<string, CommandDefinition>;
    handlers: Map<string, HookHandler[]>;
    sent: string[];
    widget: WidgetModule;
  }) => Promise<void>,
): Promise<void> {
  const dir = mkdtempSync(join(tmpdir(), "learnos-explore-runtime-"));
  const stores = await loadStores();
  const paths = stores.resolveDataPaths({
    LEARNING_OS_DATA_DIR: dir,
    LEARNING_OS_PROFILE_DIR: dir,
  });
  const handles = stores.openStores(paths);

  const commands = new Map<string, CommandDefinition>();
  const handlers = new Map<string, HookHandler[]>();
  const sent: string[] = [];
  const rt: FakeRuntime = {
    pi: {
      registerCommand(name, definition) {
        commands.set(name, definition);
      },
      on(event, handler) {
        const list = handlers.get(event) ?? [];
        list.push(handler);
        handlers.set(event, list);
      },
      sendUserMessage: (text) => {
        sent.push(text);
      },
      sendMessage: () => {},
    },
    paths,
    store: handles.store,
    evidence: handles.evidence,
    session: null,
    refreshUi: () => {},
  };

  // The index composition order: hooks, then commands, then the adaptive lane.
  (await loadHooks()).register(rt);
  (await loadStudy()).register(rt);
  (await loadStudyResume()).register(rt);
  (await loadAdaptive()).registerAdaptiveCommands(rt);
  const widget = await loadWidget();

  try {
    await run({ rt, commands, handlers, sent, widget });
  } finally {
    handles.store.close();
    handles.evidence.close();
    rmSync(dir, { recursive: true, force: true });
  }
}

function command(commands: Map<string, CommandDefinition>, name: string): CommandDefinition {
  const definition = commands.get(name);
  assert.ok(definition, `/${name} is registered`);
  return definition;
}

function hook(handlers: Map<string, HookHandler[]>, event: string): HookHandler {
  const list = handlers.get(event) ?? [];
  assert.equal(list.length, 1, `the extension registers one '${event}' hook`);
  return list[0] as HookHandler;
}

function attachedSession(rt: FakeRuntime): { harness: Harness; target: Target } {
  // The cast undoes the narrowing left by an earlier `assert.equal(rt.session, null)`.
  const session = rt.session as { harness: Harness; target: Target } | null;
  assert.ok(session, "an exercise is attached");
  return session;
}

/** A genuine visible-source state: one slot filled, a hint in force, phase Input. */
function exerciseWithHistory(rt: FakeRuntime, target: Target, sessionId: string): Harness {
  const harness = Harness.begin(crystallographyPack, rt.store, sessionId, target);
  harness.acceptTurn({
    phase: "Target",
    actionKind: "attempt",
    instruction: "Apresente a conta completa da tentativa.",
    sourceVisibility: "visible",
    hintLevel: "none",
    diagnosis: null,
  });
  harness.submitAttempt(CLOSED_ATTEMPT);
  harness.acceptTurn({
    phase: "Diagnose",
    actionKind: "hint",
    instruction: "Pense de novo na relação entre o espaçamento e o ângulo.",
    sourceVisibility: "hidden",
    hintLevel: "H1",
    diagnosis: "sem_execucao",
  });
  harness.acceptTurn({
    phase: "Intervene",
    actionKind: "read",
    instruction: "Releia o bloco indicado sobre a relação entre espaçamento e ângulo.",
    sourceVisibility: "hidden",
    hintLevel: "none",
    diagnosis: "sem_execucao",
  });
  return harness;
}

describe("S-82 runtime — /explore", () => {
  it("/explore is refused while the source is closed", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const target = catalogTarget(FIRST_TARGET);
      const harness = Harness.begin(crystallographyPack, rt.store, "s-explore-closed", target);
      harness.closeSource();
      rt.session = { harness, target };
      const before = harness.snapshot();
      const ui = captureUi();

      await command(commands, "explore").handler("", ui.ctx);

      assert.match(ui.notifications.at(-1) ?? "", /termine ou feche a tentativa antes/);
      assert.ok(rt.session, "the closed attempt stays attached");
      assert.deepEqual(rt.session?.harness.snapshot(), before, "the closed attempt is untouched");
      assert.equal(rt.exploring ?? null, null, "exploration never starts around a closed attempt");
    });
  });

  it("messages during exploration are never recorded as attempts and fill no slot", async () => {
    await withRuntime(async ({ rt, commands, handlers, widget }) => {
      const target = catalogTarget(FIRST_TARGET);
      rt.session = { harness: Harness.begin(crystallographyPack, rt.store, "s-explore-input", target), target };
      const before = rt.store.load("s-explore-input");
      assert.ok(before);
      const ui = captureUi();

      await command(commands, "explore").handler("difração", ui.ctx);
      assert.ok(rt.exploring, "exploration started");
      assert.equal(rt.session, null, "the exercise is detached while exploring");
      assert.equal(widget.stateLine(rt), "Modo exploração ativo.\n↳ Voltar ao tutor guiado: /explore stop");

      const result = await hook(handlers, "input")({ text: "por que o 2θ é o dobro de θ?" }, ui.ctx);

      assert.equal(result, undefined, "the hook passes the text through untouched");
      const after = rt.store.load("s-explore-input");
      assert.ok(after, "the detached exercise is still on disk");
      assert.equal(after.attempts.length, before.attempts.length, "the message is not recorded as an attempt");
      assert.deepEqual(after.slots, before.slots, "no slot is filled");
    });
  });

  it("/explore detaches the exercise and /study-resume restores it with phase, hint and slots", async () => {
    await withRuntime(async ({ rt, commands }) => {
      const target = catalogTarget(FIRST_TARGET);
      const harness = exerciseWithHistory(rt, target, "s-explore-detach");
      rt.session = { harness, target };
      const before = harness.snapshot();
      assert.equal(before.phase, "Input");
      assert.equal(before.sourceVisibility, "visible");
      assert.equal(before.hintLevel, "H1");
      assert.deepEqual(
        before.slots.map((slot) => slot.slot),
        ["closed_production"],
      );
      const ui = captureUi();

      await command(commands, "explore").handler("simetria", ui.ctx);

      assert.equal(rt.session, null, "the exercise is detached");
      assert.equal(rt.exploring?.topic, "simetria", "exploration remembers its topic");
      assert.ok(rt.exploring?.since, "exploration records when it started");
      assert.equal(rt.store.load("s-explore-detach")?.phase, before.phase, "the exercise stays in SQLite");

      await command(commands, "study-resume").handler("", ui.ctx);

      const resumed = attachedSession(rt);
      const restored = resumed.harness.snapshot();
      assert.equal(restored.sessionId, before.sessionId);
      assert.equal(restored.phase, before.phase, "the phase is restored");
      assert.equal(restored.hintLevel, before.hintLevel, "the hint in force is restored");
      assert.deepEqual(restored.slots, before.slots, "the filled slots are restored");
      assert.equal(rt.exploring ?? null, null, "exploration ends when the exercise returns");
    });
  });

  it("tutor_turn is refused with not_in_exercise while exploring", async () => {
    await withRuntime(async ({ rt, commands, handlers }) => {
      const ui = captureUi();
      await command(commands, "explore").handler("", ui.ctx);
      assert.ok(rt.exploring);

      const decision = (await hook(handlers, "tool_call")({ toolName: "tutor_turn" }, ui.ctx)) as
        | ToolCallDecision
        | undefined;

      assert.equal(decision?.block, true, "the call is vetoed, not accepted without an exercise");
      assert.match(decision?.reason ?? "", /not_in_exercise/);

      const status = (await hook(handlers, "tool_result")({ toolName: "study_status" }, ui.ctx)) as {
        details?: unknown;
      };
      assert.deepEqual(status.details, { mode: "explore" }, "study_status reports the exploration mode");
    });
  });

  it("/study ends exploration and starts the target", async () => {
    await withRuntime(async ({ rt, commands, sent }) => {
      const ui = captureUi();
      await command(commands, "explore").handler("", ui.ctx);
      assert.ok(rt.exploring, "exploration started");

      await command(commands, "study").handler(FIRST_TARGET, ui.ctx);

      assert.equal(rt.exploring ?? null, null, "exploration ends when a target starts");
      assert.equal(rt.session?.target.targetId, FIRST_TARGET, "the target starts");
      assert.match(sent.at(-1) ?? "", new RegExp(`Novo alvo ${FIRST_TARGET}`), "it starts exactly like /study");
    });
  });
});
