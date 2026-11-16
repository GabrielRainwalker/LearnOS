/**
 * S-34 — the varied item's public parameters reach the learner and the tutor.
 *
 * The pack replaces `currentItem` on an accepted `vary`; before this spec the
 * widget, `study_status` and the `<learning_os_state>` injection still showed
 * only the original `target.statement`. The extension, the tool, the SQLite
 * store and the harness are real; only the model is scripted.
 *
 * Skipped by default because it needs the Pi coding agent installed. Run with:
 *   LEARNING_OS_RUNTIME_TESTS=1 npm run test:runtime
 */
import assert from "node:assert/strict";
import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { describe, it } from "node:test";

import { type Clock, Harness } from "../../src/core/controller.ts";
import type { CurrentItem, ExerciseState, HintLevel, Phase, Target } from "../../src/core/types.ts";
import { crystallographyPack, expectedValues, readParameters } from "../../src/packs/crystallography/index.ts";
import { SqliteLearnerStore } from "../../src/state/learner-store.ts";
import {
  createStubModel,
  loadPiRuntime,
  openLearningOsSession,
  type RuntimeSession,
  runAndSettle,
  type StubStep,
} from "./stub-model.ts";

const RUNTIME = process.env["LEARNING_OS_RUNTIME_TESTS"] === "1";

const TARGET_ID = "ponder-bragg-2theta";
/** 2θ is wrong, so the harness moves to Diagnose, where `vary` is authorized. */
const WRONG_ANSWER = "d = 0.2087 nm, θ = 21.68°, 2θ = 41.361°";

const ORIENT: StubStep = {
  kind: "text",
  text: "Qual é a pergunta condutora e qual bloco ler primeiro?",
};

const DIAGNOSE: StubStep = {
  kind: "text",
  text: "Vamos diagnosticar o erro.",
};

const VARY_TURN = {
  phase: "Diagnose" as const,
  actionKind: "vary" as const,
  instruction: "Resolva o novo item com a fonte fechada.",
  sourceVisibility: "hidden" as const,
  hintLevel: "none" as const,
  diagnosis: null,
};

interface ToolResult {
  content: Array<{ type: string; text?: string }>;
  details?: unknown;
}

interface ToolDefinition {
  execute(
    id: string,
    params: Record<string, unknown>,
    signal: undefined,
    onUpdate: undefined,
    ctx: unknown,
  ): Promise<ToolResult>;
}

interface StudyStatusView {
  target: string;
  currentItem?: CurrentItem;
  phase: Phase;
  hintLevel: HintLevel;
  sourceVisibility: string;
}

interface CapturedUi {
  ctx: unknown;
  widgets: string[][];
  notifications: string[];
}

const plainUi = {
  hasUI: false,
  cwd: process.cwd(),
  ui: {
    setStatus: () => {},
    setWidget: () => {},
    notify: () => {},
  },
};

function captureUi(): CapturedUi {
  const widgets: string[][] = [];
  const notifications: string[] = [];
  const ctx = {
    hasUI: true,
    cwd: process.cwd(),
    ui: {
      setStatus: () => {},
      setWidget: (_key: string, lines: string[]) => {
        widgets.push([...lines]);
      },
      notify: (text: string) => {
        notifications.push(text);
      },
    },
  };
  return { ctx, widgets, notifications };
}

function readState(dataDir: string): ExerciseState {
  const store = new SqliteLearnerStore(join(dataDir, "learner.sqlite"));
  try {
    const persisted = store.listSessions();
    assert.equal(persisted.length, 1, "the extension persisted exactly one session");
    const sessionId = persisted[0]?.sessionId;
    assert.ok(sessionId, "the persisted session has an id");
    const state = store.load(sessionId);
    assert.ok(state, "the persisted session loads");
    return state;
  } finally {
    store.close();
  }
}

function textOf(result: ToolResult): string {
  return result.content.map((block) => block.text ?? "").join("\n");
}

function toolDefinition(session: RuntimeSession, name: string): ToolDefinition {
  const definition = (
    session as unknown as {
      getToolDefinition(name: string): ToolDefinition | undefined;
    }
  ).getToolDefinition(name);
  assert.ok(definition, `${name} is registered`);
  return definition;
}

/** Every string leaf of a model request, joined: the injected state is text. */
function requestText(request: unknown): string {
  const parts: string[] = [];
  const visit = (value: unknown): void => {
    if (typeof value === "string") parts.push(value);
    else if (Array.isArray(value)) for (const entry of value) visit(entry);
    else if (value && typeof value === "object") for (const entry of Object.values(value)) visit(entry);
  };
  visit(request);
  return parts.join("\n");
}

function compact(parameters: Readonly<Record<string, unknown>>): string {
  return Object.entries(parameters)
    .map(([key, value]) => `${key}=${Array.isArray(value) ? value.map((v) => String(v)).join(",") : String(value)}`)
    .join(" ");
}

interface OpenSession {
  dataDir: string;
  stub: Awaited<ReturnType<typeof createStubModel>>;
  session: RuntimeSession;
  original: Readonly<Record<string, unknown>>;
}

/** Opens a real Pi session and drives it to Diagnose with one wrong attempt. */
async function openDiagnosedSession(prefix: string): Promise<OpenSession> {
  const dataDir = mkdtempSync(join(tmpdir(), prefix));
  const { pi, ai } = await loadPiRuntime();
  const stub = await createStubModel({ pi, ai }, { dataDir, responses: [ORIENT, DIAGNOSE] });
  const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
  assert.deepEqual(errors, []);
  await runAndSettle(session, () => session.prompt(`/study ${TARGET_ID}`));
  await session.prompt("/close");
  await runAndSettle(session, () => session.prompt(WRONG_ANSWER));

  const state = readState(dataDir);
  assert.equal(state.phase, "Diagnose", "the wrong attempt opened the diagnose phase");
  return { dataDir, stub, session, original: state.target.publicParameters };
}

function closeSession(open: OpenSession): void {
  open.session.dispose();
  open.stub.dispose();
  rmSync(open.dataDir, { recursive: true, force: true });
}

describe("S-34 runtime — the varied item reaches the learner and the tutor", () => {
  it("after an accepted vary, study_status returns the new item's publicParameters", { skip: !RUNTIME }, async () => {
    const open = await openDiagnosedSession("learning-os-s34-status-");
    try {
      const result = await toolDefinition(open.session, "tutor_turn").execute(
        "call-vary",
        VARY_TURN,
        undefined,
        undefined,
        plainUi,
      );
      assert.match(textOf(result), /^ACCEPTED/, "the vary was accepted");

      const persisted = readState(open.dataDir);
      assert.equal(persisted.currentItem.kind, "isomorph");
      assert.notDeepEqual(
        persisted.currentItem.publicParameters,
        open.original,
        "the pack produced a numerically different item",
      );

      const status = await toolDefinition(open.session, "study_status").execute(
        "call-status",
        {},
        undefined,
        undefined,
        plainUi,
      );
      const view = status.details as StudyStatusView;
      assert.ok(view.currentItem, "study_status exposes the current item");
      assert.equal(view.currentItem.itemId, persisted.currentItem.itemId);
      assert.equal(view.currentItem.kind, "isomorph");
      assert.deepEqual(
        view.currentItem.publicParameters,
        persisted.currentItem.publicParameters,
        "study_status shows the parameters of the varied item",
      );
      assert.notDeepEqual(view.currentItem.publicParameters, open.original);
    } finally {
      closeSession(open);
    }
  });

  it("after an accepted vary, the next model request carries current_item with the new parameters", {
    skip: !RUNTIME,
  }, async () => {
    const open = await openDiagnosedSession("learning-os-s34-request-");
    try {
      const result = await toolDefinition(open.session, "tutor_turn").execute(
        "call-vary",
        VARY_TURN,
        undefined,
        undefined,
        plainUi,
      );
      assert.match(textOf(result), /^ACCEPTED/, "the vary was accepted");
      const varied = readState(open.dataDir).currentItem;
      assert.equal(varied.kind, "isomorph");

      const requestsBefore = open.stub.requests.length;
      // Any learner message in Vary triggers a model run; "ok" carries no
      // numbers, so the input hook records no attempt.
      await runAndSettle(open.session, () => open.session.prompt("ok"));

      const next = open.stub.requests[requestsBefore];
      assert.ok(next, "the runtime made a model request after the vary");
      const injected = requestText(next);
      const stateLines = injected.match(/current_item: .*/g) ?? [];
      assert.ok(stateLines.length > 0, "the request carries <learning_os_state>");
      assert.equal(
        stateLines.at(-1),
        `current_item: ${varied.kind} ${JSON.stringify(varied.publicParameters)}`,
        "the latest injected state carries the varied item's parameters, not the original",
      );
    } finally {
      closeSession(open);
    }
  });

  it("the vary tutor_turn result and the widget never contain the expected value of the new item", {
    skip: !RUNTIME,
  }, async () => {
    const open = await openDiagnosedSession("learning-os-s34-leak-");
    try {
      const ui = captureUi();
      const result = await toolDefinition(open.session, "tutor_turn").execute(
        "call-vary",
        VARY_TURN,
        undefined,
        undefined,
        ui.ctx,
      );
      const varied = readState(open.dataDir).currentItem;
      assert.equal(varied.kind, "isomorph");

      // The result names the item and its public parameters.
      assert.ok(textOf(result).includes(`NEW ITEM ${varied.kind}: ${JSON.stringify(varied.publicParameters)}`));

      // The widget's NOW line shows the varied item, not the original statement.
      const now = ui.widgets.at(-1)?.[0];
      assert.equal(now, `NOW   ${varied.kind}: ${compact(varied.publicParameters)}`);
      assert.ok(!now?.includes("Calcular d_hkl cúbico"), "the widget no longer shows the original statement");

      const expected = expectedValues(readParameters(varied.publicParameters));
      const forbidden = [expected.dhkl_nm.toFixed(4), expected.theta_deg.toFixed(3), expected.two_theta_deg.toFixed(3)];
      const rendered = [textOf(result), ...(ui.widgets.at(-1) ?? []), ...ui.notifications].join("\n");
      for (const value of forbidden) {
        assert.ok(!rendered.includes(value), `the rendered item view never contains the expected value ${value}`);
      }

      // The host told the learner in pt-BR using the same public parameters.
      const notice = ui.notifications.at(-1) ?? "";
      assert.match(notice, /Novo item \(isomorfo\)/);
      assert.ok(notice.includes(String(varied.publicParameters["a_nm"])));
    } finally {
      closeSession(open);
    }
  });
});

describe("S-44 runtime — the tutor sees the next item before it varies", () => {
  it("while vary is authorized the model request carries next_item_if_vary with the parameters vary will bind", {
    skip: !RUNTIME,
  }, async () => {
    const open = await openDiagnosedSession("learning-os-s44-preview-");
    try {
      // Diagnose authorizes vary/select_model; any learner message starts a
      // model run, and "ok" carries no numbers so no attempt is recorded.
      const requestsBefore = open.stub.requests.length;
      await runAndSettle(open.session, () => open.session.prompt("ok"));

      const request = open.stub.requests[requestsBefore];
      assert.ok(request, "the runtime made a model request while vary is authorized");
      const line = requestText(request)
        .split("\n")
        .filter((entry) => entry.startsWith("next_item_if_vary: "))
        .at(-1);
      assert.ok(line, "the request carries next_item_if_vary");
      const previewed = JSON.parse(line.slice("next_item_if_vary: ".length)) as Record<string, unknown>;

      const result = await toolDefinition(open.session, "tutor_turn").execute(
        "call-vary",
        VARY_TURN,
        undefined,
        undefined,
        plainUi,
      );
      assert.match(textOf(result), /^ACCEPTED/, "the vary was accepted");

      const bound = readState(open.dataDir).currentItem;
      assert.equal(bound.kind, "isomorph");
      assert.deepEqual(bound.publicParameters, previewed, "vary binds the item the model was shown");
    } finally {
      closeSession(open);
    }
  });
});

const SEED_SESSION = "s-runtime";

const seededTarget: Target = {
  targetId: TARGET_ID,
  statement: "Calcular d_hkl cúbico e θ/2θ pela Lei de Bragg para Cu (111), λ = 0,1542 nm",
  domainId: crystallographyPack.id,
  domainVersion: crystallographyPack.version,
  retention: "fluente",
  requiredSlots: ["closed_production", "new_item_execution", "later_retrieval"],
  hiddenCues: [],
  publicParameters: { a_nm: 0.3615, hkl: [1, 1, 1], wavelength_nm: 0.1542, order: 1 },
};

function seededAnswerFor(parameters: Readonly<Record<string, unknown>>): string {
  const expected = expectedValues(readParameters(parameters));
  return `d = ${expected.dhkl_nm.toFixed(4)} nm; theta = ${expected.theta_deg.toFixed(3)}; 2theta = ${expected.two_theta_deg.toFixed(3)}`;
}

/**
 * S-47: seeds the state the product reaches after an unaided correct answer on
 * the varied item, so `new_item_execution` is filled and the phase is Diagnose.
 */
function seedFilledNewItemExecution(path: string): ExerciseState {
  let tick = 0;
  const clock: Clock = {
    now: () => new Date(Date.UTC(2026, 10, 17, 12, 0, tick++)),
    id: () => `id-${tick++}`,
  };
  const store = new SqliteLearnerStore(path);
  try {
    const h = Harness.begin(crystallographyPack, store, SEED_SESSION, seededTarget, clock);
    const accepted = (turn: unknown) => assert.equal(h.acceptTurn(turn).status, "accepted");
    accepted({
      phase: "Input",
      actionKind: "read",
      instruction: "Leia o bloco sobre a relação cúbica.",
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    });
    accepted({
      phase: "ClosedAttempt",
      actionKind: "attempt",
      instruction: "Apresente a conta com a fonte fechada.",
      sourceVisibility: "visible",
      hintLevel: "none",
      diagnosis: null,
    });
    assert.equal(h.submitAttempt(WRONG_ANSWER).verification.ok, false);
    accepted(VARY_TURN);
    const varied = h.snapshot().currentItem;
    assert.equal(varied.kind, "isomorph");
    assert.equal(h.submitAttempt(seededAnswerFor(varied.publicParameters)).slotFilled, "new_item_execution");
    assert.equal(h.phase, "Diagnose");
    return h.snapshot();
  } finally {
    store.close();
  }
}

describe("S-47 runtime — a filled new_item_execution removes the invitation to vary", () => {
  it("after new_item_execution is filled the model request carries no next_item_if_vary", {
    skip: !RUNTIME,
  }, async () => {
    const dataDir = mkdtempSync(join(tmpdir(), "learning-os-s47-"));
    const seeded = seedFilledNewItemExecution(join(dataDir, "learner.sqlite"));
    assert.ok(
      seeded.slots.some((slot) => slot.slot === "new_item_execution"),
      "the seed filled new_item_execution",
    );

    const { pi, ai } = await loadPiRuntime();
    const stub = await createStubModel({ pi, ai }, { dataDir });
    const { session, errors } = await openLearningOsSession(pi, stub, { dataDir });
    try {
      assert.deepEqual(errors, []);
      await runAndSettle(session, () => session.prompt(`/study-resume ${SEED_SESSION}`));

      const requestsBefore = stub.requests.length;
      // Diagnose still authorizes vary; any learner message starts a model run.
      await runAndSettle(session, () => session.prompt("ok"));

      const request = stub.requests[requestsBefore];
      assert.ok(request, "the runtime made a model request");
      const injected = requestText(request);
      assert.match(injected, /phase: Diagnose/);
      assert.match(injected, /slots_filled: .*new_item_execution/);
      assert.ok(
        !injected.includes("next_item_if_vary"),
        "the injected state no longer offers an item the vary cannot credit",
      );
    } finally {
      closeSession({ dataDir, stub, session, original: seededTarget.publicParameters });
    }
  });
});
