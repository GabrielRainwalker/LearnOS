/**
 * S-153 — the Concursos area behind `GET /api/view/concursos.<tab>`.
 *
 * The area owns the exam material: the edital profile and its rules (S-152),
 * the S-133 Provas tabs (Perfis, Bancos, Simulados, Desempenho) and the
 * concurso's own progresso. The `provas.*` builders live here now; their ids
 * stay as aliases so an old link keeps answering. Every function is read-only:
 * the caller owns the database handles and this module opens none.
 */
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";

import type { ExamProfile, ExamResult, ExamResultSummary, ExamRuleKey, RuleOrigin } from "../../src/core/exam.ts";
import { formatProgress, type ProgressSummary } from "../../src/core/progress.ts";
import type { Target } from "../../src/core/types.ts";
import type { BankStats, QuestionBankOrigin, QuestionKind, QuestionMeta } from "../../src/state/evidence-store.ts";
import type { ViewAction } from "./index.ts";
import { progressoConcursos } from "./progresso.ts";

type Row = Record<string, SQLOutputValue>;

/** The two views this area adds; the `provas.*` ids below are its aliases. */
export const CONCURSOS_VIEWS = ["concursos.visao", "concursos.progresso"] as const;

export type ConcursosViewArea = (typeof CONCURSOS_VIEWS)[number];

export function isConcursosView(value: string): value is ConcursosViewArea {
  return (CONCURSOS_VIEWS as readonly string[]).includes(value);
}

/** S-133 — the Provas sub-views; every id is also an `/api/view/provas.<id>` suffix. */
export const PROVAS_VIEWS = [
  "provas.perfis",
  "provas.bancos",
  "provas.banco",
  "provas.simulados",
  "provas.simulado",
  "provas.desempenho",
] as const;

export type ProvasView = (typeof PROVAS_VIEWS)[number];

export function isProvasView(value: string): value is ProvasView {
  return (PROVAS_VIEWS as readonly string[]).includes(value);
}

/** One concurso in the selector at the top of the area. */
export interface ConcursoSelectorLine {
  profileId: string;
  title: string;
}

/** One rule as the Visão geral shows it: key, value, origin and status. */
export interface ConcursoRuleLine {
  key: ExamRuleKey;
  value: unknown;
  origin: RuleOrigin;
  status: "draft" | "confirmed";
}

/** S-153 — board, date, time, sections, knowledge objects and the rules. */
export interface ConcursosVisaoView {
  area: "concursos.visao";
  profile: ExamProfile | null;
  profiles: ConcursoSelectorLine[];
  rules: ConcursoRuleLine[];
  actions: ViewAction[];
}

/** One knowledge object with its study progress and its accuracy in this concurso. */
export interface ConcursoObjectProgress {
  skill: string;
  label: string;
  /** Objectives met / objectives bound for this object (S-151). */
  studied: { met: number; total: number };
  answered: number;
  correct: number;
  accuracy: number | null;
}

/** S-153 — the concurso's simulations, per-object progress and weakest objects. */
export interface ConcursosProgressoView {
  area: "concursos.progresso";
  profile: ExamProfile | null;
  profiles: ConcursoSelectorLine[];
  simulations: ExamResultSummary[];
  objects: ConcursoObjectProgress[];
  weakest: ConcursoObjectProgress[];
  actions: ViewAction[];
}

/** A bank as the perfil card shows it: metadata and the shared count. */
export interface ProfileBankLine {
  bankId: string;
  origin: QuestionBankOrigin;
  board?: string;
  year?: number;
  questionCount: number;
}

/** One edital with its sections, knowledge objects and linked banks (S-125). */
export interface ExamProfileLine {
  profileId: string;
  title: string;
  board: string;
  year: number;
  examDate?: string;
  durationMinutes: number;
  optionsPerQuestion: 4 | 5;
  sections: ExamProfile["sections"];
  knowledge: ExamProfile["knowledge"];
  scoringNotes?: string;
  banks: ProfileBankLine[];
  actions: ViewAction[];
}

export interface ProvasPerfisView {
  area: "provas.perfis";
  profiles: ExamProfileLine[];
  concursoProfiles: ConcursoSelectorLine[];
  selectedProfileId: string | null;
  actions: ViewAction[];
}

/** One bank with its S-103 counts; never a key. */
export interface BankLine {
  bankId: string;
  origin: QuestionBankOrigin;
  board?: string;
  year?: number;
  profileId?: string;
  questionCount: number;
  stats: BankStats;
}

export interface ProvasBancosView {
  area: "provas.bancos";
  banks: BankLine[];
  concursoProfiles: ConcursoSelectorLine[];
  selectedProfileId: string | null;
  actions: ViewAction[];
}

/** A figure as the browser inlines it; the bytes come from `/api/figure/<id>`. */
export interface QuestionFigureLine {
  assetId: string;
  caption: string | null;
  ord: number;
}

/** One question as the browser shows it: statement, options, figure ids. No key. */
export interface BrowserQuestion {
  questionId: string;
  kind: QuestionKind;
  statement: string;
  options?: string[];
  skills?: string[];
  figures: QuestionFigureLine[];
}

export interface ProvasBancoView {
  area: "provas.banco";
  bank: BankLine | null;
  /** True while a simulation runs: no statement may be read ahead. */
  blocked: boolean;
  message: string | null;
  questions: BrowserQuestion[];
  concursoProfiles: ConcursoSelectorLine[];
  selectedProfileId: string | null;
  actions: ViewAction[];
}

/** One stored simulation (S-119); the report opens through `provas.simulado`. */
export interface ExamResultLine extends ExamResultSummary {
  actions: ViewAction[];
}

export interface ProvasSimuladosView {
  area: "provas.simulados";
  results: ExamResultLine[];
  concursoProfiles: ConcursoSelectorLine[];
  selectedProfileId: string | null;
  actions: ViewAction[];
}

export interface ProvasSimuladoView {
  area: "provas.simulado";
  examId: string | null;
  result: ExamResult | null;
  concursoProfiles: ConcursoSelectorLine[];
  selectedProfileId: string | null;
  actions: ViewAction[];
}

/** The S-120 summary, unchanged; the page draws bars from these numbers. */
export interface ProvasDesempenhoView {
  area: "provas.desempenho";
  skills: ProgressSummary["skills"];
  banks: ProgressSummary["banks"];
  examCount: number;
  /** The exact `/progress` text, so the tab cannot disagree with the TUI. */
  text: string;
  concursoProfiles: ConcursoSelectorLine[];
  selectedProfileId: string | null;
  actions: ViewAction[];
}

/** The actions the whole Provas tab offers; each one is an existing command. */
export function provasActions(): ViewAction[] {
  return [
    { label: "criar banco", command: "/bank build" },
    { label: "gerar questões", command: "/bank generate" },
    { label: "adicionar concurso", command: "/concurso add" },
    { label: "corrigir simulado", command: "/exam regrade" },
    { label: "histórico", command: "/exam history" },
  ];
}

function examActions(profileId?: string, bankId?: string): ViewAction[] {
  if (profileId !== undefined) {
    return [{ label: "simulado do perfil", command: `/exam --profile ${profileId}` }];
  }
  if (bankId !== undefined) {
    return [{ label: "simulado do banco", command: `/exam ${bankId}` }];
  }
  return [];
}

/** The selector lines; the first profile is the default concurso. */
function selectorOf(profiles: readonly ExamProfile[]): ConcursoSelectorLine[] {
  return profiles.map((profile) => ({ profileId: profile.profileId, title: profile.title }));
}

function selectedId(profiles: readonly ExamProfile[], chosen: string | undefined): string | null {
  if (chosen !== undefined && profiles.some((profile) => profile.profileId === chosen)) return chosen;
  return profiles[0]?.profileId ?? null;
}

/**
 * S-153 — the Visão geral: the selected edital, its sections and knowledge
 * objects, and every rule with its origin and status. Drafts and confirmed
 * rules are both listed; only the confirmed ones reach scoring (S-152).
 */
export function concursosVisao(evidence: DatabaseSync | null, profileId?: string): ConcursosVisaoView {
  const profiles = readProfiles(evidence);
  const id = selectedId(profiles, profileId);
  const profile = profiles.find((entry) => entry.profileId === id) ?? null;
  return {
    area: "concursos.visao",
    profile,
    profiles: selectorOf(profiles),
    rules: profile === null ? [] : readExamRules(evidence, profile.profileId),
    actions:
      profile === null
        ? [{ label: "adicionar concurso", command: "/concurso add" }]
        : [
            { label: "propor regras", command: `/concurso rules propose ${profile.profileId}` },
            { label: "confirmar", command: `/concurso rules confirm ${profile.profileId}` },
            { label: "provas", command: "/exam history" },
          ],
  };
}

/**
 * S-153 — the concurso's own progress: its stored simulations, the study
 * progress per knowledge object and the weakest objects. Diagnostic trainings
 * stay out, exactly as in the Progresso tab (S-154).
 */
export function concursosProgresso(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  targets: readonly Target[],
  profileId?: string,
): ConcursosProgressoView {
  const profiles = readProfiles(evidence);
  const id = selectedId(profiles, profileId);
  const profile = profiles.find((entry) => entry.profileId === id) ?? null;
  const perfil = progressoConcursos(evidence, learner, targets).find((entry) => entry.profileId === id) ?? null;
  const results = readExamResults(learner).filter(
    (result) => result.profileId === id && (result.mode ?? "simulation") !== "diagnostic",
  );

  const objects = (profile?.knowledge ?? []).map((knowledge): ConcursoObjectProgress => {
    const studied = perfil?.objects.find((object) => object.label === knowledge.label) ?? { met: 0, total: 0 };
    let answered = 0;
    let correct = 0;
    for (const result of results) {
      for (const item of result.items) {
        if (!item.skills.includes(knowledge.skill)) continue;
        if (item.outcome === "correct") {
          answered += 1;
          correct += 1;
        } else if (item.outcome === "wrong") {
          answered += 1;
        }
      }
    }
    return {
      skill: knowledge.skill,
      label: knowledge.label,
      studied: { met: studied.met, total: studied.total },
      answered,
      correct,
      accuracy: answered === 0 ? null : correct / answered,
    };
  });

  const weakest = objects
    .filter((object) => object.accuracy !== null)
    .sort((left, right) => (left.accuracy ?? 0) - (right.accuracy ?? 0) || left.label.localeCompare(right.label))
    .slice(0, 3);

  return {
    area: "concursos.progresso",
    profile,
    profiles: selectorOf(profiles),
    simulations: perfil?.simulations ?? [],
    objects,
    weakest,
    actions:
      profile === null
        ? [{ label: "adicionar concurso", command: "/concurso add" }]
        : [
            { label: "novo simulado", command: `/exam --profile ${profile.profileId}` },
            { label: "treino diagnóstico", command: `/exam --profile ${profile.profileId} --diagnostic` },
          ],
  };
}

export function provasPerfisView(evidence: DatabaseSync | null): ProvasPerfisView {
  const banks = readBanks(evidence);
  const profiles = readProfiles(evidence);
  const lines = profiles.map((profile): ExamProfileLine => {
    const linked = banks.filter((bank) => bank.profileId === profile.profileId);
    return {
      profileId: profile.profileId,
      title: profile.title,
      board: profile.board,
      year: profile.year,
      ...(profile.examDate === undefined ? {} : { examDate: profile.examDate }),
      durationMinutes: profile.durationMinutes,
      optionsPerQuestion: profile.optionsPerQuestion,
      sections: profile.sections,
      knowledge: profile.knowledge,
      ...(profile.scoringNotes === undefined ? {} : { scoringNotes: profile.scoringNotes }),
      banks: linked.map((bank) => ({
        bankId: bank.bankId,
        origin: bank.origin,
        ...(bank.board === undefined ? {} : { board: bank.board }),
        ...(bank.year === undefined ? {} : { year: bank.year }),
        questionCount: bank.questionCount,
      })),
      actions: [...examActions(profile.profileId), { label: "edital", command: `/concurso show ${profile.profileId}` }],
    };
  });

  return {
    area: "provas.perfis",
    profiles: lines,
    concursoProfiles: selectorOf(profiles),
    selectedProfileId: profiles[0]?.profileId ?? null,
    actions: provasActions(),
  };
}

export function provasBancosView(evidence: DatabaseSync | null): ProvasBancosView {
  const profiles = readProfiles(evidence);
  return {
    area: "provas.bancos",
    banks: readBanks(evidence),
    concursoProfiles: selectorOf(profiles),
    selectedProfileId: profiles[0]?.profileId ?? null,
    actions: provasActions(),
  };
}

/** `blocked` comes from the caller: the simulation state is S-134's business. */
export function provasBancoView(
  evidence: DatabaseSync | null,
  bankId: string | undefined,
  blocked: boolean,
): ProvasBancoView {
  const banks = readBanks(evidence);
  const profiles = readProfiles(evidence);
  const bank = bankId === undefined ? null : (banks.find((entry) => entry.bankId === bankId) ?? null);

  if (blocked) {
    // The browser must not become a way to read the next question ahead.
    return {
      area: "provas.banco",
      bank,
      blocked: true,
      message: "simulado em andamento",
      questions: [],
      concursoProfiles: selectorOf(profiles),
      selectedProfileId: profiles[0]?.profileId ?? null,
      actions: provasActions(),
    };
  }

  const questions =
    bank === null || evidence === null
      ? []
      : readQuestions(evidence, bank.bankId).map(
          (question): BrowserQuestion => ({
            questionId: question.questionId,
            kind: question.kind,
            statement: question.statement,
            ...(question.options === undefined ? {} : { options: question.options }),
            ...(question.skills === undefined ? {} : { skills: question.skills }),
            figures: readQuestionFigures(evidence, question.questionId),
          }),
        );

  return {
    area: "provas.banco",
    bank,
    blocked: false,
    message: null,
    questions,
    concursoProfiles: selectorOf(profiles),
    selectedProfileId: profiles[0]?.profileId ?? null,
    actions: bank === null ? provasActions() : [...examActions(undefined, bank.bankId), ...provasActions()],
  };
}

export function provasSimuladosView(learner: DatabaseSync | null, evidence: DatabaseSync | null): ProvasSimuladosView {
  const profiles = readProfiles(evidence);
  const results = readExamSummaries(learner).map(
    (summary): ExamResultLine => ({
      ...summary,
      actions: [
        { label: "relatório", command: `/exam report ${summary.examId}` },
        ...(summary.pending > 0 ? [{ label: "corrigir pendentes", command: `/exam regrade ${summary.examId}` }] : []),
      ],
    }),
  );
  return {
    area: "provas.simulados",
    results,
    concursoProfiles: selectorOf(profiles),
    selectedProfileId: profiles[0]?.profileId ?? null,
    actions: provasActions(),
  };
}

export function provasSimuladoView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  examId: string | undefined,
): ProvasSimuladoView {
  const profiles = readProfiles(evidence);
  const result = examId === undefined ? null : readExamResult(learner, examId);
  return {
    area: "provas.simulado",
    examId: examId ?? null,
    result,
    concursoProfiles: selectorOf(profiles),
    selectedProfileId: profiles[0]?.profileId ?? null,
    actions:
      result === null
        ? provasActions()
        : [
            { label: "repetir relatório", command: `/exam report ${result.examId}` },
            ...(result.pending > 0 ? [{ label: "corrigir pendentes", command: `/exam regrade ${result.examId}` }] : []),
            { label: "voltar", command: "/exam history" },
          ],
  };
}

/** The summary is computed by the caller; this builder only shapes the payload. */
export function provasDesempenhoView(summary: ProgressSummary, evidence: DatabaseSync | null): ProvasDesempenhoView {
  const profiles = readProfiles(evidence);
  return {
    area: "provas.desempenho",
    skills: summary.skills,
    banks: summary.banks,
    examCount: summary.examCount,
    text: formatProgress(summary),
    concursoProfiles: selectorOf(profiles),
    selectedProfileId: profiles[0]?.profileId ?? null,
    actions: [...examActions(), { label: "progresso", command: "/progress" }],
  };
}

export function readProfiles(evidence: DatabaseSync | null): ExamProfile[] {
  if (evidence === null) return [];
  const rows = evidence.prepare("SELECT payload_json FROM exam_profiles ORDER BY profile_id").all() as Row[];
  return rows.map((row) => JSON.parse(String(row["payload_json"])) as ExamProfile);
}

/** The rules of one profile, drafts and confirmed alike (S-152). */
function readExamRules(evidence: DatabaseSync | null, profileId: string): ConcursoRuleLine[] {
  if (evidence === null || !hasTable(evidence, "exam_rules")) return [];
  const rows = evidence
    .prepare(
      `SELECT rule_key, value_json, origin_kind, origin_ref, status
         FROM exam_rules WHERE profile_id = ? ORDER BY rule_key`,
    )
    .all(profileId) as Row[];

  return rows.flatMap((row): ConcursoRuleLine[] => {
    const key = String(row["rule_key"]) as ExamRuleKey;
    const origin = ruleOrigin(String(row["origin_kind"]), String(row["origin_ref"]));
    const status = row["status"] === "confirmed" ? "confirmed" : "draft";
    return [{ key, value: JSON.parse(String(row["value_json"])) as unknown, origin, status }];
  });
}

function ruleOrigin(kind: string, ref: string): RuleOrigin {
  if (kind === "edital") return { kind: "edital", ref };
  if (kind === "past_exam") return { kind: "past_exam", ref };
  return { kind: "learner", ref };
}

/** Mirrors `listBanks` plus `bankStats`; never a key value. */
function readBanks(evidence: DatabaseSync | null): BankLine[] {
  if (evidence === null) return [];
  const rows = evidence
    .prepare(
      `SELECT b.bank_id, b.origin, b.board, b.year, b.profile_id, COUNT(q.question_id) AS question_count
         FROM question_banks b LEFT JOIN questions q ON q.bank_id = b.bank_id
        GROUP BY b.bank_id ORDER BY b.bank_id`,
    )
    .all() as Row[];

  return rows.map((row): BankLine => {
    const bankId = String(row["bank_id"]);
    const board = row["board"];
    const year = row["year"];
    const profileId = row["profile_id"];
    return {
      bankId,
      origin: String(row["origin"]) as QuestionBankOrigin,
      ...(board === null || board === undefined ? {} : { board: String(board) }),
      ...(year === null || year === undefined ? {} : { year: Number(year) }),
      ...(profileId === null || profileId === undefined ? {} : { profileId: String(profileId) }),
      questionCount: Number(row["question_count"]),
      stats: readBankStats(evidence, bankId),
    };
  });
}

/** Mirrors `bankStats`: counts by kind and skill and the questions with figures. */
function readBankStats(evidence: DatabaseSync, bankId: string): BankStats {
  const questions = readQuestions(evidence, bankId);
  const byKind: Record<string, number> = {};
  const bySkill: Record<string, number> = {};
  for (const question of questions) {
    byKind[question.kind] = (byKind[question.kind] ?? 0) + 1;
    for (const skill of question.skills ?? []) bySkill[skill] = (bySkill[skill] ?? 0) + 1;
  }

  const missingKey = evidence
    .prepare(
      `SELECT COUNT(*) AS missing FROM questions q
        LEFT JOIN question_keys k ON k.question_id = q.question_id
        WHERE q.bank_id = ? AND q.kind IN ('multiple_choice', 'short_answer') AND k.question_id IS NULL`,
    )
    .get(bankId) as Row | undefined;
  const withFigures = hasTable(evidence, "question_figures")
    ? (evidence
        .prepare(
          `SELECT COUNT(DISTINCT q.question_id) AS n FROM questions q
            JOIN question_figures f ON f.question_id = q.question_id
            WHERE q.bank_id = ?`,
        )
        .get(bankId) as Row | undefined)
    : undefined;

  return {
    total: questions.length,
    byKind,
    bySkill,
    withoutKey: Number(missingKey?.["missing"] ?? 0),
    withFigures: Number(withFigures?.["n"] ?? 0),
  };
}

/**
 * The questions of one bank in import order. Deliberately does not select
 * `rubric_id`: the browser never reads a rubric descriptor.
 */
export function readQuestions(evidence: DatabaseSync, bankId: string): QuestionMeta[] {
  const rows = evidence
    .prepare(
      `SELECT q.question_id, q.bank_id, b.origin, q.kind, q.statement, q.options_json, q.skills_json
         FROM questions q JOIN question_banks b ON b.bank_id = q.bank_id
        WHERE q.bank_id = ? ORDER BY q.rowid`,
    )
    .all(bankId) as Row[];

  return rows.map((row): QuestionMeta => {
    const options = row["options_json"];
    const skills = row["skills_json"];
    return {
      questionId: String(row["question_id"]),
      bankId: String(row["bank_id"]),
      origin: String(row["origin"]) as QuestionBankOrigin,
      kind: String(row["kind"]) as QuestionKind,
      statement: String(row["statement"]),
      ...(options === null || options === undefined ? {} : { options: JSON.parse(String(options)) as string[] }),
      ...(skills === null || skills === undefined ? {} : { skills: JSON.parse(String(skills)) as string[] }),
    };
  });
}

/**
 * S-134 — one question by id, with the same safe columns as the bank browser:
 * never `question_keys` and never `rubric_id`.
 */
export function readQuestionById(evidence: DatabaseSync, questionId: string): QuestionMeta | null {
  const row = evidence
    .prepare(
      `SELECT q.question_id, q.bank_id, b.origin, q.kind, q.statement, q.options_json, q.skills_json
         FROM questions q JOIN question_banks b ON b.bank_id = q.bank_id
        WHERE q.question_id = ?`,
    )
    .get(questionId) as Row | undefined;
  if (row === undefined) return null;

  const options = row["options_json"];
  const skills = row["skills_json"];
  return {
    questionId: String(row["question_id"]),
    bankId: String(row["bank_id"]),
    origin: String(row["origin"]) as QuestionBankOrigin,
    kind: String(row["kind"]) as QuestionKind,
    statement: String(row["statement"]),
    ...(options === null || options === undefined ? {} : { options: JSON.parse(String(options)) as string[] }),
    ...(skills === null || skills === undefined ? {} : { skills: JSON.parse(String(skills)) as string[] }),
  };
}

export function readQuestionFigures(evidence: DatabaseSync, questionId: string): QuestionFigureLine[] {
  if (!hasTable(evidence, "question_figures")) return [];
  const rows = evidence
    .prepare("SELECT asset_id, caption, ord FROM question_figures WHERE question_id = ? ORDER BY ord, rowid")
    .all(questionId) as Row[];
  return rows.map((row) => {
    const caption = row["caption"];
    return {
      assetId: String(row["asset_id"]),
      caption: caption === null || caption === undefined ? null : String(caption),
      ord: Number(row["ord"]),
    };
  });
}

const EXAM_SUMMARY_COLUMNS =
  "exam_id, bank_id, profile_id, started_at, submitted_at, minutes, n, correct, total, pending";
const EXAM_RESULT_COLUMNS =
  "exam_id, bank_id, profile_id, started_at, submitted_at, minutes, n, skills_filter_json, correct, total, pending, items_json, report_text";

/** Mirrors `listExamResults`: newest first, summary columns only. */
function readExamSummaries(learner: DatabaseSync | null): ExamResultSummary[] {
  if (learner === null) return [];
  const rows = learner
    .prepare(`SELECT ${EXAM_SUMMARY_COLUMNS} FROM exam_results ORDER BY submitted_at DESC, rowid DESC`)
    .all() as Row[];
  return rows.map((row) => ({
    examId: String(row["exam_id"]),
    bankId: String(row["bank_id"]),
    profileId: row["profile_id"] === null ? null : String(row["profile_id"]),
    startedAt: String(row["started_at"]),
    submittedAt: String(row["submitted_at"]),
    minutes: Number(row["minutes"]),
    n: Number(row["n"]),
    correct: Number(row["correct"]),
    total: Number(row["total"]),
    pending: Number(row["pending"]),
  }));
}

/** Mirrors `getExamResult`: the stored row with its items and report. */
function readExamResult(learner: DatabaseSync | null, examId: string): ExamResult | null {
  if (learner === null) return null;
  const row = learner.prepare(`SELECT ${EXAM_RESULT_COLUMNS} FROM exam_results WHERE exam_id = ?`).get(examId) as
    | Row
    | undefined;
  return row === undefined ? null : hydrateExamResult(row);
}

/** Mirrors `listExamResults` without a limit, for `summarizeProgress`. */
export function readExamResults(learner: DatabaseSync | null): ExamResult[] {
  if (learner === null) return [];
  const rows = learner
    .prepare(`SELECT ${EXAM_RESULT_COLUMNS} FROM exam_results ORDER BY submitted_at DESC, rowid DESC`)
    .all() as Row[];
  return rows.map(hydrateExamResult);
}

function hydrateExamResult(row: Row): ExamResult {
  const skillsFilter = row["skills_filter_json"];
  return {
    examId: String(row["exam_id"]),
    bankId: String(row["bank_id"]),
    profileId: row["profile_id"] === null ? null : String(row["profile_id"]),
    startedAt: String(row["started_at"]),
    submittedAt: String(row["submitted_at"]),
    minutes: Number(row["minutes"]),
    n: Number(row["n"]),
    skillsFilter: skillsFilter === null ? null : (JSON.parse(String(skillsFilter)) as string[]),
    correct: Number(row["correct"]),
    total: Number(row["total"]),
    pending: Number(row["pending"]),
    items: JSON.parse(String(row["items_json"])) as ExamResult["items"],
    reportText: String(row["report_text"]),
  };
}

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}
