/**
 * S-104 — `/exam`: a timed simulation drawn from an imported bank.
 *
 * During the simulation every learner message is the answer to the current
 * question. It is recorded through the harness, the learner sees only
 * `[resposta registrada]`, and the tutor receives exactly that text: no hint, no
 * diagnosis and no key until `/exam submit` or the deadline. The report scores
 * each answer with `verifyAnswer` (S-103); discursive answers stay pending for
 * S-105. The exam target carries the bank, the seed and the start time, so the
 * same questions come back after `Harness.resume` (invariant 6).
 */
import type { ExtensionContext } from "@earendil-works/pi-coding-agent";

import { Harness, HarnessError } from "../../../../src/core/controller.ts";
import {
  drawQuestions,
  type ExamAnswer,
  type ExamParameters,
  type QuestionMeta as ExamQuestionMeta,
  examProgressText,
  formatExamClock,
  readExamParameters,
  scoreExam,
} from "../../../../src/core/exam.ts";
import type { DomainPack } from "../../../../src/core/pack.ts";
import type { ExerciseState, Target } from "../../../../src/core/types.ts";
import type { QuestionBankSummary, QuestionMeta } from "../../../../src/state/evidence-store.ts";
import type { LearningOsRuntime } from "../../runtime.ts";

export const EXAM_COMMAND = "exam";

const DEFAULT_N = 10;
const DEFAULT_MINUTES = 30;
const ANSWER_RECORDED = "[resposta registrada]";
const USAGE =
  "Uso: /exam <banco> [--n 10] [--min 30] [--skills a,b] — /exam durante o simulado mostra o progresso; /exam submit entrega.";

/**
 * The exam is not a domain exercise: this pack only lets the harness record the
 * raw answer as an attempt. Correctness is decided later, with the bank key.
 */
const examPack: DomainPack = {
  id: "exam.simulation",
  version: "1.0.0",
  label: "Simulado cronometrado",
  parseSubmission(raw: string) {
    return { production: raw, values: { answer: raw }, formatError: null };
  },
  verify() {
    return { ok: false, fields: [], failedFields: [] };
  },
  defaultSlots() {
    return [];
  },
  canonicalInstruction() {
    return "Registre a resposta da questão atual.";
  },
  varyItem(base) {
    return { publicParameters: { ...base }, summary: "" };
  },
};

interface ParsedExam {
  bankId: string | null;
  n: number;
  minutes: number;
  skills: string[] | null;
}

interface ExamView {
  parameters: ExamParameters;
  bank: QuestionBankSummary;
  questions: QuestionMeta[];
}

type InputResult = { action: "handled" } | { action: "transform"; text: string };

const registeredHooks = new WeakSet<LearningOsRuntime>();
const deadlineTimers = new WeakMap<LearningOsRuntime, ReturnType<typeof setTimeout>>();

export function register(rt: LearningOsRuntime): void {
  rt.pi.registerCommand("exam", {
    description:
      "Inicia um simulado cronometrado a partir de um banco de questões (sem dica nem diagnóstico até a entrega) " +
      "e mostra o relatório depois de /exam submit.",
    handler: async (args, ctx) => {
      const raw = (args ?? "").trim();
      try {
        if (raw === "submit") {
          submitAndReport(rt, ctx);
          return;
        }
        if (raw === "") {
          showProgressOrReport(rt, ctx);
          return;
        }
        const parsed = parseExamArgs(raw);
        if (parsed.bankId === null) {
          ctx.ui.notify(USAGE, "error");
          return;
        }
        startExam(rt, ctx, parsed);
      } catch (error) {
        const message = error instanceof Error ? error.message : String(error);
        ctx.ui.notify(`Learning_OS: ${message}`, "error");
      }
    },
  });
}

function parseExamArgs(args: string): ParsedExam {
  const tokens = args.split(/\s+/).filter((token) => token !== "");
  const words: string[] = [];
  let bankId: string | null = null;
  let n = DEFAULT_N;
  let minutes = DEFAULT_MINUTES;
  let skills: string[] | null = null;

  for (let index = 0; index < tokens.length; index++) {
    const token = tokens[index] ?? "";
    if (token === "--n") {
      n = positiveInteger(tokens[++index], "--n");
      continue;
    }
    if (token === "--min") {
      minutes = positiveNumber(tokens[++index], "--min");
      continue;
    }
    if (token === "--skills") {
      skills = (tokens[++index] ?? "")
        .split(",")
        .map((skill) => skill.trim())
        .filter((skill) => skill !== "");
      continue;
    }
    if (token === "--bank") {
      bankId = (tokens[++index] ?? "").trim();
      continue;
    }
    words.push(token);
  }

  if (bankId === null && words.length > 0) bankId = words.join(" ");
  if (bankId === "") bankId = null;
  return { bankId, n, minutes, skills };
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

function startExam(rt: LearningOsRuntime, ctx: ExtensionContext, parsed: ParsedExam): void {
  const bankId = parsed.bankId;
  if (bankId === null) {
    ctx.ui.notify(USAGE, "error");
    return;
  }

  const bank = rt.evidence.getBank(bankId);
  if (bank === null) {
    ctx.ui.notify(`Learning_OS: banco '${bankId}' não existe. Importe com /bank import.`, "error");
    return;
  }

  const active = rt.session;
  if (active && active.harness.snapshot().mode === "exam_simulation") {
    const snapshot = active.harness.snapshot();
    if (snapshot.submittedAt === null) {
      ctx.ui.notify("Learning_OS: simulado em andamento — /exam submit para entregar.", "error");
      return;
    }
  }

  const allowGenerated = bank.origin === "ai_generated";
  const seed = Date.now();
  const all = rt.evidence.listQuestions(bankId);
  const drawnIds = drawQuestions(all, parsed.n, seed, drawOptions(parsed.skills, allowGenerated));
  const byId = new Map(all.map((question) => [question.questionId, question]));
  const drawn = drawnIds.flatMap((questionId) => {
    const question = byId.get(questionId);
    return question === undefined ? [] : [question];
  });
  if (drawn.length === 0) {
    ctx.ui.notify(`Learning_OS: o banco '${bankId}' não tem questões compatíveis com os filtros pedidos.`, "error");
    return;
  }

  const startedAt = new Date().toISOString();
  const deadlineAt = new Date(startedAt).getTime() + parsed.minutes * 60_000;
  const target: Target = {
    targetId: `exam:${bankId}:${seed}`,
    statement: `${examTitle(bank)} — ${drawn.length} questão(ões) · ${parsed.minutes} min`,
    domainId: examPack.id,
    domainVersion: examPack.version,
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
    },
  };

  const sessionId = `exam-${seed.toString(36)}`;
  const harness = Harness.begin(examPack, rt.store, sessionId, target, undefined, {
    mode: "exam_simulation",
    deadlineAt: new Date(deadlineAt).toISOString(),
  });
  rt.session = { harness, target };

  ensureHooks(rt);
  armDeadline(rt, ctx, new Date(deadlineAt).toISOString());
  rt.refreshUi(ctx);
  const first = drawn[0];
  ctx.ui.notify(
    `Learning_OS: ${examTitle(bank)} · ${drawn.length} questão(ões) · ${parsed.minutes} min.` +
      (first === undefined ? "" : `\n${questionPrompt(first, 0, drawn.length)}`),
    "info",
  );
}

function showProgressOrReport(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const session = rt.session;
  if (!session || session.harness.snapshot().mode !== "exam_simulation") {
    ctx.ui.notify(USAGE, "info");
    return;
  }
  const snapshot = session.harness.snapshot();
  if (snapshot.submittedAt !== null) {
    showReport(rt, ctx);
    return;
  }
  if (deadlinePassed(snapshot)) {
    finishExam(rt);
    ctx.ui.notify("Learning_OS: tempo esgotado — simulado entregue.", "info");
    showReport(rt, ctx);
    return;
  }

  const view = examView(rt);
  if (view === null) {
    ctx.ui.notify("Learning_OS: o banco deste simulado não está mais disponível.", "error");
    return;
  }
  const line = examProgressText(snapshot) ?? `simulado: ${view.questions.length} questões`;
  const current = view.questions[snapshot.attempts.length];
  if (current === undefined) {
    ctx.ui.notify(`Learning_OS: ${line}\nTodas as questões respondidas — /exam submit para ver o resultado.`, "info");
    return;
  }
  ctx.ui.notify(
    `Learning_OS: ${line}\n${questionPrompt(current, snapshot.attempts.length, view.questions.length)}`,
    "info",
  );
}

function submitAndReport(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const session = rt.session;
  if (!session || session.harness.snapshot().mode !== "exam_simulation") {
    ctx.ui.notify("Learning_OS: não há simulado em andamento para entregar.", "info");
    return;
  }
  finishExam(rt);
  showReport(rt, ctx);
}

function finishExam(rt: LearningOsRuntime): void {
  const session = rt.session;
  if (!session) return;
  const snapshot = session.harness.snapshot();
  if (snapshot.mode !== "exam_simulation") return;
  if (snapshot.submittedAt === null) session.harness.submitExam();
  clearDeadline(rt);
}

function showReport(rt: LearningOsRuntime, ctx: ExtensionContext): void {
  const session = rt.session;
  if (!session || session.harness.snapshot().mode !== "exam_simulation") return;
  ctx.ui.notify(buildReport(rt, session.harness.snapshot()), "info");
  rt.refreshUi(ctx);
}

function buildReport(rt: LearningOsRuntime, snapshot: ExerciseState): string {
  const view = examView(rt);
  if (view === null) return "Learning_OS: resultado indisponível — o banco deste simulado não está mais disponível.";
  const { bank, parameters, questions } = view;
  const answers: ExamAnswer[] = [];
  let unanswered = 0;

  const rows = questions.map((question, index) => {
    const attempt = snapshot.attempts[index];
    if (attempt === undefined) {
      unanswered += 1;
      return `${index + 1}. ${question.questionId} · não respondida`;
    }
    const ok =
      question.kind === "discursive" ? null : rt.evidence.verifyAnswer(question.questionId, attempt.production).ok;
    answers.push({ questionId: question.questionId, ok });
    const status = ok === null ? "pendente" : ok ? "acerto ✓" : "erro ✗";
    const previous =
      index === 0 ? parameters.startedAt : (snapshot.attempts[index - 1]?.createdAt ?? parameters.startedAt);
    const elapsed = Date.parse(attempt.createdAt) - Date.parse(previous);
    return `${index + 1}. ${question.questionId} · ${status} · ${formatExamClock(elapsed)} · ${oneLine(attempt.production)}`;
  });

  const score = scoreExam(answers);
  const submittedAt = typeof snapshot.submittedAt === "string" ? Date.parse(snapshot.submittedAt) : Date.now();
  const totalElapsed = submittedAt - Date.parse(parameters.startedAt);
  return [
    `Learning_OS: resultado do simulado — ${examTitle(bank)}`,
    ...rows,
    `Acertos: ${score.correct}/${score.total} respondidas · pendentes: ${score.pending} · ` +
      `não respondidas: ${unanswered} · tempo total: ${formatExamClock(totalElapsed)}`,
  ].join("\n");
}

function examView(rt: LearningOsRuntime): ExamView | null {
  const session = rt.session;
  if (!session) return null;
  const parameters = readExamParameters(session.target.publicParameters);
  if (parameters === null) return null;
  const bank = rt.evidence.getBank(parameters.bankId);
  if (bank === null) return null;
  const all = rt.evidence.listQuestions(parameters.bankId);
  const ids = drawQuestions(
    all,
    parameters.n,
    parameters.seed,
    drawOptions(parameters.skills ?? null, parameters.allowGenerated),
  );
  const byId = new Map(all.map((question) => [question.questionId, question]));
  const questions = ids.flatMap((questionId) => {
    const question = byId.get(questionId);
    return question === undefined ? [] : [question];
  });
  return { parameters, bank, questions };
}

function drawOptions(skills: string[] | null, allowGenerated: boolean): { skills?: string[]; allowGenerated: boolean } {
  return skills === null ? { allowGenerated } : { skills, allowGenerated };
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
      reason: "Learning_OS: simulado em andamento — o estado estruturado abre depois da entrega.",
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
  if (snapshot.mode !== "exam_simulation" || snapshot.submittedAt !== null) return undefined;
  if (text === "" || text.startsWith("/")) return undefined;

  if (deadlinePassed(snapshot)) {
    finishExam(rt);
    ctx.ui.notify("Learning_OS: tempo esgotado — a resposta não foi registrada e o simulado foi entregue.", "error");
    showReport(rt, ctx);
    return { action: "handled" };
  }

  const view = examView(rt);
  if (view === null) {
    ctx.ui.notify("Learning_OS: o banco deste simulado não está mais disponível.", "error");
    return { action: "handled" };
  }
  const answered = snapshot.attempts.length;
  if (answered >= view.questions.length) {
    ctx.ui.notify("Learning_OS: todas as questões já foram respondidas — /exam submit para ver o resultado.", "info");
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
      ctx.ui.notify("Learning_OS: tempo esgotado — a resposta não foi registrada e o simulado foi entregue.", "error");
      showReport(rt, ctx);
      return { action: "handled" };
    }
    const message = error instanceof Error ? error.message : String(error);
    ctx.ui.notify(`Learning_OS: resposta não registrada (${message}).`, "error");
    return { action: "handled" };
  }

  const next = session.harness.snapshot();
  const nextQuestion = view.questions[next.attempts.length];
  const progress = `resposta ${next.attempts.length}/${view.questions.length} registrada`;
  if (nextQuestion === undefined) {
    ctx.ui.notify(`Learning_OS: ${progress}. /exam submit para ver o resultado.`, "info");
  } else {
    ctx.ui.notify(
      `Learning_OS: ${progress}.\n${questionPrompt(nextQuestion, next.attempts.length, view.questions.length)}`,
      "info",
    );
  }
  rt.refreshUi(ctx);
  // Exactly this reaches the tutor: never the answer, never a key.
  return { action: "transform", text: ANSWER_RECORDED };
}

/**
 * The injected `learning-os-state` carries `last_attempt_verification`; during
 * the simulation that would be a correctness signal. Removing it leaves the
 * tutor with only `[resposta registrada]` until the report opens review.
 */
async function handleContext(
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
    ctx.ui.notify("Learning_OS: tempo esgotado — simulado entregue.", "info");
    showReport(rt, ctx);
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

function examTitle(bank: QuestionBankSummary): string {
  const origin = bank.origin === "official" ? "simulado oficial" : "simulado gerado por IA";
  const board = bank.board === undefined ? "banca não informada" : bank.board;
  const year = bank.year === undefined ? "" : ` ${bank.year}`;
  const notice = bank.notice === undefined ? "" : ` · ${bank.notice.title}`;
  return `${origin} · ${bank.bankId} · ${board}${year}${notice}`;
}

function questionPrompt(question: ExamQuestionMeta, index: number, total: number): string {
  const kind =
    question.kind === "multiple_choice"
      ? "múltipla escolha"
      : question.kind === "short_answer"
        ? "resposta curta"
        : "discursiva";
  const options = (question.options ?? []).map((option, position) => `${optionLetter(position)}) ${option}`).join("\n");
  return `Questão ${index + 1}/${total} (${kind}) — ${question.statement}${options === "" ? "" : `\n${options}`}`;
}

function optionLetter(index: number): string {
  return String.fromCharCode(65 + index);
}

function oneLine(text: string): string {
  return text.replace(/\s+/g, " ").trim();
}
