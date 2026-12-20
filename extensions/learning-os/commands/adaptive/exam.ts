/**
 * S-104 — `/exam`: a timed simulation drawn from an imported bank.
 *
 * During the simulation every learner message is the answer to the current
 * question. It is recorded through the harness, the learner sees only
 * `[resposta registrada]`, and the tutor receives exactly that text: no hint, no
 * diagnosis and no key until `/exam submit` or the deadline. The report scores
 * each answer with `verifyAnswer` (S-103) and grades discursive answers with the
 * rubric helper (S-105); those grades never credit a slot. The exam target
 * carries the bank, the seed and the start time, so the same questions come back
 * after `Harness.resume` (invariant 6).
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { Harness, HarnessError } from "../../../../src/core/controller.ts";
import {
  buildExamResult,
  type DiagnosticFigureQuestion,
  type DiagnosticFigureSelection,
  type DiagnosticParameters,
  type DiagnosticStep,
  drawProfileExam,
  drawQuestions,
  type ExamAnswer,
  type ExamGap,
  type ExamItemInput,
  type ExamParameters,
  type ExamProfile,
  type QuestionMeta as ExamQuestionMeta,
  type ExamResult,
  type ExamRules,
  examProgressText,
  examRemainingMs,
  formatExamClock,
  nextDiagnosticStep,
  normalizeChoice,
  type RuledScore,
  readExamParameters,
  rulesFrom,
  scoreExam,
  scoreWithRules,
  selectDiagnosticQuestions,
} from "../../../../src/core/exam.ts";
import { formatPaceReport, paceReport } from "../../../../src/core/pace.ts";
import type { Rubric, RubricFeedback, RubricResult } from "../../../../src/core/rubric.ts";
import { DIAGNOSES, type Diagnosis, type ExerciseState, type Target } from "../../../../src/core/types.ts";
import { examSimulationPack } from "../../../../src/packs/exam-simulation.ts";
import type { QuestionBankSummary, QuestionFigure, QuestionMeta } from "../../../../src/state/evidence-store.ts";
import { captureExamPanel, startExamClock, stopExamClock } from "../../exam-clock.ts";
import { cleanupExports } from "../../figure-exports.ts";
import { action, notice, technical, usage } from "../../notice.ts";
import { formatRubricReport, gradeAnswer, loadRubric } from "../../rubric-helper.ts";
import { type LearningOsRuntime, suspendIdleExercise } from "../../runtime.ts";

export const EXAM_COMMAND = "exam";

const DEFAULT_N = 10;
const DEFAULT_MINUTES = 30;
const ANSWER_RECORDED = "[resposta registrada]";
const DIAGNOSIS_TEXT: Readonly<Record<Diagnosis, string>> = {
  sem_modelo: "não sabia o conceito",
  sem_acesso: "não lembrei na hora",
  sem_execucao: "sabia, errei a execução",
  sem_selecao: "não reconheci o que a questão pedia",
};
const USAGE = usage(
  "/exam <banco> [--n 10] [--min 30] [--skills a,b] [--kind objetiva|discursiva|todas] [--diagnostic] | " +
    "/exam --profile <perfil> [--min <minutos>] [--diagnostic] | " +
    "/exam submit | /exam regrade [<examId>|last] | /exam history [--bank <id>] [--n 20] | " +
    "/exam report <examId|prefix|last> | /exam confirm | /exam contest <diagnóstico> | /exam next retoma o treino",
);

type ExamKind = "multiple_choice" | "discursive";

interface ParsedExam {
  bankId: string | null;
  profileId: string | null;
  n: number;
  minutes: number;
  minutesGiven: boolean;
  skills: string[] | null;
  kind: ExamKind | undefined;
  diagnostic: boolean;
}

interface ExamView {
  parameters: ExamParameters;
  bank: QuestionBankSummary | null;
  profile: ExamProfile | null;
  questions: QuestionMeta[];
}

type InputResult = { action: "handled" } | { action: "transform"; text: string };

const registeredHooks = new WeakSet<LearningOsRuntime>();
const deadlineTimers = new WeakMap<LearningOsRuntime, ReturnType<typeof setTimeout>>();
/** A harness whose hooks and deadline this runtime already owns. */
const wiredExams = new WeakSet<Harness>();

export function register(rt: LearningOsRuntime): void {
  // `/study-resume` reattaches an exercise and then calls `rt.refreshUi`; wrapping
  // the refresh lets the exam restore its hooks, clock and question there without
  // editing that command (S-121).
  const refresh = rt.refreshUi;
  rt.refreshUi = (ctx) => {
    // S-141: the panel is recorded so the ticker can replace only its first
    // line; Pi's setWidget replaces the whole widget for a key.
    refresh(captureExamPanel(rt, ctx));
    // Only an attached session can be a resume here. A null session belongs to
    // `/explore` or `/profile`, which detach on purpose; `session_start` and a
    // bare `/exam` restore from the store themselves.
    if (rt.session !== null) restoreExam(rt, ctx);
  };

  rt.pi.registerCommand("exam", {
    description:
      "Inicia um simulado cronometrado a partir de um banco de questões, sem dica nem diagnóstico até a entrega, " +
      "e mostra o relatório ao final.",
    handler: async (args, ctx) => {
      suspendIdleExercise(rt, ctx);
      const raw = (args ?? "").trim();
      try {
        if (raw === "submit") {
          await submitAndReport(rt, ctx);
          return;
        }
        const history = /^history(?:\s+([\s\S]*))?$/.exec(raw);
        if (history) {
          showHistory(rt, ctx, history[1] ?? "");
          return;
        }
        const report = /^report(?:\s+([\s\S]*))?$/.exec(raw);
        if (report) {
          showStoredReport(rt, ctx, (report[1] ?? "").trim());
          return;
        }
        const regrade = /^regrade(?:\s+([\s\S]*))?$/.exec(raw);
        if (regrade) {
          await regradeExam(rt, ctx, (regrade[1] ?? "").trim());
          return;
        }
        if (raw === "") {
          // A bare `/exam` after a restart rebuilds the interrupted simulation
          // before falling back to progress/report.
          if (restoreExam(rt, ctx) !== "none") return;
          await showProgressOrReport(rt, ctx);
          return;
        }
        if (raw === "confirm" || raw === "confirmar") {
          confirmDiagnosis(rt, ctx);
          return;
        }
        const contest = /^(?:contest|contestar)(?:\s+([\s\S]*))?$/.exec(raw);
        if (contest) {
          contestDiagnosis(rt, ctx, (contest[1] ?? "").trim());
          return;
        }
        if (raw === "next" || raw === "continuar") {
          nextDiagnostic(rt, ctx);
          return;
        }
        const parsed = parseExamArgs(raw);
        if (parsed.profileId !== null) {
          startProfileExam(rt, ctx, parsed);
          return;
        }
        if (parsed.bankId === null) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        startExam(rt, ctx, parsed);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(notice("Não consegui iniciar o simulado.", technical(message)), "error");
      }
    },
  });
}

function parseExamArgs(args: string): ParsedExam {
  const tokens = args.split(/\s+/).filter((token) => token !== "");
  const words: string[] = [];
  let bankId: string | null = null;
  let profileId: string | null = null;
  let n = DEFAULT_N;
  let minutes = DEFAULT_MINUTES;
  let minutesGiven = false;
  let skills: string[] | null = null;
  let kind: ExamKind | undefined;
  let diagnostic = false;

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] ?? "";
    if (token === "--diagnostic") {
      diagnostic = true;
      continue;
    }
    if (token === "--n") {
      n = positiveInteger(tokens[++index], "--n");
      continue;
    }
    if (token === "--min") {
      minutes = positiveNumber(tokens[++index], "--min");
      minutesGiven = true;
      continue;
    }
    if (token === "--skills") {
      skills = (tokens[++index] ?? "")
        .split(",")
        .map((skill) => skill.trim())
        .filter((skill) => skill !== "");
      continue;
    }
    if (token === "--kind") {
      kind = parseExamKind(tokens[++index]);
      continue;
    }
    if (token === "--bank") {
      bankId = (tokens[++index] ?? "").trim();
      continue;
    }
    if (token === "--profile") {
      profileId = (tokens[++index] ?? "").trim();
      continue;
    }
    words.push(token);
  }

  if (bankId === null && words.length > 0) bankId = words.join(" ");
  if (bankId === "") bankId = null;
  if (profileId === "") profileId = null;
  return { bankId, profileId, n, minutes, minutesGiven, skills, kind, diagnostic };
}

/** `objetiva` draws only multiple choice, `discursiva` only discursive; `todas` is the default. */
function parseExamKind(value: string | undefined): ExamKind | undefined {
  const normalized = (value ?? "").trim().toLowerCase();
  if (normalized === "objetiva") return "multiple_choice";
  if (normalized === "discursiva") return "discursive";
  if (normalized === "todas") return undefined;
  throw new Error("--kind exige objetiva, discursiva ou todas");
}

function positiveInteger(value: string | undefined, flag: string): number {
  const parsed = Number(value);
  if (!Number.isInteger(parsed) || parsed <= 0) throw new Error(`${flag} exige um inteiro positivo`);
  return parsed;
}

function positiveNumber(value: string | undefined, flag: string): number {
  const parsed = Number(value);
  if (!Number.isFinite(parsed) || parsed <= 0) throw new Error(`${flag} exige um número positivo`);
  return parsed;
}

/**
 * S-194 — the diagnostic draw keeps only the questions the pinned card can
 * present: one with a figure asset (S-128), or a legacy "ver prova original,
 * p. N" statement whose bank has a known source PDF. The rest are skipped and
 * reported in the start notice instead of being shown as garbled extraction.
 */
function diagnosticSelection(
  rt: LearningOsRuntime,
  questionIds: readonly string[],
  banks: readonly QuestionBankSummary[],
): DiagnosticFigureSelection {
  const byBank = new Map(banks.map((bank) => [bank.bankId, bank]));
  const questions: DiagnosticFigureQuestion[] = [];
  for (const questionId of questionIds) {
    const question = rt.evidence.getQuestion(questionId);
    if (question === null) continue;
    const sourceId = byBank.get(question.bankId)?.notice?.sourceId;
    questions.push({
      questionId,
      statement: question.statement,
      figureIds: rt.evidence.questionFigures(questionId).map((figure) => figure.assetId),
      sourceAvailable:
        typeof sourceId === "string" && sourceId.trim() !== "" && rt.evidence.getSource(sourceId) !== null,
    });
  }
  return selectDiagnosticQuestions(questions);
}

function activeExamNotice(diagnostic: boolean): string {
  return diagnostic
    ? notice(
        "Treino diagnóstico em andamento.",
        action("Próxima questão", "/exam next"),
        action("Encerrar o treino", "/exam submit"),
      )
    : notice("Simulado em andamento.", action("Entregar o simulado", "/exam submit"));
}

/** The lines a start notice adds for skipped questions; none when all were kept. */
function selectionNotice(selection: DiagnosticFigureSelection | null): string[] {
  return selection === null || selection.notice === null ? [] : [selection.notice];
}

function startExam(rt: LearningOsRuntime, ctx: ExtensionContext, parsed: ParsedExam): void {
  const bankId = parsed.bankId;
  if (bankId === null) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const bank = rt.evidence.getBank(bankId);
  if (bank === null) {
    ctx.ui.notify(
      notice(
        "Não encontrei esse banco de questões.",
        action("Importar um banco", "/bank import"),
        technical(`banco: ${bankId}`),
      ),
      "error",
    );
    return;
  }

  const active = rt.session;
  if (active !== null && examRunning(active.harness.snapshot())) {
    ctx.ui.notify(activeExamNotice(active.harness.snapshot().mode === "diagnostic_training"), "error");
    return;
  }

  const allowGenerated = bank.origin === "ai_generated";
  const seed = Date.now();
  const all = rt.evidence.listQuestions(bankId);
  const candidates = drawQuestions(all, parsed.n, seed, drawOptions(parsed.skills, allowGenerated, parsed.kind));
  const selection = parsed.diagnostic ? diagnosticSelection(rt, candidates, [bank]) : null;
  const drawnIds = selection === null ? candidates : selection.kept.map((question) => question.questionId);
  const byId = new Map(all.map((question) => [question.questionId, question]));
  const drawn = drawnIds.flatMap((questionId) => {
    const question = byId.get(questionId);
    return question === undefined ? [] : [question];
  });
  if (drawn.length === 0) {
    const skipped = selectionNotice(selection)[0];
    ctx.ui.notify(
      skipped === undefined
        ? notice("Esse banco não tem questões compatíveis com os filtros pedidos.", technical(`banco: ${bankId}`))
        : notice(skipped, "Nenhuma questão disponível para o treino diagnóstico."),
      "error",
    );
    return;
  }

  const startedAt = new Date().toISOString();
  const deadlineAt = new Date(startedAt).getTime() + parsed.minutes * 60_000;
  const diagnostic = parsed.diagnostic;
  const target: Target = {
    targetId: diagnostic ? `diagnostic:${bankId}:${seed}` : `exam:${bankId}:${seed}`,
    statement: diagnostic
      ? `${examTitle(bank)} — treino diagnóstico · ${drawn.length} questão(ões)`
      : `${examTitle(bank)} — ${drawn.length} questão(ões) · ${parsed.minutes} min`,
    domainId: examSimulationPack.id,
    domainVersion: examSimulationPack.version,
    retention: "descartar",
    requiredSlots: [],
    hiddenCues: [],
    publicParameters: {
      bankId,
      seed,
      n: drawn.length,
      allowGenerated,
      startedAt,
      ...(parsed.skills === null ? {} : { skills: parsed.skills }),
      ...(parsed.kind === undefined ? {} : { kind: parsed.kind }),
      ...(diagnostic ? { mode: "diagnostic", diagnostic: freshDiagnostic(drawnIds) } : {}),
    },
  };

  const sessionId = `exam-${seed.toString(36)}`;
  const harness = Harness.begin(
    examSimulationPack,
    rt.store,
    sessionId,
    target,
    undefined,
    diagnostic
      ? { mode: "diagnostic_training" }
      : { mode: "exam_simulation", deadlineAt: new Date(deadlineAt).toISOString() },
  );
  rt.session = { harness, target };
  wiredExams.add(harness);

  ensureHooks(rt);
  if (!diagnostic) armDeadline(rt, ctx, new Date(deadlineAt).toISOString());
  rt.refreshUi(ctx);
  startExamClock(rt, ctx);
  const first = drawn[0];
  if (diagnostic) {
    ctx.ui.notify(
      [
        `${examTitle(bank)} · treino diagnóstico · ${drawn.length} questão(ões) · sem cronômetro.`,
        ...selectionNotice(selection),
      ].join("\n") + (first === undefined ? "" : `\n${promptWithFigures(rt, first, 0, drawn.length)}`),
      "info",
    );
    return;
  }
  ctx.ui.notify(
    `${examTitle(bank)} · ${drawn.length} questão(ões) · ${parsed.minutes} min.` +
      (first === undefined ? "" : `\n${promptWithFigures(rt, first, 0, drawn.length)}`),
    "info",
  );
}

/**
 * S-125 — `/exam --profile <id>`: one simulation in the edital's official
 * format. Each section draws from the linked banks; shortfalls are warnings,
 * not failures, so a lean bank still starts a simulation.
 */
function startProfileExam(rt: LearningOsRuntime, ctx: ExtensionContext, parsed: ParsedExam): void {
  const profileId = parsed.profileId;
  if (profileId === null) return;
  const profile = rt.evidence.getProfile(profileId);
  if (profile === null) {
    ctx.ui.notify(
      notice(
        "Não encontrei esse concurso.",
        action("Ver concursos", "/concurso list"),
        technical(`concurso pedido: ${profileId}`),
      ),
      "error",
    );
    return;
  }

  const active = rt.session;
  if (active !== null && examRunning(active.harness.snapshot())) {
    ctx.ui.notify(activeExamNotice(active.harness.snapshot().mode === "diagnostic_training"), "error");
    return;
  }

  const linked = rt.evidence.listBanks().filter((bank) => bank.profileId === profileId);
  if (linked.length === 0) {
    ctx.ui.notify(
      notice(
        "Esse concurso ainda não tem banco de questões ligado.",
        action("Ligar um banco", "/concurso link"),
        technical(`concurso: ${profileId}; uso: /concurso link <perfil> <banco>`),
      ),
      "error",
    );
    return;
  }

  const all = linked.flatMap((bank) => rt.evidence.listQuestions(bank.bankId));
  const allowGenerated = linked.some((bank) => bank.origin === "ai_generated");
  const seed = Date.now();
  const drawn = drawProfileExam(profile, all, seed, { allowGenerated });
  if (drawn.questionIds.length === 0) {
    ctx.ui.notify(
      notice(
        "Os bancos ligados a esse concurso não têm questões compatíveis com o formato.",
        technical(`concurso: ${profileId}`),
      ),
      "error",
    );
    return;
  }

  const selection = parsed.diagnostic ? diagnosticSelection(rt, drawn.questionIds, linked) : null;
  const questionIds = selection === null ? drawn.questionIds : selection.kept.map((question) => question.questionId);
  if (questionIds.length === 0) {
    const skipped = selectionNotice(selection)[0] ?? "nenhuma questão exibível";
    ctx.ui.notify(notice(skipped, "Nenhuma questão disponível para o treino diagnóstico."), "error");
    return;
  }

  const minutes = parsed.minutesGiven ? parsed.minutes : profile.durationMinutes;
  const drawnSections = sectionByQuestion(profile, drawn.questionIds, drawn.shortfalls);
  const sections: Record<string, string> = {};
  for (const questionId of questionIds) {
    const sectionId = drawnSections[questionId];
    if (sectionId !== undefined) sections[questionId] = sectionId;
  }
  const warnings = shortfallWarnings(profile, drawn.shortfalls);
  const startedAt = new Date().toISOString();
  const deadlineAt = new Date(startedAt).getTime() + minutes * 60_000;
  const diagnostic = parsed.diagnostic;
  const target: Target = {
    targetId: diagnostic ? `diagnostic:profile:${profileId}:${seed}` : `exam:profile:${profileId}:${seed}`,
    statement: diagnostic
      ? `${profile.title} — treino diagnóstico · ${questionIds.length} questão(ões)`
      : `${profile.title} — ${questionIds.length} questão(ões) · ${minutes} min`,
    domainId: examSimulationPack.id,
    domainVersion: examSimulationPack.version,
    retention: "descartar",
    requiredSlots: [],
    hiddenCues: [],
    publicParameters: {
      bankId: `profile:${profileId}`,
      seed,
      n: questionIds.length,
      allowGenerated,
      startedAt,
      profileId,
      questionIds,
      sections,
      ...(diagnostic ? { mode: "diagnostic", diagnostic: freshDiagnostic(questionIds) } : {}),
    },
  };

  const sessionId = `exam-${seed.toString(36)}`;
  const harness = Harness.begin(
    examSimulationPack,
    rt.store,
    sessionId,
    target,
    undefined,
    diagnostic
      ? { mode: "diagnostic_training" }
      : { mode: "exam_simulation", deadlineAt: new Date(deadlineAt).toISOString() },
  );
  rt.session = { harness, target };
  wiredExams.add(harness);

  ensureHooks(rt);
  if (!diagnostic) armDeadline(rt, ctx, new Date(deadlineAt).toISOString());
  rt.refreshUi(ctx);
  startExamClock(rt, ctx);
  const first = rt.evidence.getQuestion(questionIds[0] ?? "");
  const lines = [
    diagnostic
      ? `${profile.title} · treino diagnóstico · ${questionIds.length} questão(ões) · sem cronômetro.`
      : `${profile.title} · ${questionIds.length} questão(ões) · ${minutes} min.`,
    ...warnings,
    ...(diagnostic ? selectionNotice(selection) : []),
  ];
  if (first !== null) lines.push(promptWithFigures(rt, first, 0, questionIds.length));
  ctx.ui.notify(lines.join("\n"), warnings.length === 0 ? "info" : "error");
}

/** The drawn items are contiguous per section in profile order (S-125). */
function sectionByQuestion(
  profile: ExamProfile,
  questionIds: readonly string[],
  shortfalls: readonly { sectionId: string; missing: number }[],
): Record<string, string> {
  const byQuestion: Record<string, string> = {};
  let offset = 0;
  for (const section of profile.sections) {
    const missing = shortfalls.find((shortfall) => shortfall.sectionId === section.id)?.missing ?? 0;
    const count = Math.max(0, section.count - missing);
    for (let index = 0; index < count; index++) {
      const questionId = questionIds[offset++];
      if (questionId !== undefined) byQuestion[questionId] = section.id;
    }
  }
  return byQuestion;
}

function shortfallWarnings(
  profile: ExamProfile,
  shortfalls: readonly { sectionId: string; missing: number }[],
): string[] {
  return shortfalls.map((shortfall) => {
    const section = profile.sections.find((item) => item.id === shortfall.sectionId);
    const label = section?.label ?? shortfall.sectionId;
    const noun = section?.kind === "discursive" ? "discursivas" : "objetivas";
    return `Atenção — seção ${label}: faltam ${shortfall.missing} ${noun} nos bancos ligados.`;
  });
}

/**
 * S-121 — reattach the interrupted simulation after a restart.
 *
 * The stored target carries the bank, the seed and the start time, so the same
 * questions come back (S-104). The harness owns the attempts and the deadline;
 * this module re-installs the answer-capture hooks, the clock and — when the
 * deadline passed while Pi was closed — hands the simulation in with
 * `submittedAt` set to that deadline, so the result stored by S-119 keeps the
 * real closing time.
 */
export function restoreExam(rt: LearningOsRuntime, ctx: ExtensionContext): "none" | "resumed" | "submitted" {
  const session = examSessionToRestore(rt);
  if (session === null) return "none";
  const snapshot = session.harness.snapshot();
  if (snapshot.submittedAt !== null) {
    stopExamClock();
    return "none";
  }

  rt.session = session;
  const harness = session.harness;
  // The refresh wrapper calls this function; marking before any refresh keeps
  // that second call a no-op.
  if (wiredExams.has(harness)) return "none";
  wiredExams.add(harness);
  ensureHooks(rt);

  // S-154: the diagnostic training has no clock, so it only resumes.
  if ((snapshot.mode ?? "study") === "diagnostic_training") {
    rt.refreshUi(ctx);
    notifyDiagnosticResumed(rt, ctx);
    return "resumed";
  }

  if (deadlinePassed(snapshot)) {
    clearDeadline(rt);
    stopExamClock();
    const deadline = snapshot.deadlineAt;
    harness.submitExam(deadline === null || deadline === undefined ? undefined : new Date(deadline));
    cleanupExamExports(rt);
    ctx.ui.notify("O simulado terminou enquanto o Pi estava fechado — ele foi entregue.", "info");
    void showReport(rt, ctx);
    rt.refreshUi(ctx);
    return "submitted";
  }

  if (snapshot.deadlineAt !== null && snapshot.deadlineAt !== undefined) {
    armDeadline(rt, ctx, snapshot.deadlineAt);
  }
  rt.refreshUi(ctx);
  startExamClock(rt, ctx);
  notifyResumed(rt, ctx, snapshot);
  return "resumed";
}

/** The exam to rebuild: the attached one when it is a simulation, otherwise the
 * newest stored exercise when it is one. A new Pi process starts with no
 * `rt.session`, so the store is the only way back (invariant 6). */
function examSessionToRestore(rt: LearningOsRuntime): { harness: Harness; target: Target } | null {
  if (rt.session !== null) {
    return isExamSession(rt.session.harness.snapshot()) ? rt.session : null;
  }
  const latest = rt.store.listExercises(1)[0];
  if (!latest || latest.domainId !== examSimulationPack.id) return null;
  const stored = rt.store.load(latest.sessionId);
  if (stored === null || !isExamSession(stored)) return null;
  const harness = Harness.resume(examSimulationPack, rt.store, latest.sessionId);
  return { harness, target: stored.target };
}

/** `simulado retomado: q <i>/<n> · <mm:ss> restantes`, then the current question. */
function notifyResumed(rt: LearningOsRuntime, ctx: ExtensionContext, snapshot: ExerciseState): void {
  const parameters = readExamParameters(snapshot.target.publicParameters);
  const view = examView(rt);
  const total = view?.questions.length ?? parameters?.n ?? 0;
  const answered = snapshot.attempts.length;
  const index = Math.min(answered + 1, total);
  const clock = formatExamClock(examRemainingMs(snapshot.deadlineAt));
  const line = `simulado retomado: q ${index}/${total} · ${clock} restantes`;
  const current = view?.questions[answered];
  if (current !== undefined) {
    ctx.ui.notify(notice(line, promptWithFigures(rt, current, answered, total)), "info");
    return;
  }
  const tail = total > 0 && answered >= total ? action("Ver o resultado", "/exam submit") : null;
  ctx.ui.notify(tail === null ? line : notice(line, "Todas as questões respondidas.", tail), "info");
}

async function showProgressOrReport(rt: LearningOsRuntime, ctx: ExtensionContext): Promise<void> {
  const session = rt.session;
  if (!session || !isExamSession(session.harness.snapshot())) {
    ctx.ui.notify(USAGE, "info");
    return;
  }
  if (session.harness.snapshot().mode === "diagnostic_training") {
    showDiagnosticProgress(rt, ctx);
    return;
  }
  const snapshot = session.harness.snapshot();
  if (snapshot.submittedAt !== null) {
    await showReport(rt, ctx);
    return;
  }
  if (deadlinePassed(snapshot)) {
    finishExam(rt);
    ctx.ui.notify("Simulado entregue: tempo esgotado.", "info");
    await showReport(rt, ctx);
    return;
  }

  const view = examView(rt);
  if (view === null) {
    ctx.ui.notify("O banco deste simulado não está mais disponível.", "error");
    return;
  }
  const line = examProgressText(snapshot) ?? `simulado: ${view.questions.length} questões`;
  const current = view.questions[snapshot.attempts.length];
  if (current === undefined) {
    ctx.ui.notify(notice(line, "Todas as questões respondidas.", action("Ver o resultado", "/exam submit")), "info");
    return;
  }
  ctx.ui.notify(notice(line, promptWithFigures(rt, current, snapshot.attempts.length, view.questions.length)), "info");
}

/** `/exam history [--bank <id>] [--n 20]`: one durable line per simulation. */
function showHistory(rt: LearningOsRuntime, ctx: ExtensionContext, args: string): void {
  const { bankId, limit } = parseHistoryArgs(args);
  const results = rt.store.listExamResults(bankId === undefined ? { limit } : { limit, bankId });
  if (results.length === 0) {
    ctx.ui.notify("Nenhum simulado registrado.", "info");
    return;
  }
  const lines = results.map((result) => {
    const elapsed = Date.parse(result.submittedAt) - Date.parse(result.startedAt);
    return (
      `${result.submittedAt.slice(0, 10)} · ${result.bankId} · ${result.correct}/${result.total} · ` +
      `pendentes: ${result.pending} · ${formatExamClock(elapsed)} · ${result.examId.slice(0, 8)}`
    );
  });
  ctx.ui.notify(`Histórico de simulados\n${lines.join("\n")}`, "info");
}

function parseHistoryArgs(args: string): { bankId?: string; limit: number } {
  const tokens = args.split(/\s+/).filter((token) => token !== "");
  let bankId: string | undefined;
  let limit = 20;
  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] ?? "";
    if (token === "--bank") {
      const value = (tokens[++index] ?? "").trim();
      if (value === "") throw new Error("--bank exige um banco");
      bankId = value;
      continue;
    }
    if (token === "--n") {
      limit = positiveInteger(tokens[++index], "--n");
    }
  }
  return bankId === undefined ? { limit } : { bankId, limit };
}

/** `/exam report <examId|prefix|last>`: the stored text, no model call. */
function showStoredReport(rt: LearningOsRuntime, ctx: ExtensionContext, selector: string): void {
  if (selector === "") {
    ctx.ui.notify(USAGE, "error");
    return;
  }
  const examId =
    selector === "last" ? (rt.store.listExamResults({ limit: 1 })[0]?.examId ?? null) : resolveExamId(rt, selector);
  const result = examId === null ? null : rt.store.getExamResult(examId);
  if (result === null) {
    ctx.ui.notify(notice("Não encontrei esse simulado.", technical(`simulado: ${selector}`)), "error");
    return;
  }
  ctx.ui.notify(withRegradeFooter(result), "info");
}

/** Exact id first, then a unique-enough newest prefix. */
function resolveExamId(rt: LearningOsRuntime, selector: string): string | null {
  if (rt.store.getExamResult(selector) !== null) return selector;
  const match = rt.store.listExamResults().find((result) => result.examId.startsWith(selector));
  return match?.examId ?? null;
}

/**
 * `/exam regrade [<examId>|last]` (S-122): grades the pending discursive items
 * of a submitted simulation and updates its stored result. Each call passes the
 * budget gate; a refusal leaves that item pending with the reason.
 */
async function regradeExam(rt: LearningOsRuntime, ctx: ExtensionContext, selector: string): Promise<void> {
  if (examBeforeSubmission(rt)) {
    ctx.ui.notify(
      notice("Simulado em andamento. Entregue antes de corrigir.", action("Entregar o simulado", "/exam submit")),
      "error",
    );
    return;
  }

  const name = selector === "" ? "last" : selector;
  const examId =
    name === "last" ? (rt.store.listExamResults({ limit: 1 })[0]?.examId ?? null) : resolveExamId(rt, name);
  const result = examId === null ? null : rt.store.getExamResult(examId);
  if (result === null) {
    ctx.ui.notify(notice("Não encontrei esse simulado.", technical(`simulado: ${name}`)), "error");
    return;
  }

  const pending = result.items.filter((item) => item.kind === "discursive" && item.outcome === "pending");
  if (pending.length === 0) {
    ctx.ui.notify("Nenhuma resposta discursiva pendente neste simulado.", "info");
    return;
  }

  const byId = new Map(rt.evidence.listQuestions(result.bankId).map((question) => [question.questionId, question]));
  const previous = rt.session;
  const session = examSessionFor(rt, result.examId);
  if (session === null) {
    ctx.ui.notify("Não consegui reabrir este simulado para corrigir.", "error");
    return;
  }

  rt.session = session;
  const lines: string[] = [];
  let graded = 0;
  try {
    for (const item of pending) {
      const rubricId = byId.get(item.questionId)?.rubricId;
      if (rubricId === undefined) {
        lines.push(`${item.questionId}: sem rubrica — pendente.`);
        continue;
      }
      const outcome = await gradeAnswer(rt, ctx, { rubricId, answer: item.answer, attemptId: null });
      if (outcome.kind !== "ok" || outcome.result === null) {
        lines.push(`${item.questionId}: ${outcome.message}`);
        continue;
      }
      item.outcome = "graded";
      item.rubricScore = outcome.result.total;
      item.rubricMax = outcome.result.max;
      result.pending = Math.max(0, result.pending - 1);
      graded += 1;
      lines.push(`${item.questionId}: ${outcome.result.total}/${outcome.result.max} (${outcome.result.label})`);
    }
  } finally {
    rt.session = previous;
  }

  rt.store.updateExamResult(result);
  const summary = `avaliadas: ${graded} · pendentes: ${result.pending}`;
  ctx.ui.notify(
    [notice("Correção do simulado.", technical(`simulado: ${result.examId}`)), ...lines, summary].join("\n"),
    graded > 0 ? "info" : "error",
  );
}

/** The attached submitted simulation, or the one rebuilt from the store. */
function examSessionFor(rt: LearningOsRuntime, examId: string): { harness: Harness; target: Target } | null {
  if (rt.session !== null) {
    const snapshot = rt.session.harness.snapshot();
    if (snapshot.sessionId === examId && snapshot.mode === "exam_simulation") return rt.session;
  }
  const stored = rt.store.load(examId);
  if (stored === null || (stored.mode ?? "study") !== "exam_simulation") return null;
  return { harness: Harness.resume(examSimulationPack, rt.store, examId), target: stored.target };
}

/** A grade written after submission (S-122) is appended, never spliced into the stored text. */
function withRegradeFooter(result: ExamResult): string {
  const footer = result.items
    .filter(
      (item) =>
        item.kind === "discursive" && item.outcome === "graded" && item.rubricScore !== null && item.rubricMax !== null,
    )
    .map((item) => `Rubrica: ${item.questionId} — ${item.rubricScore}/${item.rubricMax}`);
  return [result.reportText, ...footer].join("\n");
}

async function submitAndReport(rt: LearningOsRuntime, ctx: ExtensionContext): Promise<void> {
  const session = rt.session;
  if (!session) {
    ctx.ui.notify("Não há simulado em andamento para entregar.", "info");
    return;
  }
  const snapshot = session.harness.snapshot();
  if (snapshot.mode === "diagnostic_training") {
    finishDiagnostic(rt, ctx);
    return;
  }
  if (snapshot.mode !== "exam_simulation") {
    ctx.ui.notify("Não há simulado em andamento para entregar.", "info");
    return;
  }
  finishExam(rt);
  await showReport(rt, ctx);
}

function finishExam(rt: LearningOsRuntime): void {
  const session = rt.session;
  if (!session) return;
  const snapshot = session.harness.snapshot();
  if (snapshot.mode !== "exam_simulation") return;
  if (snapshot.submittedAt === null) session.harness.submitExam();
  // S-124: the exported copies of the stimulus figures are disposable (ADR-014
  // §4); handing the simulation in deletes them, as `/close` does.
  cleanupExamExports(rt);
  clearDeadline(rt);
  // S-141: the clock ends with the simulation.
  stopExamClock();
}

/** `/close` and submission share the disposable `.open/` folder; originals stay. */
function cleanupExamExports(rt: LearningOsRuntime): void {
  if (rt.paths?.figuresDir) cleanupExports(rt.paths.figuresDir);
}

async function showReport(rt: LearningOsRuntime, ctx: ExtensionContext): Promise<void> {
  const session = rt.session;
  if (!session || session.harness.snapshot().mode !== "exam_simulation") return;
  const snapshot = session.harness.snapshot();
  const report = await buildReport(rt, ctx, snapshot);
  // The row is written on every report path (submit, deadline, reattach); the
  // store keeps the first one because recording is idempotent on examId.
  if (report.result !== null) rt.store.recordExamResult(report.result);
  ctx.ui.notify(report.text, "info");
  rt.refreshUi(ctx);
}

interface DiscursiveGrade {
  graded: boolean;
  label: RubricResult["label"] | null;
  score: number | null;
  max: number | null;
  message: string;
}

interface BuiltReport {
  text: string;
  result: ExamResult | null;
}

async function buildReport(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  snapshot: ExerciseState,
): Promise<BuiltReport> {
  const view = examView(rt);
  if (view === null) {
    return {
      text: "Resultado indisponível — o banco deste simulado não está mais disponível.",
      result: null,
    };
  }
  const { bank, parameters, questions, profile } = view;
  const sectionOf = (questionId: string): string | null => parameters.sections?.[questionId] ?? null;
  const answers: ExamAnswer[] = [];
  const items: ExamItemInput[] = [];
  const rows: string[] = [];
  const gradeLines: string[] = [];
  const feedback = feedbackByAttempt(rt, snapshot.sessionId);
  let unanswered = 0;
  let pending = 0;
  let graded = 0;

  for (const [index, question] of questions.entries()) {
    const attempt = snapshot.attempts[index];
    if (attempt === undefined) {
      unanswered += 1;
      items.push({
        questionId: question.questionId,
        kind: question.kind,
        skills: question.skills,
        answer: null,
        section: sectionOf(question.questionId),
      });
      rows.push(`${index + 1}. ${question.questionId} · não respondida`);
      continue;
    }

    const previous =
      index === 0 ? parameters.startedAt : (snapshot.attempts[index - 1]?.createdAt ?? parameters.startedAt);
    const elapsed = Date.parse(attempt.createdAt) - Date.parse(previous);
    let status: string;

    if (question.kind === "discursive") {
      // S-105: the rubric is the one the notice names; a grade never becomes a
      // verification, so the answer stays `ok: null` for the score.
      answers.push({ questionId: question.questionId, ok: null });
      const grade = await gradeDiscursive(rt, ctx, question, attempt.attemptId, attempt.production, feedback);
      if (grade.graded) {
        graded += 1;
        status = `avaliada — ${grade.label}`;
      } else {
        pending += 1;
        status = "pendente";
      }
      items.push({
        questionId: question.questionId,
        kind: question.kind,
        skills: question.skills,
        answer: attempt.production,
        answeredAt: attempt.createdAt,
        rubricScore: grade.score,
        rubricMax: grade.max,
        section: sectionOf(question.questionId),
      });
      gradeLines.push(...grade.message.split("\n").map((line) => `    ${line}`));
    } else {
      const ok = rt.evidence.verifyAnswer(question.questionId, attempt.production).ok;
      answers.push({ questionId: question.questionId, ok });
      items.push({
        questionId: question.questionId,
        kind: question.kind,
        skills: question.skills,
        answer: attempt.production,
        ok,
        answeredAt: attempt.createdAt,
        ...(question.kind === "multiple_choice" ? { optionCount: (question.options ?? []).length } : {}),
        section: sectionOf(question.questionId),
      });
      status = ok ? "acerto ✓" : "erro ✗";
    }

    rows.push(
      `${index + 1}. ${question.questionId} · ${status} · ${formatExamClock(elapsed)} · ${oneLine(attempt.production)}`,
    );
  }

  const score = scoreExam(answers);
  // S-152: only confirmed rules reach the report; with none, it is exactly as
  // before. The score is always formative, never an official grade.
  const rules = confirmedRules(rt, parameters.profileId);
  const ruled = rules === null ? null : scoreWithRules(answers, parameters.sections ?? {}, rules);
  const submittedAtIso = typeof snapshot.submittedAt === "string" ? snapshot.submittedAt : new Date().toISOString();
  const submittedAt = Date.parse(submittedAtIso);
  const totalElapsed = (Number.isFinite(submittedAt) ? submittedAt : Date.now()) - Date.parse(parameters.startedAt);
  const result = buildExamResult({
    examId: snapshot.sessionId,
    bankId: parameters.bankId,
    profileId: parameters.profileId ?? null,
    startedAt: parameters.startedAt,
    submittedAt: submittedAtIso,
    minutes: examMinutes(parameters.startedAt, snapshot.deadlineAt),
    skills: parameters.skills ?? null,
    questions: items,
    reportText: "",
  });
  // S-168: where the time went, from the same seconds the result stores.
  const pace = paceReport(result, rules?.sectionWeights);
  const text = [
    `Este é o resultado do simulado — ${examTitle(bank, profile)}`,
    ...rows,
    ...gradeLines,
    `Acertos: ${score.correct}/${score.total} respondidas · pendentes: ${pending} · ` +
      `não respondidas: ${unanswered} · tempo total: ${formatExamClock(totalElapsed)}` +
      (graded === 0 ? "" : ` · avaliadas por rubrica: ${graded}`),
    ...ruledScoreLines(ruled),
    ...formatPaceReport(pace),
  ].join("\n");
  result.reportText = text;
  return { text, result };
}

/** S-152: the confirmed rules of the profile, or null when it has none. */
function confirmedRules(rt: LearningOsRuntime, profileId: string | null | undefined): ExamRules | null {
  if (profileId === null || profileId === undefined) return null;
  const confirmed = rt.evidence.listExamRules(profileId, { status: "confirmed" });
  if (confirmed.length === 0) return null;
  // S-152: a negative section is only allowed when the edital itself says so;
  // a learner or past-exam rule never lifts the floor.
  const usable = confirmed.filter((rule) => rule.key !== "allowNegative" || rule.origin.kind === "edital");
  return rulesFrom(usable.map((rule) => ({ key: rule.key, value: rule.value })));
}

/** The report's ruled lines; empty when the simulation had no confirmed rules. */
function ruledScoreLines(ruled: RuledScore | null): string[] {
  if (ruled === null) return [];
  const lines = [
    `Nota formativa, não oficial — bruta: ${ruled.raw} · ` +
      `ponderada: ${formatPoints(ruled.weighted)}/${formatPoints(ruled.max)}`,
  ];
  for (const eliminated of ruled.eliminated) {
    const section = eliminated.sectionId === "total" ? "total" : eliminated.sectionId;
    lines.push(
      `Mínimo eliminatório não atingido — ${section}: ` +
        `${formatFraction(eliminated.got)} < ${formatFraction(eliminated.min)}`,
    );
  }
  return lines;
}

function formatPoints(value: number): string {
  return Number.isInteger(value) ? String(value) : value.toFixed(2);
}

function formatFraction(value: number): string {
  return value.toFixed(2);
}

/** The configured duration; the deadline is the only place the exam carries it. */
function examMinutes(startedAt: string, deadlineAt: string | null | undefined): number {
  if (deadlineAt === null || deadlineAt === undefined) return 0;
  const elapsed = Date.parse(deadlineAt) - Date.parse(startedAt);
  return Number.isFinite(elapsed) ? Math.round(elapsed / 60_000) : 0;
}

/** The rubric feedback already stored for this simulation, by attempt id. */
function feedbackByAttempt(rt: LearningOsRuntime, sessionId: string): Map<string, RubricFeedback> {
  const index = new Map<string, RubricFeedback>();
  for (const feedback of rt.store.listRubricFeedback(sessionId)) {
    if (feedback.attemptId !== null) index.set(feedback.attemptId, feedback);
  }
  return index;
}

/**
 * Grades one discursive answer with the rubric stored with its bank (S-105).
 * A missing rubric or a refused budget leaves it pending; the report says why.
 */
async function gradeDiscursive(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  question: QuestionMeta,
  attemptId: string,
  answer: string,
  stored: Map<string, RubricFeedback>,
): Promise<DiscursiveGrade> {
  const rubricId = question.rubricId;
  if (rubricId === undefined) {
    return {
      graded: false,
      label: null,
      score: null,
      max: null,
      message: `${question.questionId}: sem rubrica — pendente.`,
    };
  }
  const rubric = loadRubric(rubricId, rt.evidence);
  if (rubric === null) {
    return {
      graded: false,
      label: null,
      score: null,
      max: null,
      message: `${question.questionId}: rubrica '${rubricId}' não encontrada — pendente.`,
    };
  }

  const previous = stored.get(attemptId);
  if (previous !== undefined) {
    // A repeated report (or a resumed session) shows the grade once; it never
    // pays for the same answer twice.
    return {
      graded: true,
      label: previous.label,
      score: previous.total,
      max: previous.max,
      message: formatRubricReport(rubric, resultOf(previous)),
    };
  }

  const outcome = await gradeAnswer(rt, ctx, { rubricId, answer, attemptId });
  if (outcome.kind === "ok" && outcome.result !== null) {
    return {
      graded: true,
      label: outcome.result.label,
      score: outcome.result.total,
      max: outcome.result.max,
      message: outcome.message,
    };
  }
  return { graded: false, label: null, score: null, max: null, message: `${question.questionId}: ${outcome.message}` };
}

function resultOf(feedback: RubricFeedback): RubricResult {
  return {
    rubricId: feedback.rubricId,
    scores: feedback.scores,
    total: feedback.total,
    max: feedback.max,
    label: feedback.label,
  };
}

function examView(rt: LearningOsRuntime): ExamView | null {
  const session = rt.session;
  if (!session) return null;
  const parameters = readExamParameters(session.target.publicParameters);
  if (parameters === null) return null;

  // S-125: a profile exam carries its exact draw, so the same items come back
  // even if a linked bank is replaced while the simulation is open.
  if (parameters.profileId !== undefined && parameters.questionIds !== undefined) {
    const profile = rt.evidence.getProfile(parameters.profileId);
    const questions = parameters.questionIds.flatMap((questionId) => {
      const question = rt.evidence.getQuestion(questionId);
      return question === null ? [] : [question];
    });
    return { parameters, bank: null, profile, questions };
  }

  const bank = rt.evidence.getBank(parameters.bankId);
  if (bank === null) return null;
  const all = rt.evidence.listQuestions(parameters.bankId);
  const ids = drawQuestions(
    all,
    parameters.n,
    parameters.seed,
    drawOptions(parameters.skills ?? null, parameters.allowGenerated, parameters.kind),
  );
  const byId = new Map(all.map((question) => [question.questionId, question]));
  const questions = ids.flatMap((questionId) => {
    const question = byId.get(questionId);
    return question === undefined ? [] : [question];
  });
  return { parameters, bank, profile: null, questions };
}

/**
 * S-124 — the question in front of the learner while a simulation is running,
 * or null outside a simulation and after submission (review follows the phase
 * rule again). `/figure` uses it to ask `figureVisible` about the right item.
 */
export function currentQuestionId(rt: LearningOsRuntime): string | null {
  const session = rt.session;
  if (!session) return null;
  const snapshot = session.harness.snapshot();
  if (snapshot.mode !== "exam_simulation" || snapshot.submittedAt !== null) return null;
  return examView(rt)?.questions[snapshot.attempts.length]?.questionId ?? null;
}

function drawOptions(
  skills: string[] | null,
  allowGenerated: boolean,
  kind?: ExamKind,
): { skills?: string[]; allowGenerated: boolean; kind?: ExamKind } {
  const options: { skills?: string[]; allowGenerated: boolean; kind?: ExamKind } = { allowGenerated };
  if (skills !== null) options.skills = skills;
  if (kind !== undefined) options.kind = kind;
  return options;
}

function ensureHooks(rt: LearningOsRuntime): void {
  if (registeredHooks.has(rt)) return;
  registeredHooks.add(rt);
  rt.pi.on("input", async (event, ctx) => handleInput(rt, typeof event.text === "string" ? event.text : "", ctx));
  rt.pi.on("context", async (event) => {
    const messages = await handleContext(rt, event.messages);
    return messages === undefined ? undefined : { messages: messages as typeof event.messages };
  });
  rt.pi.on("tool_call", async (event) => {
    if (!examBeforeSubmission(rt)) return undefined;
    if (event.toolName !== "study_status") return undefined;
    return {
      block: true,
      reason: "Simulado em andamento — o estado estruturado abre depois da entrega.",
    };
  });
}

function examBeforeSubmission(rt: LearningOsRuntime): boolean {
  if (!rt.session) return false;
  const snapshot = rt.session.harness.snapshot();
  return snapshot.mode === "exam_simulation" && snapshot.submittedAt === null;
}

async function handleInput(
  rt: LearningOsRuntime,
  text: string,
  ctx: ExtensionContext,
): Promise<InputResult | undefined> {
  const session = rt.session;
  if (!session) return undefined;
  const snapshot = session.harness.snapshot();
  if (snapshot.mode === "diagnostic_training") {
    return handleDiagnosticInput(rt, session, text, ctx);
  }
  if (snapshot.mode !== "exam_simulation" || snapshot.submittedAt !== null) return undefined;
  if (text === "" || text.startsWith("/")) return undefined;

  if (deadlinePassed(snapshot)) {
    finishExam(rt);
    ctx.ui.notify("Simulado entregue: tempo esgotado — a resposta não foi registrada.", "error");
    await showReport(rt, ctx);
    return { action: "handled" };
  }

  const view = examView(rt);
  if (view === null) {
    ctx.ui.notify("O banco deste simulado não está mais disponível.", "error");
    return { action: "handled" };
  }
  const answered = snapshot.attempts.length;
  if (answered >= view.questions.length) {
    ctx.ui.notify(notice("Todas as questões já foram respondidas.", action("Ver o resultado", "/exam submit")), "info");
    return { action: "handled" };
  }

  try {
    // The generic capture hook only records a production while the phase awaits
    // one; every answer reopens that production here, so that path never sees an
    // exam answer first (and never leaks the recording verifier to the tutor).
    session.harness.closeSource();
    session.harness.submitAttempt(text);
  } catch (error) {
    if (error instanceof HarnessError && error.code === "exam_time_over") {
      finishExam(rt);
      ctx.ui.notify("Simulado entregue: tempo esgotado — a resposta não foi registrada.", "error");
      await showReport(rt, ctx);
      return { action: "handled" };
    }
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(notice("Não consegui registrar a resposta.", technical(message)), "error");
    return { action: "handled" };
  }

  const echo = recordedAnswerEcho(view.questions[answered], text);
  const next = session.harness.snapshot();
  const nextQuestion = view.questions[next.attempts.length];
  const progress = `resposta ${next.attempts.length}/${view.questions.length} registrada`;
  if (nextQuestion === undefined) {
    ctx.ui.notify(notice(`${echo} (${progress}).`, action("Ver o resultado", "/exam submit")), "info");
  } else {
    ctx.ui.notify(
      notice(
        `${echo} (${progress}).`,
        promptWithFigures(rt, nextQuestion, next.attempts.length, view.questions.length),
      ),
      "info",
    );
  }
  rt.refreshUi(ctx);
  // Exactly this reaches the tutor: never the answer, never a key.
  return { action: "transform", text: ANSWER_RECORDED };
}

// ---- S-154: diagnostic training ------------------------------------------

/** A session is an exam or a diagnostic training; both live in the target (invariant 6). */
function isExamSession(state: ExerciseState): boolean {
  return state.mode === "exam_simulation" || state.mode === "diagnostic_training";
}

/** A session that still accepts answers: not submitted, not a finished diagnostic. */
function examRunning(state: ExerciseState): boolean {
  if (state.mode === "exam_simulation") return state.submittedAt === null;
  if (state.mode !== "diagnostic_training") return false;
  const parameters = readExamParameters(state.target.publicParameters);
  return parameters?.diagnostic?.done !== true;
}

function freshDiagnostic(drawn: readonly string[]): DiagnosticParameters {
  return { drawn: [...drawn], answered: {}, phase: "ask", current: drawn[0] ?? null, asked: [], gaps: [] };
}

function diagnosticState(session: {
  harness: Harness;
  target: Target;
}): { parameters: ExamParameters; diagnostic: DiagnosticParameters } | null {
  const parameters = readExamParameters(session.target.publicParameters);
  if (parameters === null || parameters.mode !== "diagnostic" || parameters.diagnostic === undefined) return null;
  return { parameters, diagnostic: parameters.diagnostic };
}

/**
 * Persists the diagnostic state in the target (invariant 6). `Harness.resume`
 * rebuilds it from the same parameters; nothing lives in the transcript.
 */
function saveDiagnostic(
  rt: LearningOsRuntime,
  session: { harness: Harness; target: Target },
  diagnostic: DiagnosticParameters,
): void {
  session.target.publicParameters = {
    ...session.target.publicParameters,
    mode: "diagnostic",
    diagnostic: {
      ...diagnostic,
      drawn: [...diagnostic.drawn],
      answered: { ...diagnostic.answered },
      asked: [...diagnostic.asked],
      gaps: diagnostic.gaps.map((gap) => ({ ...gap })),
    },
  };
  const state = session.harness.snapshot();
  state.target = session.target;
  rt.store.save(state);
}

/** The bank a diagnostic draws from; a profile diagnostic uses its linked banks. */
function diagnosticBank(rt: LearningOsRuntime, parameters: ExamParameters): ExamQuestionMeta[] {
  if (parameters.profileId !== undefined) {
    const linked = rt.evidence.listBanks().filter((bank) => bank.profileId === parameters.profileId);
    if (linked.length > 0) return linked.flatMap((bank) => rt.evidence.listQuestions(bank.bankId));
  }
  return rt.evidence.listQuestions(parameters.bankId);
}

function questionById(rt: LearningOsRuntime, questionId: string): QuestionMeta | null {
  return rt.evidence.getQuestion(questionId);
}

function questionSkill(rt: LearningOsRuntime, questionId: string): string {
  return questionById(rt, questionId)?.skills?.[0] ?? "";
}

/**
 * S-190 — the label of a resolution the tutor wrote because the bank carries
 * no commented answer for the missed item.
 */
export const TUTOR_EXPLANATION_LABEL = "explicação do tutor, sem gabarito comentado oficial";

/** S-190 — the missed question and the bank's own resolution, when it has one. */
export interface MissedQuestionResolution {
  questionId: string;
  bankId: string;
  skill: string;
  statement: string;
  options: string[];
  /** The bank's `padrão de resposta`; null when there is no commented resolution. */
  official: string | null;
}

/**
 * S-190 — what `/remediate` works with when no catalog target carries the
 * gap's skill: the question the learner missed in the diagnostic training,
 * plus the bank's `padrão de resposta` for it. The diagnostic state in the
 * attached session is the primary source; a stored result keeps it reachable
 * after the session was replaced or the page restarted (invariant 6).
 */
export function missedQuestionResolution(rt: LearningOsRuntime, skill: string): MissedQuestionResolution | null {
  const questionId = missedQuestionId(rt, skill);
  if (questionId === null) return null;
  const question = questionById(rt, questionId);
  if (question === null) return null;
  return {
    questionId,
    bankId: question.bankId,
    skill,
    statement: question.statement,
    options: question.options === undefined ? [] : [...question.options],
    official: officialResolution(rt, question),
  };
}

function missedQuestionId(rt: LearningOsRuntime, skill: string): string | null {
  const session = rt.session;
  if (session !== null) {
    const parameters = readExamParameters(session.target.publicParameters);
    const gap = parameters?.diagnostic?.gaps.find((candidate) => candidate.skill === skill);
    if (gap !== undefined) return gap.questionId;
  }
  for (const result of rt.store.listExamResults()) {
    if (result.mode !== "diagnostic" || result.gaps === undefined) continue;
    const gap = result.gaps.find((candidate) => candidate.skill === skill);
    if (gap !== undefined) return gap.questionId;
  }
  return null;
}

/** The rubric built from the padrão de resposta, one line per criterion. */
function officialResolution(rt: LearningOsRuntime, question: QuestionMeta): string | null {
  if (question.kind !== "discursive" || question.rubricId === undefined) return null;
  let rubric: Rubric | null;
  try {
    rubric = loadRubric(question.rubricId, rt.evidence);
  } catch {
    return null;
  }
  if (rubric === null) return null;
  const descriptors: string[] = [];
  for (const criterion of rubric.criteria) {
    let best = criterion.levels[0];
    for (const level of criterion.levels) {
      if (best === undefined || level.score > best.score) best = level;
    }
    if (best !== undefined) descriptors.push(`${criterion.title}: ${best.descriptor}`);
  }
  return descriptors.length === 0 ? null : descriptors.join("; ");
}

/** The tutor's proposal: its last recorded diagnosis, or the execution gap when there is none. */
function proposeDiagnosis(snapshot: ExerciseState): Diagnosis {
  const last = snapshot.lastDiagnosis;
  return last !== null && DIAGNOSES.includes(last) ? last : "sem_execucao";
}

async function handleDiagnosticInput(
  rt: LearningOsRuntime,
  session: { harness: Harness; target: Target },
  text: string,
  ctx: ExtensionContext,
): Promise<InputResult | undefined> {
  if (text === "" || text.startsWith("/")) return undefined;
  const context = diagnosticState(session);
  if (context === null) return undefined;
  const { parameters, diagnostic } = context;

  if (diagnostic.done === true) {
    ctx.ui.notify(notice("Treino diagnóstico encerrado.", action("Ver o resultado", "/exam submit")), "info");
    return { action: "handled" };
  }
  if (diagnostic.phase === "diagnose") {
    notifyDiagnosisPrompt(ctx, diagnostic.proposed ?? "sem_execucao");
    return { action: "handled" };
  }
  if (diagnostic.phase === "remediate") {
    // S-190 — once `/remediate` opened a question-based remediation on this
    // session, the conversation with the tutor is the remediation itself.
    if (hasOpenRemediation(rt, session.harness.snapshot().sessionId)) return undefined;
    ctx.ui.notify(REMEDIATION_HINT, "info");
    return { action: "handled" };
  }

  const questionId = diagnostic.current;
  const question = questionId === null ? null : questionById(rt, questionId);
  if (questionId === null || question === null) {
    ctx.ui.notify("O treino diagnóstico não tem questão atual.", "error");
    return { action: "handled" };
  }

  const phase = diagnostic.phase;
  try {
    session.harness.closeSource();
    session.harness.submitAttempt(text);
  } catch (error) {
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(notice("Não consegui registrar a resposta.", technical(message)), "error");
    return { action: "handled" };
  }

  const ok = rt.evidence.verifyAnswer(questionId, text).ok;
  diagnostic.answered[questionId] = ok;
  diagnostic.asked.push(questionId);
  if (phase === "retest") {
    const gap = diagnostic.gaps.find((candidate) => candidate.retestQuestionId === questionId);
    if (gap !== undefined) gap.retestOk = ok;
  }
  runDiagnosticStep(rt, ctx, session, parameters, diagnostic, recordedAnswerNotice(question, text));
  return { action: "handled" };
}

const REMEDIATION_HINT = notice(
  "Abra a remediação para seguir ao reteste.",
  action("Abrir a remediação", "/remediate"),
  action("Próxima questão", "/exam next"),
);

/** S-190 — a question-based remediation kept the diagnostic session and is open. */
function hasOpenRemediation(rt: LearningOsRuntime, sessionId: string): boolean {
  return rt.store.listRemediations().some((entry) => entry.status === "open" && entry.sessionId === sessionId);
}

function diagnosisPrompt(proposed: Diagnosis): string {
  return notice(
    "Chegou a pausa diagnóstica: confira o diagnóstico desta questão.",
    `Diagnóstico proposto: ${DIAGNOSIS_TEXT[proposed]}.`,
    action("Concordo", "/exam confirm"),
    action("Discordo", "/exam contest"),
    action("Próxima questão", "/exam next"),
  );
}

function notifyDiagnosisPrompt(ctx: ExtensionContext, proposed: Diagnosis): void {
  ctx.ui.notify(diagnosisPrompt(proposed), "info");
}

/** Advances to the next diagnostic step and tells the learner exactly what it is. */
function runDiagnosticStep(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  session: { harness: Harness; target: Target },
  parameters: ExamParameters,
  diagnostic: DiagnosticParameters,
  echo?: string,
): void {
  const bank = diagnosticBank(rt, parameters);
  const previousPhase = diagnostic.phase;
  const missed = diagnostic.current;
  const missedSkill = missed === null ? "" : questionSkill(rt, missed);
  const step = nextDiagnosticStep(diagnostic, bank);
  const prefix = echo === undefined ? "" : `${echo}. `;
  const skippedRetest = previousPhase === "remediate" && step.kind !== "retest";

  switch (step.kind) {
    case "ask": {
      diagnostic.phase = "ask";
      diagnostic.current = step.questionId;
      saveDiagnostic(rt, session, diagnostic);
      const note = skippedRetest
        ? notice(
            "Reteste pulado: o banco não tem outra questão para esta habilidade.",
            technical(`habilidade: ${missedSkill}`),
          )
        : "";
      notifyDiagnosticQuestion(
        rt,
        ctx,
        parameters,
        diagnostic,
        step.questionId,
        note === "" ? prefix : `${prefix}${note}`,
      );
      return;
    }
    case "diagnose": {
      diagnostic.phase = "diagnose";
      diagnostic.current = step.questionId;
      diagnostic.proposed = proposeDiagnosis(session.harness.snapshot());
      saveDiagnostic(rt, session, diagnostic);
      const proposed = diagnostic.proposed ?? "sem_execucao";
      ctx.ui.notify(
        notice(
          prefix === "" ? diagnosisPrompt(proposed) : `${prefix}${diagnosisPrompt(proposed)}`,
          technical(`habilidade: ${step.skill}`),
        ),
        "info",
      );
      return;
    }
    case "remediate": {
      diagnostic.phase = "remediate";
      saveDiagnostic(rt, session, diagnostic);
      ctx.ui.notify(`${prefix}${REMEDIATION_HINT}`, "info");
      return;
    }
    case "retest": {
      diagnostic.phase = "retest";
      diagnostic.current = step.questionId;
      const gap = diagnostic.gaps.find((candidate) => candidate.questionId === missed);
      if (gap !== undefined) gap.retestQuestionId = step.questionId;
      saveDiagnostic(rt, session, diagnostic);
      const question = questionById(rt, step.questionId);
      // S-186 — the notice names the drawn question's own skills, never a skill
      // the item does not carry.
      const drawnSkills = question?.skills ?? [];
      const skillLine = drawnSkills.length > 0 ? drawnSkills.join(", ") : step.skill;
      const index = diagnostic.asked.length;
      const total = Math.max(parameters.n, index + 1);
      ctx.ui.notify(
        notice(
          `${prefix}Reteste sem ajuda, com a fonte fechada.`,
          technical(`habilidade: ${skillLine}`),
          ...(question === null ? [] : [promptWithFigures(rt, question, index, total)]),
        ),
        "info",
      );
      return;
    }
    case "done":
      finishDiagnostic(rt, ctx);
      return;
  }
}

function notifyDiagnosticQuestion(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  parameters: ExamParameters,
  diagnostic: DiagnosticParameters,
  questionId: string,
  prefix = "",
): void {
  const question = questionById(rt, questionId);
  if (question === null) {
    ctx.ui.notify(notice(`${prefix}A questão atual não está mais no banco.`), "error");
    return;
  }
  const index = diagnostic.asked.length;
  const total = Math.max(parameters.n, index + 1);
  const head = `${prefix}Treino diagnóstico — questão ${index + 1}/${total}`;
  ctx.ui.notify(notice(head, promptWithFigures(rt, question, index, total)), "info");
}

/** `/exam confirm`: the proposed diagnosis is accepted, the remediation opens. */
function confirmDiagnosis(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const context = currentDiagnostic(rt, ctx);
  if (context === null) return;
  const { session, diagnostic } = context;
  if (diagnostic.phase !== "diagnose") {
    ctx.ui.notify("Não há diagnóstico pendente.", "info");
    return;
  }
  const diagnosis = diagnostic.proposed ?? proposeDiagnosis(session.harness.snapshot());
  recordGap(rt, ctx, session, diagnostic, diagnosis, "confirmado");
}

/** `/exam contest <diagnóstico>`: one of the four diagnoses replaces the proposal. */
function contestDiagnosis(rt: LearningOsRuntime, ctx: ExtensionContext, value: string): void {
  const context = currentDiagnostic(rt, ctx);
  if (context === null) return;
  const { session, diagnostic } = context;
  if (diagnostic.phase !== "diagnose") {
    ctx.ui.notify("Não há diagnóstico pendente.", "info");
    return;
  }
  if (!DIAGNOSES.includes(value as Diagnosis)) {
    ctx.ui.notify(
      notice(
        "Esse diagnóstico inválido não foi aceito. Escolha uma destas opções:",
        ...DIAGNOSES.map((diagnosis) => action(DIAGNOSIS_TEXT[diagnosis], `/exam contest ${diagnosis}`)),
        technical(`diagnóstico informado: ${value}`),
      ),
      "error",
    );
    return;
  }
  recordGap(rt, ctx, session, diagnostic, value as Diagnosis, "contestado");
}

function recordGap(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
  session: { harness: Harness; target: Target },
  diagnostic: DiagnosticParameters,
  diagnosis: Diagnosis,
  label: string,
): void {
  const questionId = diagnostic.current;
  if (questionId === null) return;
  const skill = questionSkill(rt, questionId);
  const existing = diagnostic.gaps.find((gap) => gap.questionId === questionId);
  if (existing !== undefined) existing.diagnosis = diagnosis;
  else {
    diagnostic.gaps.push({ questionId, skill, diagnosis, retestQuestionId: null, retestOk: null });
  }
  diagnostic.proposed = diagnosis;
  diagnostic.phase = "remediate";
  saveDiagnostic(rt, session, diagnostic);
  // S-186 — the diagnosis is a gap of the S-72 store, with the exam as its
  // origin, so `/remediate <skill>` finds it right away.
  if (skill.trim() !== "") {
    const attempts = session.harness.snapshot().attempts;
    const attempt = [...attempts].reverse().find((candidate) => candidate.itemId === questionId) ?? attempts.at(-1);
    rt.store.appendGapEvent({
      at: new Date().toISOString(),
      kind: "opened",
      skill,
      diagnosis,
      reason: "exam_diagnostic",
      attemptIds: attempt === undefined ? [] : [attempt.attemptId],
    });
  }
  ctx.ui.notify(
    notice(
      `Diagnóstico ${label}: ${DIAGNOSIS_TEXT[diagnosis]}.`,
      action("Abrir a remediação", `/remediate ${skill}`),
      action("Próxima questão", "/exam next"),
      technical(`habilidade: ${skill}; diagnóstico: ${diagnosis}`),
    ),
    "info",
  );
}

/** `/exam next`: after the remediation the retest opens; a paused diagnosis asks first. */
function nextDiagnostic(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const context = currentDiagnostic(rt, ctx);
  if (context === null) return;
  const { session, parameters, diagnostic } = context;
  if (diagnostic.done === true) {
    showDiagnosticReport(rt, ctx, session.harness.snapshot().sessionId);
    return;
  }
  if (diagnostic.phase === "diagnose") {
    notifyDiagnosisPrompt(ctx, diagnostic.proposed ?? "sem_execucao");
    return;
  }
  runDiagnosticStep(rt, ctx, session, parameters, diagnostic);
}

/** The attached diagnostic training, or a plain message when there is none. */
function currentDiagnostic(
  rt: LearningOsRuntime,
  ctx: ExtensionContext,
): {
  session: { harness: Harness; target: Target };
  parameters: ExamParameters;
  diagnostic: DiagnosticParameters;
} | null {
  const session = diagnosticSession(rt);
  if (session === null) {
    ctx.ui.notify("Não há treino diagnóstico em andamento.", "info");
    return null;
  }
  const context = diagnosticState(session);
  if (context === null) {
    ctx.ui.notify("O estado do treino diagnóstico não está disponível.", "error");
    return null;
  }
  return { session, ...context };
}

/**
 * S-190 — the attached diagnostic training, or the newest stored one that is
 * not over. A remediation opens its own session, so `/exam next` (and the
 * card's "Ir para o reteste") must come back to the training it interrupted.
 */
function diagnosticSession(rt: LearningOsRuntime): { harness: Harness; target: Target } | null {
  const attached = rt.session;
  if (attached !== null && attached.harness.snapshot().mode === "diagnostic_training") return attached;

  for (const summary of rt.store.listExercises(200)) {
    const stored = rt.store.load(summary.sessionId);
    if (stored === null || stored.mode !== "diagnostic_training") continue;
    const parameters = readExamParameters(stored.target.publicParameters);
    if (parameters?.diagnostic === undefined || parameters.diagnostic.done === true) continue;
    const harness = Harness.resume(examSimulationPack, rt.store, summary.sessionId);
    const session = { harness, target: stored.target };
    rt.session = session;
    wiredExams.add(harness);
    ensureHooks(rt);
    return session;
  }
  return null;
}

/** A bare `/exam` during a diagnostic training: current step, never a score. */
function showDiagnosticProgress(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const session = rt.session;
  if (session === null) return;
  const context = diagnosticState(session);
  if (context === null) return;
  const { parameters, diagnostic } = context;
  if (diagnostic.done === true) {
    showDiagnosticReport(rt, ctx, session.harness.snapshot().sessionId);
    return;
  }
  if (diagnostic.phase === "diagnose") {
    notifyDiagnosisPrompt(ctx, diagnostic.proposed ?? "sem_execucao");
    return;
  }
  if (diagnostic.phase === "remediate") {
    ctx.ui.notify(REMEDIATION_HINT, "info");
    return;
  }
  if (diagnostic.current !== null) {
    notifyDiagnosticQuestion(rt, ctx, parameters, diagnostic, diagnostic.current);
  }
}

function notifyDiagnosticResumed(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const session = rt.session;
  if (session === null) return;
  const context = diagnosticState(session);
  if (context === null) return;
  const { parameters, diagnostic } = context;
  if (diagnostic.done === true) {
    ctx.ui.notify(notice("Treino diagnóstico encerrado.", action("Ver o resultado", "/exam submit")), "info");
    return;
  }
  if (diagnostic.phase === "diagnose") {
    notifyDiagnosisPrompt(ctx, diagnostic.proposed ?? "sem_execucao");
    return;
  }
  if (diagnostic.phase === "remediate") {
    ctx.ui.notify(
      notice(
        "O treino diagnóstico retomado continua de onde parou.",
        "Abra a remediação para seguir ao reteste.",
        action("Abrir a remediação", "/remediate"),
        action("Próxima questão", "/exam next"),
      ),
      "info",
    );
    return;
  }
  if (diagnostic.current !== null) {
    const index = diagnostic.asked.length;
    const total = Math.max(parameters.n, index + 1);
    const question = questionById(rt, diagnostic.current);
    ctx.ui.notify(
      notice(
        `O treino diagnóstico retomado continua na questão ${index + 1}/${total}.`,
        ...(question === null ? [] : [promptWithFigures(rt, question, index, total)]),
      ),
      "info",
    );
  }
}

/** `/exam submit` (or the last step): the diagnostic result is durable, apart from simulations. */
function finishDiagnostic(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const session = rt.session;
  if (session === null) return;
  const context = diagnosticState(session);
  if (context === null) return;
  const { parameters, diagnostic } = context;
  if (diagnostic.done !== true) {
    diagnostic.done = true;
    saveDiagnostic(rt, session, diagnostic);
  }
  const result = buildDiagnosticResult(rt, session, parameters, diagnostic);
  if (result !== null) rt.store.recordExamResult(result);
  ctx.ui.notify(result?.reportText ?? "Treino diagnóstico encerrado.", "info");
  rt.refreshUi(ctx);
}

function showDiagnosticReport(rt: LearningOsRuntime, ctx: ExtensionContext, examId: string): void {
  const stored = rt.store.getExamResult(examId);
  ctx.ui.notify(stored?.reportText ?? "Nenhum resultado de treino diagnóstico registrado.", "info");
}

function buildDiagnosticResult(
  rt: LearningOsRuntime,
  session: { harness: Harness; target: Target },
  parameters: ExamParameters,
  diagnostic: DiagnosticParameters,
): ExamResult | null {
  const bank = diagnosticBank(rt, parameters);
  const byId = new Map(bank.map((question) => [question.questionId, question]));
  const snapshot = session.harness.snapshot();
  const questions: ExamItemInput[] = [];

  diagnostic.asked.forEach((questionId, index) => {
    const question = byId.get(questionId);
    const attempt = snapshot.attempts[index];
    if (question === undefined || attempt === undefined) return;
    questions.push({
      questionId,
      kind: question.kind,
      skills: question.skills,
      answer: attempt.production,
      ok: diagnostic.answered[questionId] ?? null,
      answeredAt: attempt.createdAt,
    });
  });
  for (const questionId of diagnostic.drawn) {
    if (diagnostic.answered[questionId] !== undefined) continue;
    const question = byId.get(questionId);
    if (question === undefined) continue;
    questions.push({ questionId, kind: question.kind, skills: question.skills, answer: null });
  }

  const submittedAt = new Date().toISOString();
  const started = Date.parse(parameters.startedAt);
  const finished = Date.parse(submittedAt);
  const minutes =
    Number.isFinite(started) && Number.isFinite(finished) ? Math.max(0, Math.round((finished - started) / 60_000)) : 0;
  const score = scoreExam(questions.map((question) => ({ questionId: question.questionId, ok: question.ok ?? null })));
  const gapLines = diagnostic.gaps.map(
    (gap) =>
      `${gap.skill} · ${gap.diagnosis} · reteste: ${
        gap.retestQuestionId === null
          ? `sem outra questão de ${gap.skill}`
          : gap.retestOk === true
            ? "acertou"
            : gap.retestOk === false
              ? "errou"
              : "pendente"
      }`,
  );
  const rows = questions.map((question, index) => {
    const verdict = diagnostic.answered[question.questionId];
    const outcome = question.answer === null ? "não respondida" : verdict === true ? "acerto ✓" : "erro ✗";
    return `${index + 1}. ${question.questionId} · ${outcome}`;
  });
  const text = [
    "Treino diagnóstico — sem cronômetro",
    ...rows,
    ...(gapLines.length === 0 ? ["Lacunas: nenhuma"] : ["Lacunas:", ...gapLines]),
    `Acertos: ${score.correct}/${score.total} respondidas · não respondidas: ${questions.filter((q) => q.answer === null).length}`,
  ].join("\n");

  return buildExamResult({
    examId: snapshot.sessionId,
    bankId: parameters.bankId,
    profileId: parameters.profileId ?? null,
    startedAt: parameters.startedAt,
    submittedAt,
    minutes,
    skills: parameters.skills ?? null,
    questions,
    reportText: text,
    mode: "diagnostic",
    gaps: diagnostic.gaps,
  });
}

/**
 * The injected `learning-os-state` carries `last_attempt_verification`; during
 * the simulation that would be a correctness signal. Removing it leaves the
 * tutor with only `[resposta registrada]` until the report opens review.
 */ async function handleContext(
  rt: LearningOsRuntime,
  messages: readonly unknown[],
): Promise<readonly unknown[] | undefined> {
  const session = rt.session;
  if (!session) return undefined;
  const snapshot = session.harness.snapshot();
  if (snapshot.mode !== "exam_simulation" || snapshot.submittedAt !== null) return undefined;
  const kept = messages.filter((message) => (message as { customType?: unknown }).customType !== "learning-os-state");
  return kept.length === messages.length ? undefined : kept;
}

function armDeadline(rt: LearningOsRuntime, ctx: ExtensionContext, deadlineAt: string): void {
  clearDeadline(rt);
  const remaining = Date.parse(deadlineAt) - Date.now();
  if (!Number.isFinite(remaining)) return;
  const delay = Math.max(0, remaining);
  // setTimeout overflows above this and would fire at once instead of at the deadline.
  if (delay > 2_147_483_647) return;
  const timer = setTimeout(() => {
    deadlineTimers.delete(rt);
    const session = rt.session;
    if (!session) return;
    const snapshot = session.harness.snapshot();
    if (snapshot.mode !== "exam_simulation" || snapshot.submittedAt !== null) return;
    finishExam(rt);
    ctx.ui.notify("Simulado entregue: tempo esgotado.", "info");
    void showReport(rt, ctx);
  }, delay);
  timer.unref();
  deadlineTimers.set(rt, timer);
}

function clearDeadline(rt: LearningOsRuntime): void {
  const timer = deadlineTimers.get(rt);
  if (timer === undefined) return;
  clearTimeout(timer);
  deadlineTimers.delete(rt);
}

function deadlinePassed(snapshot: ExerciseState): boolean {
  if (snapshot.deadlineAt === null || snapshot.deadlineAt === undefined) return false;
  const deadline = Date.parse(snapshot.deadlineAt);
  return Number.isFinite(deadline) && Date.now() > deadline;
}

function examTitle(bank: QuestionBankSummary | null, profile?: ExamProfile | null): string {
  if (profile !== null && profile !== undefined) {
    return `${profile.title} · ${profile.board} ${profile.year}`;
  }
  if (bank === null) return "simulado";
  const origin = bank.origin === "official" ? "simulado oficial" : "simulado gerado por IA";
  const board = bank.board === undefined ? "banca não informada" : bank.board;
  const year = bank.year === undefined ? "" : ` ${bank.year}`;
  const notice = bank.notice === undefined ? "" : ` · ${bank.notice.title}`;
  return `${origin} · ${board}${year}${notice}`;
}

function recordedAnswerEcho(question: ExamQuestionMeta | undefined, answer: string): string {
  if (question?.kind === "multiple_choice") {
    const letter = normalizeChoice(answer, (question.options ?? []).length);
    if (letter !== null) return `[resposta registrada: ${letter}]`;
  }
  return ANSWER_RECORDED;
}

/**
 * S-186 — the learner-facing notice: `resposta registrada: A`, without the
 * bracket-and-`registrada` doubling the diagnostic training used to show.
 */
function recordedAnswerNotice(question: ExamQuestionMeta | undefined, answer: string): string {
  if (question?.kind === "multiple_choice") {
    const letter = normalizeChoice(answer, (question.options ?? []).length);
    if (letter !== null) return `resposta registrada: ${letter}`;
  }
  return "resposta registrada";
}

function promptWithFigures(rt: LearningOsRuntime, question: ExamQuestionMeta, index: number, total: number): string {
  return questionPrompt(question, index, total, rt.evidence.questionFigures(question.questionId));
}

function questionPrompt(
  question: ExamQuestionMeta,
  index: number,
  total: number,
  figures: readonly QuestionFigure[] = [],
): string {
  const kind =
    question.kind === "multiple_choice"
      ? "múltipla escolha"
      : question.kind === "short_answer"
        ? "resposta curta"
        : "discursiva";
  const options = (question.options ?? []).map((option, position) => `${optionLetter(position)}) ${option}`).join("\n");
  // S-124: a stimulus figure is part of the item (ADR-014); the prompt names it
  // and `/figure` opens only the current question's figures during the exam.
  const figureLines = figures.map((figure) => action("Figura", `/figure ${figure.assetId}`));
  return [
    `Questão ${index + 1}/${total} (${kind}) — ${question.statement}${options === "" ? "" : `\n${options}`}`,
    ...figureLines,
  ].join("\n");
}

function optionLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
