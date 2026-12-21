/**
 * The harness-side hooks: veto, state injection, context stripping, attempts
 * and restart notice.
 *
 * Every hook reads `rt.session` at call time; the session is replaced by
 * `/study`, `/study-resume` and `/retrieve`.
 */

import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { hiddenKinds, shouldDrop } from "../../src/core/context.ts";
import { type Harness, HarnessError } from "../../src/core/controller.ts";
import type { InvestigationPhase } from "../../src/core/investigation.ts";
import { allowedActions, variationCanCredit } from "../../src/core/policy.ts";
import { sessionReminderLine } from "../../src/core/reminders.ts";
import { slotsOn } from "../../src/core/routine.ts";
import { stimulusFigureRefusal } from "../../src/core/tutor-turn.ts";
import type { ExerciseState } from "../../src/core/types.ts";
import { dayKey, learnerTimeZone } from "../../src/core/usage.ts";
import { getPack } from "../../src/packs/registry.ts";
import { checkBudget, refusalNotice } from "./budget-gate.ts";
import { restoreExam } from "./commands/adaptive/exam.ts";
import { EXPLORE_COMMAND, endExploration, isExploring } from "./commands/adaptive/explore.ts";
import { rewriteAutoCalendar } from "./commands/data/remind.ts";
import { currentStimulusFigureId, rememberStimulusFigure } from "./commands/sources/figure.ts";
import { stopExamClock } from "./exam-clock.ts";
import { cleanupExports } from "./figure-exports.ts";
import { action, notice } from "./notice.ts";
import { applyPhaseRoute } from "./routing.ts";
import { type LearningOsRuntime, suspendIdleExercise } from "./runtime.ts";
import { checkSyncAtStart, exportSyncAtShutdown } from "./sync-notice.ts";
import { refreshUi } from "./widget.ts";

const TOOLS_ALLOWED_WHILE_HIDDEN = new Set(["tutor_turn", "study_status"]);

/**
 * S-246: reading tools that read outline only follow the same rule as
 * `source_outline` and never run while the source is hidden. The allow-list
 * above still vetoes every other tool, known or not.
 */
const TOOLS_BLOCKED_WHILE_HIDDEN = new Set(["source_outline", "source_read", "synthesis_read", "reading_plan"]);

/** The figures dir each runtime was last seen with, to clean a profile on switch. */
const lastFiguresDir = new WeakMap<LearningOsRuntime, string>();

/** Runtimes whose next extension input was already captured by `/scan confirm`. */
const scanSubmissions = new WeakSet<LearningOsRuntime>();

/**
 * S-185 — the structured copy of the notice lines appended to a learner message.
 * The model still receives the same text; the page reads this copy and shows
 * learner-facing pt-BR notices instead of the internal English lines.
 */
export interface LearningOsAttemptNotice {
  hintLevel: string;
  verifierOk: boolean;
  failedFields: string[];
  slot: string | null;
}

export interface LearningOsNotices {
  /** The exact text appended to the learner's message, so the page can strip it. */
  appended: string;
  attempt?: LearningOsAttemptNotice;
  schedule?: { dueAt: string };
  unrecorded?: boolean;
}

/** The notices waiting for the next user `message_end`. */
const pendingNotices = new WeakMap<LearningOsRuntime, LearningOsNotices>();

/**
 * S-92: `/scan confirm` records the attempt itself and then hands the tutor the
 * transformed text through `pi.sendUserMessage`. The `input` hook fires for that
 * extension message too; this one-shot mark stops it from capturing the same
 * answer a second time.
 */
export function markScanSubmission(rt: LearningOsRuntime): void {
  scanSubmissions.add(rt);
}

function takeScanSubmission(rt: LearningOsRuntime, source: string | undefined): boolean {
  const marked = scanSubmissions.delete(rt);
  return marked && source === "extension";
}

/**
 * S-92: the attempt capture shared by typing and `/scan confirm`. Returns the
 * transformed text the tutor should receive, or null when there was nothing to
 * record. Refusals never lose the learner's production (S-80).
 */
export function captureAttempt(rt: LearningOsRuntime, ctx: ExtensionContext, text: string): string | null {
  // S-82: in exploration nothing is an attempt, even if a session were loaded.
  if (isExploring(rt) || !rt.session?.harness.awaitingAttempt()) return null;
  try {
    const outcome = rt.session.harness.submitAttempt(text);
    const scheduled = rt.session.harness.scheduleIfFluent();
    refreshUi(rt, ctx);
    const v = outcome.verification;
    const summary = `[attempt recorded under hint ${outcome.attempt.hintLevel}; verifier: ${v.ok ? "ok" : `failed ${v.failedFields.join(", ")}`}; slot filled: ${outcome.slotFilled ?? "none"}]`;
    const scheduleNote = scheduled ? `\n\n[retrieval scheduled for ${scheduled.dueAt}]` : "";
    const appended = `${summary}${scheduleNote}`;
    pendingNotices.set(rt, {
      appended,
      attempt: {
        hintLevel: outcome.attempt.hintLevel,
        verifierOk: v.ok,
        failedFields: [...v.failedFields],
        slot: outcome.slotFilled ?? null,
      },
      ...(scheduled ? { schedule: { dueAt: scheduled.dueAt } } : {}),
    });
    return `${text}\n\n${appended}`;
  } catch (err) {
    if (err instanceof HarnessError && err.code === "format_error") {
      const appended = `[not recorded as an attempt: ${err.message}]`;
      pendingNotices.set(rt, { appended, unrecorded: true });
      return `${text}\n\n${appended}`;
    }
    if (ctx.hasUI) ctx.ui.notify(`Learning_OS: ${(err as Error).message}`, "error");
    return null;
  }
}

/**
 * S-61: while the harness reports the source hidden, learners cannot keep a
 * temporary figure copy. The originals under `figures/<sourceId>/` stay.
 */
export function cleanupHiddenExports(rt: LearningOsRuntime): void {
  if (!rt.session) return;
  if (rt.session.harness.snapshot().sourceVisibility !== "hidden") return;
  cleanupExports(rt.paths.figuresDir);
}

/**
 * `/close` and `/profile` both call `rt.refreshUi`; `/figure`'s copies therefore
 * disappear at the moment the source closes or the profile's figures dir
 * changes.
 */
function cleanupBeforeRefresh(rt: LearningOsRuntime): void {
  const previous = lastFiguresDir.get(rt);
  if (previous !== undefined && previous !== rt.paths.figuresDir) cleanupExports(previous);
  lastFiguresDir.set(rt, rt.paths.figuresDir);
  cleanupHiddenExports(rt);
}

/**
 * S-44: while `vary`/`select_model` is authorized, the tutor sees the item the
 * harness will bind before it writes its instruction. Public parameters only,
 * never expected values or `hiddenCues`.
 */
function nextItemLines(state: ExerciseState, harness: Harness): string[] {
  const authorized = allowedActions(state.phase);
  try {
    const lines: string[] = [];
    if (authorized.includes("vary") && variationCanCredit("vary", state.slots)) {
      lines.push(`next_item_if_vary: ${JSON.stringify(harness.previewVariation("vary").publicParameters)}`);
    }
    if (
      authorized.includes("select_model") &&
      variationCanCredit("select_model", state.slots) &&
      getPack(state.target.domainId).selectionSet
    ) {
      lines.push(
        `next_item_if_select_model: ${JSON.stringify(harness.previewVariation("select_model").publicParameters)}`,
      );
    }
    return lines;
  } catch {
    // A pack that cannot draw the next item now will refuse the vary anyway.
    return [];
  }
}

/**
 * S-107: phase of the investigation open in the profile, if any. The context
 * hook needs it even when no exercise is attached (an investigation detaches
 * the exercise). A hook-only fixture may omit the store, so the lookup stays
 * tolerant of its absence.
 */
function investigationPhaseOf(rt: LearningOsRuntime): InvestigationPhase | null {
  const store = (rt as { store?: LearningOsRuntime["store"] }).store;
  return store?.activeInvestigation()?.phase ?? null;
}

/**
 * S-82: the note injected in exploration. It replaces the exercise state: there
 * is no phase, no attempt, no slot and no source rule to apply. `tutor_turn` is
 * refused while this mode is on.
 */
function explorationNote(rt: LearningOsRuntime): string {
  return [
    "<learning_os_exploration>",
    "mode: explore",
    `topic: ${rt.exploring?.topic ?? "livre"}`,
    "rules: answer the learner freely and directly; do not call tutor_turn; nothing said here is recorded as an attempt and no slot is filled; never claim mastery or fluency.",
    `end: /${EXPLORE_COMMAND} stop, /study, /next, /retrieve or /remediate.`,
    "</learning_os_exploration>",
  ].join("\n");
}

/**
 * S-136: a turn that names a stimulus figure is refused before the tool runs
 * unless the learner approved that figure and it comes from the exercise's
 * source. The refusal is the tool-call result Pi logs; the harness sees no turn.
 */
function stimulusTurnRefusal(rt: LearningOsRuntime, input: unknown): string | null {
  if (!rt.session) return null;
  if (typeof input !== "object" || input === null) return null;
  const raw = (input as Record<string, unknown>)["stimulusFigureId"];
  if (raw === undefined) return null;
  if (typeof raw !== "string" || raw.trim() === "") {
    return "stimulus_not_approved — stimulusFigureId must be a non-empty string";
  }
  const assetId = raw.trim();
  const snapshot = rt.session.harness.snapshot();
  const refused = stimulusFigureRefusal({
    stimulusFigureId: assetId,
    approved: rt.evidence.isApprovedStimulus(assetId),
    figureSourceId: rt.evidence.sourceOfAsset(assetId),
    exerciseSourceIds: snapshot.target.sourceIds ?? [],
  });
  if (refused === null) return null;
  return (
    `${refused} — '${assetId}' is not an approved stimulus figure of this exercise's source ` +
    `(${(snapshot.target.sourceIds ?? []).join(", ") || "no source"})`
  );
}

/** The OpenAI-style model capability Pi exposes on `ctx.model`. */
function modelAcceptsImages(ctx: unknown): boolean {
  const model = (ctx as { model?: { input?: readonly string[] } } | undefined)?.model;
  return Array.isArray(model?.input) && model.input.includes("image");
}

function messageText(content: unknown): string {
  if (!Array.isArray(content)) return "";
  return content
    .filter((block): block is { type?: unknown; text?: unknown } => typeof block === "object" && block !== null)
    .map((block) => (typeof block.text === "string" ? block.text : ""))
    .join("\n");
}

/** A tool result accepted by the harness names the figure of the item it posed. */
function trackStimulusTurn(rt: LearningOsRuntime, event: { input?: unknown; content?: unknown }): void {
  if (!messageText(event.content).includes("ACCEPTED")) return;
  if (typeof event.input !== "object" || event.input === null) return;
  const raw = (event.input as Record<string, unknown>)["stimulusFigureId"];
  if (typeof raw !== "string" || raw.trim() === "") return;
  rememberStimulusFigure(rt, raw.trim());
}

/**
 * S-136: the approved figure the current item names travels to the tutor only
 * when the model accepts images (ADR-014 §6). Text of the source stays stripped.
 */
function stimulusFigureMessage(rt: LearningOsRuntime, assetId: string): string | null {
  const asset = rt.evidence.getAsset(assetId);
  if (!asset) return null;
  return (
    `<learning_os_stimulus_figure asset="${assetId}" locator="${asset.locator ?? "—"}">` +
    "Figura aprovada pelo aprendiz como estímulo da questão atual; ela é parte do enunciado." +
    "</learning_os_stimulus_figure>"
  );
}

/** S-136: tells the tutor which approved figure the current item may name. */
function stimulusFigureLines(rt: LearningOsRuntime): string[] {
  const assetId = currentStimulusFigureId(rt);
  if (assetId === null) return [];
  const asset = rt.evidence.getAsset(assetId);
  return [
    `stimulus_figure: ${assetId} (${asset?.locator ?? "—"}) — approved by the learner; ` +
      "a turn that poses an item may name it with stimulusFigureId",
  ];
}

/**
 * S-167 — the one opening line: due reviews, today's routine and the concurso
 * countdown. Display only; it reads the stores and writes nothing.
 */
function openingReminderLine(rt: LearningOsRuntime, now: Date): string {
  const routine = rt.store.getRoutine();
  const timeZone = routine?.timeZone ?? learnerTimeZone();
  const date = dayKey(now.toISOString(), timeZone);
  const slots = slotsOn(routine ?? { week: {}, timeZone }, rt.store.routineExceptions(), date);
  const profile = rt.evidence.listProfiles()[0] ?? null;
  const concurso =
    profile === null
      ? null
      : {
          title: profile.title,
          ...(profile.examDate === undefined ? {} : { examDate: profile.examDate }),
        };
  return sessionReminderLine({ date, dueCount: rt.store.due(now).length, slots, concurso });
}

/** S-167: a malformed routine must not stop the session from opening. */
function showOpeningReminder(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  try {
    ctx.ui.notify(openingReminderLine(rt, new Date()), "info");
  } catch {
    // `/routine` reports the malformed week when the learner asks for it.
  }
}

export function register(rt: LearningOsRuntime): void {
  // S-82: exploration is memory-only; a fresh runtime starts outside it.
  if (rt.exploring === undefined) rt.exploring = null;

  // S-61: every UI refresh first drops temporary exports if the source is
  // hidden (after /close) or the profile changed (/profile).
  lastFiguresDir.set(rt, rt.paths.figuresDir);
  const refresh = rt.refreshUi;
  rt.refreshUi = (ctx) => {
    // S-82: /study, /next, /retrieve and /remediate all attach a session and
    // refresh; that attachment ends exploration before anything is recorded.
    if (rt.session !== null) endExploration(rt);
    cleanupBeforeRefresh(rt);
    refresh(ctx);
  };

  // Veto: nothing that could show the source runs while the source is hidden.
  rt.pi.on("tool_call", async (event) => {
    // S-82: exploration has no exercise, so there is nothing for a TutorTurn
    // to act on; the tutor answers freely instead.
    if (isExploring(rt) && event.toolName === "tutor_turn") {
      return {
        block: true,
        reason:
          "Learning_OS: not_in_exercise — exploration has no exercise, attempt or slot; answer the learner freely.",
      };
    }
    if (event.toolName === "tutor_turn") {
      const refusal = stimulusTurnRefusal(rt, event.input);
      if (refusal !== null) return { block: true, reason: `Learning_OS: ${refusal}` };
    }
    if (!rt.session) return undefined;
    const s = rt.session.harness.snapshot();
    if (
      s.sourceVisibility === "hidden" &&
      (TOOLS_BLOCKED_WHILE_HIDDEN.has(event.toolName) || !TOOLS_ALLOWED_WHILE_HIDDEN.has(event.toolName))
    ) {
      return {
        block: true,
        reason: `Learning_OS: source is closed (phase ${s.phase}); '${event.toolName}' is not available until the attempt is diagnosed.`,
      };
    }
    return undefined;
  });

  // S-61: an accepted tutor_turn may close the source; the copy goes with it.
  rt.pi.on("tool_result", async (event) => {
    cleanupHiddenExports(rt);
    if (event.toolName === "tutor_turn") trackStimulusTurn(rt, event);
    // S-82: in exploration `study_status` reports the mode, not an exercise
    // (there is none); the tool itself keeps its read-only contract.
    if (isExploring(rt) && event.toolName === "study_status") {
      const view = { mode: "explore" };
      return { content: [{ type: "text", text: JSON.stringify(view) }], details: view };
    }
    return undefined;
  });

  // Re-inject the structured state every turn. The transcript is not the state.
  rt.pi.on("before_agent_start", async (_event, ctx) => {
    // S-83: a routed phase picks its model before the request that starts it.
    // With no session or in exploration there is no phase, so nothing switches.
    if (!isExploring(rt)) await applyPhaseRoute(rt, ctx);
    // S-82: in exploration the exploration note replaces the exercise state.
    if (isExploring(rt)) {
      return {
        message: { customType: "learning-os-explore", content: explorationNote(rt), display: false },
      };
    }
    if (!rt.session) return undefined;
    const s = rt.session.harness.snapshot();
    const last = s.attempts.at(-1);
    const lines = [
      "<learning_os_state>",
      `target: ${s.target.statement}`,
      `current_item: ${s.currentItem.kind} ${JSON.stringify(s.currentItem.publicParameters)}`,
      ...nextItemLines(s, rt.session.harness),
      ...stimulusFigureLines(rt),
      `retention: ${s.target.retention}`,
      `phase: ${s.phase}`,
      `source_visibility: ${s.sourceVisibility}`,
      `hint_in_force: ${s.hintLevel}`,
      `allowed_actions: ${allowedActions(s.phase).join(", ")}`,
      `slots_required: ${s.target.requiredSlots.join(", ")}`,
      `slots_filled: ${s.slots.map((x) => x.slot).join(", ") || "none"}`,
      last?.verification
        ? `last_attempt_verification: ${last.verification.ok ? "ok" : `failed fields ${last.verification.failedFields.join(", ")}`} (under hint ${last.hintLevel})`
        : "last_attempt_verification: none",
      `last_diagnosis: ${s.lastDiagnosis ?? "none"}`,
      "rules: emit exactly one tutor_turn; one order; never state mastery; the harness writes slots.",
      "</learning_os_state>",
    ];
    return { message: { customType: "learning-os-state", content: lines.join("\n"), display: false } };
  });

  // Close the source in the model's context too: drop blocks whose kind is hidden now.
  rt.pi.on("context", async (event, ctx) => {
    const phase = investigationPhaseOf(rt);
    if (!rt.session && phase === null) return undefined;
    const snapshot = rt.session?.harness.snapshot();
    const visibility = snapshot?.sourceVisibility ?? "visible";
    const kinds = hiddenKinds({ sourceVisibility: visibility, investigationPhase: phase });
    // AgentMessage is a union without a common `details`; the filter only reads that field.
    const candidate = event.messages as Array<(typeof event.messages)[number] & { details?: unknown }>;
    const messages = candidate.filter((message) => !shouldDrop(message.details, kinds));

    // S-136: the approved figure of the current item keeps a reference in the
    // model context while the source is closed, and only when the model accepts
    // images (ADR-014 §6). The source text above stays stripped.
    const stimulusId = visibility === "hidden" ? currentStimulusFigureId(rt) : null;
    const reference = stimulusId === null || !modelAcceptsImages(ctx) ? null : stimulusFigureMessage(rt, stimulusId);

    if (messages.length === event.messages.length && reference === null) return undefined;
    if (reference === null) return { messages };
    const injected = {
      role: "user" as const,
      content: [{ type: "text" as const, text: reference }],
      timestamp: Date.now(),
    };
    return { messages: [...messages, injected] as unknown as typeof event.messages };
  });

  // While the source is closed and an attempt is awaited, the learner's message IS the attempt.
  rt.pi.on("input", async (event, ctx) => {
    const text = typeof event.text === "string" ? event.text : "";
    if (!text || text.startsWith("/")) return undefined;

    // S-92: `/scan confirm` already captured this text; let the tutor see the
    // transformed message, but never record the attempt twice.
    const alreadyCaptured = takeScanSubmission(rt, event.source);
    const attemptText = alreadyCaptured ? null : captureAttempt(rt, ctx, text);

    // Before the text reaches the model, refuse a call that would exceed the
    // budget. "handled" stops this run without a model request (Pi 1.5.2).
    const decision = checkBudget(rt, "tutor_turn");
    if (!decision.allowed) {
      ctx.ui.notify(notice(refusalNotice(decision), "O tutor não responderá até o limite permitir."), "error");
      refreshUi(rt, ctx);
      return { action: "handled" };
    }

    return attemptText === null ? undefined : { action: "transform", text: attemptText };
  });

  /**
   * S-185 — the notice lines above stay in the message the model reads; the
   * page gets a structured copy on the finalized user message. The lookup is
   * one-shot: the next message that ends consumes the pending notices.
   */
  rt.pi.on("message_end", async (event) => {
    const notices = pendingNotices.get(rt);
    if (notices === undefined) return undefined;
    pendingNotices.delete(rt);
    const message = event.message as { role?: unknown; details?: unknown };
    if (message.role !== "user") return undefined;
    const details =
      message.details !== null && typeof message.details === "object"
        ? (message.details as Record<string, unknown>)
        : {};
    return {
      message: { ...event.message, details: { ...details, learningOsNotices: notices } } as typeof event.message,
    };
  });

  rt.pi.on("session_start", async (_event, ctx) => {
    // A restart must not leave yesterday's temporary copies behind.
    cleanupExports(rt.paths.figuresDir);
    // S-165: a newer bundle from the other computer raises the notice; a
    // failure left by the previous shutdown is shown once, before anything else.
    checkSyncAtStart(rt, ctx);
    // S-231: an exercise idle for more than 12 h is suspended before any
    // restore; a suspended simulation is impossible (S-104 keeps its deadline).
    const suspended = suspendIdleExercise(rt, ctx);
    if (suspended !== null) {
      if (suspended.already) refreshUi(rt, ctx);
      return;
    }
    // S-121: an interrupted simulation comes back before the generic notice.
    if (restoreExam(rt, ctx) !== "none") return;
    refreshUi(rt, ctx);
    // S-167: one opening line, and the optional .ics rewrite, before any
    // exercise reminder. A simulation above returns first and stays quiet.
    showOpeningReminder(rt, ctx);
    try {
      rewriteAutoCalendar(rt);
    } catch {
      // A calendar that cannot be written never blocks the session.
    }
    if (rt.session) return;
    const latest = rt.store.listExercises(1)[0];
    if (!latest || latest.phase === "Advance") return;
    ctx.ui.notify(notice("Há uma sessão pausada.", action("Continuar a sessão", "/study-resume")), "info");
  });

  // S-141: the one-second simulation clock belongs to this session.
  // S-165: with autoExport on, the bundle is written before the session closes.
  rt.pi.on("session_shutdown", async () => {
    stopExamClock();
    exportSyncAtShutdown(rt);
  });
}
