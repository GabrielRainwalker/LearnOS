/**
 * S-153 — the Concursos area behind `GET /api/view/concursos.<tab>`.
 *
 * The area owns the exam material: the edital profile and its rules (S-152),
 * the S-133 Provas tabs (Perfis, Bancos, Simulados, Desempenho) and the
 * concurso's own progresso. The `provas.*` builders live here now; their ids
 * stay as aliases so an old link keeps answering. Every function is read-only:
 * the caller owns the database handles and this module opens none.
 */
import { type Dirent, existsSync, readdirSync, readFileSync, statSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import type { DatabaseSync, SQLOutputValue } from "node:sqlite";
import { fileURLToPath } from "node:url";

import { concursoPlan, type ObjectStanding } from "../../src/core/concurso-plan.ts";
import {
  type DiagnosticFigureQuestion,
  type DiagnosticPhase,
  drawQuestions,
  type ExamParameters,
  type ExamProfile,
  type ExamResult,
  type ExamResultSummary,
  type ExamRuleKey,
  type RuleOrigin,
  readExamParameters,
  selectDiagnosticQuestions,
} from "../../src/core/exam.ts";
import { formatProgress, type ProgressSummary, summarizeProgress } from "../../src/core/progress.ts";
import { isVisualStatement } from "../../src/core/statement-readability.ts";
import type { Diagnosis, Phase, Target } from "../../src/core/types.ts";
import { regionCropAssetId } from "../../src/ingestion/question-regions.ts";
import { loadCatalogSet } from "../../src/packs/catalog.ts";
import type { BankStats, QuestionBankOrigin, QuestionKind, QuestionMeta } from "../../src/state/evidence-store.ts";
import { listProfiles, type ProfilePaths } from "../../src/state/profiles.ts";
import type { ExamCurrentView, SimulationViewState, View, ViewAction } from "./index.ts";
import { progressoConcursos, readExamResult, readExamResults, recurrences } from "./progresso.ts";
import type { ViewBuilder } from "./registry.ts";

export { readExamResults };

type Row = Record<string, SQLOutputValue>;

/** The views this area adds; the `provas.*` ids below are its aliases. */
export const CONCURSOS_VIEWS = [
  "concursos.index",
  "concursos.visao",
  "concursos.progresso",
  "concursos.edital-draft",
] as const;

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

/** S-259 — the last simulation result the index card shows. */
export interface ConcursoCardLastExam {
  examId: string;
  correct: number;
  total: number;
  submittedAt: string;
}

/** S-259 — one concurso card of the index. */
export interface ConcursoIndexCard {
  profileId: string;
  title: string;
  kindLine: string;
  objectsMet: number;
  objectsTotal: number;
  lastExam?: ConcursoCardLastExam;
  examDate?: string;
}

/** S-259 — `#/concursos`, the list to choose a concurso from. */
export interface ConcursosIndexView {
  area: "concursos.index";
  profiles: ConcursoSelectorLine[];
  selectedProfileId: string | null;
  cards: ConcursoIndexCard[];
  timeZone: string;
  actions: ViewAction[];
}

/**
 * S-229 — the learner profile as the screen names it. The stored folder name
 * `default` is the unnamed profile and reaches the screen as "Perfil padrão".
 */
export function learnerProfileLabel(name: string | null | undefined): string {
  const value = typeof name === "string" ? name.trim() : "";
  if (value.length === 0 || value === "default") return "Perfil padrão";
  return value;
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
  /** S-229 — the learner profile combobox of the "perfil do edital" card. */
  learnerProfiles: string[];
  activeLearnerProfile: string | null;
  shippedProfiles: ShippedProfileLine[];
  buildEstimate: BankBuildEstimate;
  actions: ViewAction[];
}

/** S-229 — Concursos → Treinar: the new simulation or diagnostic form. */
export interface ConcursosTreinarView {
  area: "concursos.treinar";
  profile: ExamProfile | null;
  profiles: ConcursoSelectorLine[];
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
  /** S-199 — how many stored simulations reference this bank. */
  attemptCount: number;
}

/**
 * S-199 — one exam profile shipped with the system. The learner sees the
 * title only; the absolute path stays on the server (the resolver route).
 */
export interface ShippedProfileLine {
  profileId: string;
  title: string;
}

/**
 * S-199 — the inputs of the S-127/S-128 estimate, in the same units the
 * extension uses: calls per page, tokens per call and the model price per
 * million tokens. A null price is the "modelo sem preço" case.
 */
export interface BankBuildEstimate {
  callsPerPage: number;
  tokensPerCall: number;
  model: string | null;
  inputPerMTok: number | null;
  outputPerMTok: number | null;
}

/** S-199 — what every Provas tab needs from the profile directory. */
export interface ProvasViewContext {
  paths?: Pick<ProfilePaths, "dir" | "profile">;
  learner?: DatabaseSync | null;
  /** Test/worker override; defaults to the repository the module lives in. */
  shippedProfileRoot?: string;
  estimate?: BankBuildEstimate;
  /** S-229 — the concurso the selector at the top chose. */
  selectedProfileId?: string | null;
  /** S-259 — catalog targets and learner zone for the index cards. */
  targets?: readonly Target[];
  timeZone?: string;
}

/**
 * S-192 — one section with the labels the card shows. The learner never reads
 * `multiple_choice`, `discursive` or a skill id; the raw fields stay for old
 * callers and for the commands that still need the ids.
 */
export interface ProfileSectionLine {
  id: string;
  label: string;
  kind: ExamProfile["sections"][number]["kind"];
  kindLabel: string;
  count: number;
  skills: string[];
  skillLabels: string[];
}

/** The learner-facing question kinds; an unknown kind keeps its words, never an underscore. */
const KIND_LABELS: Readonly<Record<string, string>> = {
  multiple_choice: "múltipla escolha",
  true_false: "certo ou errado",
  short_answer: "resposta curta",
  discursive: "discursiva",
};

export function questionKindLabel(kind: string): string {
  return KIND_LABELS[kind] ?? kind.replaceAll("_", " ").trim();
}

/**
 * S-192 — a skill id becomes the edital's own label when the profile names one
 * (`fg_formacao_geral` → "Formação Geral"); otherwise the words are separated
 * so the card never prints an engine token.
 */
export function skillLabel(skill: string, knowledge: ExamProfile["knowledge"] = []): string {
  const known = knowledge.find((entry) => entry.skill === skill);
  if (known !== undefined && typeof known.label === "string" && known.label.trim().length > 0) {
    return known.label.trim();
  }
  const words = skill.replaceAll("_", " ").replaceAll("-", " ").trim();
  if (words.length === 0) return skill;
  return words.charAt(0).toUpperCase() + words.slice(1);
}

/** S-192 — the sections of one profile card, labels included. */
export function profileSectionLines(
  sections: ExamProfile["sections"],
  knowledge: ExamProfile["knowledge"] = [],
): ProfileSectionLine[] {
  return sections.map((section) => {
    const skills = section.skills ?? [];
    return {
      id: section.id,
      label: section.label,
      kind: section.kind,
      kindLabel: questionKindLabel(section.kind),
      count: section.count,
      skills,
      skillLabels: skills.map((skill) => skillLabel(skill, knowledge)),
    };
  });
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
  sections: ProfileSectionLine[];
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
  /** S-259 — the index cards; the client opens `concursos.index` from here. */
  cards?: ConcursoIndexCard[];
  timeZone?: string;
  /** S-199 — the learner profiles the "Perfil" selector switches. */
  learnerProfiles: string[];
  activeLearnerProfile: string | null;
  /** S-199 — the edital profiles shipped with the system, by name. */
  shippedProfiles: ShippedProfileLine[];
  buildEstimate: BankBuildEstimate;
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
  /** S-196 — true when `/bank build` stored the source PDF path. */
  hasPdf: boolean;
  /** S-199 — how many stored simulations reference this bank. */
  attemptCount: number;
}

export interface ProvasBancosView {
  area: "provas.bancos";
  banks: BankLine[];
  concursoProfiles: ConcursoSelectorLine[];
  selectedProfileId: string | null;
  learnerProfiles: string[];
  activeLearnerProfile: string | null;
  shippedProfiles: ShippedProfileLine[];
  buildEstimate: BankBuildEstimate;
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
  /** S-196 — the crop of the question's own region in the source PDF. */
  cropAssetIds: string[];
  /** S-196 — the crop replaces the extracted statement. */
  visual: boolean;
}

/**
 * S-194 — one question as the pinned card shows it. A figure question the bank
 * cannot show is not pinned at all; when the source PDF is known, the legacy
 * "ver prova original, p. N" marker becomes the page to render. Skill ids are
 * paired with the S-192 labels so no engine token reaches the screen.
 *
 * S-196 adds the question's own crop: a visual question shows the crop as its
 * statement and keeps the raw extraction in `extractedText`, collapsed.
 */
export interface PinnedQuestionLine {
  statement: string;
  extractedText: string;
  figures: QuestionFigureLine[];
  /** S-196 — crops of the question's region, in page order. */
  cropAssetIds: string[];
  /** S-196 — true when the crop is the statement. */
  visual: boolean;
  /** 1-based page of the source PDF; null when there is nothing to render. */
  page: number | null;
  skills: string[];
  skillLabels: string[];
}

/**
 * S-194 — the page a legacy extraction marker names, or null. Example:
 * "[… figuras/tabelas: ver prova original, p. 12]".
 */
export function questionPageMarker(statement: string): number | null {
  const match = /ver prova original,\s*p\.\s*(\d+)/i.exec(typeof statement === "string" ? statement : "");
  return match === null ? null : Number(match[1]);
}

/**
 * S-194 — the displayed statement without the single-letter extraction run
 * (≥ 12 tokens of length 1). Text with no such run keeps its line breaks.
 */
export function questionDisplayStatement(statement: string): string {
  const text = typeof statement === "string" ? statement : "";
  const tokens = text.split(/\s+/).filter((token) => token.length > 0);
  const dropped = new Set<number>();
  for (let index = 0; index < tokens.length; index++) {
    if (letterCount(tokens[index] ?? "") !== 1) continue;
    let end = index;
    while (end < tokens.length && letterCount(tokens[end] ?? "") === 1) end++;
    if (end - index >= 12) {
      for (let position = index; position < end; position++) dropped.add(position);
    }
    index = end - 1;
  }
  if (dropped.size === 0) return text;
  return tokens
    .filter((_, index) => !dropped.has(index))
    .join(" ")
    .trim();
}

function letterCount(token: string): number {
  return [...token].length;
}

/** S-194 — the pinned card data of one question, with no key and no rubric. */
export function pinnedQuestionLine(
  question: { statement: string; skills?: readonly string[]; needsFigure?: boolean },
  figures: readonly QuestionFigureLine[] = [],
  knowledge: ExamProfile["knowledge"] = [],
  sourceAvailable = false,
  cropAssetIds: readonly string[] = [],
): PinnedQuestionLine {
  const extractedText = typeof question.statement === "string" ? question.statement : "";
  const crops = uniqueIds([
    ...figures.filter((figure) => isRegionCrop(figure.assetId)).map((figure) => figure.assetId),
    ...cropAssetIds,
  ]);
  const visual = crops.length > 0 && isVisualStatement(extractedText, question.needsFigure === true);
  // A visual question is its crop; the raw extraction is kept for the collapsed
  // block. A readable question keeps the S-194 cleaned display text.
  const statement = visual ? extractedText : questionDisplayStatement(extractedText);
  const page = sourceAvailable && figures.length === 0 ? questionPageMarker(statement) : null;
  const skills = [...(question.skills ?? [])];
  return {
    statement,
    extractedText,
    figures: figures.filter((figure) => !isRegionCrop(figure.assetId)).map((figure) => ({ ...figure })),
    cropAssetIds: crops,
    visual,
    page,
    skills,
    skillLabels: skills.map((skill) => skillLabel(skill, knowledge)),
  };
}

/** S-196 — an asset id made by the region crop, never a figure of the question. */
export function isRegionCrop(assetId: string): boolean {
  return /-crop\d+$/u.test(assetId);
}

/**
 * S-196 — the deterministic asset id of one region crop. `/bank build` and
 * `/bank regions` write the same id, so the browser can ask for it without a
 * second table; the route still answers only when the asset exists.
 */
export { regionCropAssetId };

function uniqueIds(ids: readonly string[]): string[] {
  return [...new Set(ids.filter((id) => typeof id === "string" && id.length > 0))];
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

/** S-259 — the learner's routine time zone, else the fallback the caller read. */
function routineTimeZone(learner: DatabaseSync | null, fallback: string): string {
  if (learner === null) return fallback;
  try {
    const row = learner.prepare("SELECT json FROM routine WHERE id = 1").get() as Row | undefined;
    if (row === undefined) return fallback;
    const parsed = JSON.parse(String(row["json"])) as { timeZone?: unknown };
    if (typeof parsed.timeZone === "string" && parsed.timeZone.trim().length > 0) return parsed.timeZone.trim();
  } catch {
    // A profile without a routine table still has the fallback zone.
  }
  return fallback;
}

function buildIndexCards(
  profiles: readonly ExamProfile[],
  progress: ReturnType<typeof progressoConcursos>,
  selected: string | null,
): ConcursoIndexCard[] {
  const byProfile = new Map(progress.map((entry) => [entry.profileId, entry]));
  const cards = profiles.map((profile): ConcursoIndexCard => {
    const p = byProfile.get(profile.profileId);
    const last = p?.simulations[0];
    const kindLine = [
      typeof profile.board === "string" ? profile.board.trim() : "",
      profile.year === undefined || profile.year === null ? "" : String(profile.year),
    ]
      .filter((part) => part.length > 0)
      .join(" · ");
    return {
      profileId: profile.profileId,
      title: profile.title,
      kindLine,
      objectsMet: (p?.objects ?? []).filter((object) => object.total > 0 && object.met === object.total).length,
      objectsTotal: profile.knowledge.length,
      ...(last === undefined
        ? {}
        : {
            lastExam: {
              examId: last.examId,
              correct: last.correct,
              total: last.total,
              submittedAt: last.submittedAt,
            },
          }),
      ...(typeof profile.examDate === "string" && profile.examDate.length > 0 ? { examDate: profile.examDate } : {}),
    };
  });

  return cards.sort((left, right) => {
    if (left.profileId === selected && right.profileId !== selected) return -1;
    if (right.profileId === selected && left.profileId !== selected) return 1;
    const leftDate = left.examDate ?? "";
    const rightDate = right.examDate ?? "";
    if (leftDate.length > 0 && rightDate.length > 0 && leftDate !== rightDate) return leftDate.localeCompare(rightDate);
    if (leftDate.length > 0 && rightDate.length === 0) return -1;
    if (rightDate.length > 0 && leftDate.length === 0) return 1;
    return left.title.localeCompare(right.title, "pt-BR");
  });
}

/** S-259 — the index: every concurso with its progress and last simulation. */
export function concursosIndex(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  targets: readonly Target[],
  context: { selectedProfileId?: string | null; timeZone?: string } = {},
): ConcursosIndexView {
  const profiles = readProfiles(evidence);
  const id = selectedId(profiles, context.selectedProfileId ?? undefined);
  const progress = progressoConcursos(evidence, learner, targets);
  const zone = routineTimeZone(learner, context.timeZone ?? "UTC");
  return {
    area: "concursos.index",
    profiles: selectorOf(profiles),
    selectedProfileId: id,
    cards: buildIndexCards(profiles, progress, id),
    timeZone: zone,
    actions: [],
  };
}

/**
 * S-153 — the Visão geral: the selected edital, its sections and knowledge
 * objects, and every rule with its origin and status. Drafts and confirmed
 * rules are both listed; only the confirmed ones reach scoring (S-152).
 */
export function concursosVisao(
  evidence: DatabaseSync | null,
  profileId?: string,
  context: ProvasViewContext = {},
): ConcursosVisaoView {
  const profiles = readProfiles(evidence);
  const id = selectedId(profiles, profileId);
  const profile = profiles.find((entry) => entry.profileId === id) ?? null;
  return {
    area: "concursos.visao",
    profile,
    profiles: selectorOf(profiles),
    rules: profile === null ? [] : readExamRules(evidence, profile.profileId),
    ...provasSharedView(context),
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

/** S-229 — Concursos → Treinar, using the concurso selected at the top. */
export function concursosTreinar(evidence: DatabaseSync | null, profileId?: string): ConcursosTreinarView {
  const profiles = readProfiles(evidence);
  const id = selectedId(profiles, profileId);
  const profile = profiles.find((entry) => entry.profileId === id) ?? null;
  return {
    area: "concursos.treinar",
    profile,
    profiles: selectorOf(profiles),
    actions:
      profile === null
        ? [{ label: "adicionar concurso", command: "/concurso add" }]
        : [{ label: "treino diagnóstico", command: `/exam --profile ${profile.profileId} --diagnostic` }],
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

/** S-166 — one knowledge object of the draft, with the quote and page it rests on. */
export interface EditalDraftObjectLine {
  skill: string;
  label: string;
  description: string | null;
  quote: string;
  page: number;
}

/** S-166 — the review screen: what the import read, before anything is stored. */
export interface ConcursosEditalDraftView {
  area: "concursos.edital-draft";
  draftId: string | null;
  title: string | null;
  board: string | null;
  year: number | null;
  examDate: string | null;
  durationMinutes: number | null;
  optionsPerQuestion: 4 | 5 | null;
  conflicts: string[];
  objects: EditalDraftObjectLine[];
  dropped: EditalDraftObjectLine[];
  rules: ConcursoRuleLine[];
  droppedRules: { key: string; reason: string }[];
  profiles: ConcursoSelectorLine[];
  actions: ViewAction[];
}

const EDITAL_DRAFT_INDEX = "edital-drafts.json";

interface StoredEditalDraft {
  version?: unknown;
  draftId?: unknown;
  fields?: Record<string, unknown>;
  objects?: unknown[];
  dropped?: unknown[];
  conflicts?: unknown[];
  rules?: unknown[];
  droppedRules?: unknown[];
}

/**
 * S-166 — reads the draft the import left beside its PDF, through the small
 * per-profile index `edital-drafts.json`. Read-only: nothing is created when
 * the index or the draft is missing, and no row of the store is consulted.
 */
export function concursosEditalDraft(
  evidence: DatabaseSync | null,
  profileDir: string,
  draftId?: string,
): ConcursosEditalDraftView {
  const profiles = selectorOf(readProfiles(evidence));
  const empty: ConcursosEditalDraftView = {
    area: "concursos.edital-draft",
    draftId: null,
    title: null,
    board: null,
    year: null,
    examDate: null,
    durationMinutes: null,
    optionsPerQuestion: null,
    conflicts: [],
    objects: [],
    dropped: [],
    rules: [],
    droppedRules: [],
    profiles,
    actions: [],
  };
  if (draftId === undefined || draftId.trim() === "") return empty;

  const draft = readEditalDraft(profileDir, draftId);
  if (draft === null) return empty;

  const fields = draft.fields ?? {};
  const id = typeof draft.draftId === "string" ? draft.draftId : draftId;
  return {
    area: "concursos.edital-draft",
    draftId: id,
    title: draftText(fields["title"]),
    board: draftText(fields["board"]),
    year: typeof fields["year"] === "number" ? fields["year"] : null,
    examDate: draftText(fields["examDate"]),
    durationMinutes: typeof fields["durationMinutes"] === "number" ? fields["durationMinutes"] : null,
    optionsPerQuestion:
      fields["optionsPerQuestion"] === 4 || fields["optionsPerQuestion"] === 5 ? fields["optionsPerQuestion"] : null,
    conflicts: readStringArray(draft.conflicts),
    objects: readDraftObjectLines(draft.objects),
    dropped: readDraftObjectLines(draft.dropped),
    rules: readDraftRuleLines(draft.rules),
    droppedRules: readDroppedRuleLines(draft.droppedRules),
    profiles,
    actions: [{ label: "aceitar", command: `/concurso from-edital accept ${id}` }],
  };
}

function readEditalDraft(profileDir: string, draftId: string): StoredEditalDraft | null {
  const path = readDraftIndex(profileDir)[draftId];
  if (path === undefined || !existsSync(path)) return null;
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return null;
    const draft = parsed as StoredEditalDraft;
    return draft.version === 1 ? draft : null;
  } catch {
    return null;
  }
}

function readDraftIndex(profileDir: string): Record<string, string> {
  try {
    const parsed = JSON.parse(readFileSync(join(profileDir, EDITAL_DRAFT_INDEX), "utf8")) as unknown;
    if (typeof parsed !== "object" || parsed === null || Array.isArray(parsed)) return {};
    const index: Record<string, string> = {};
    for (const [key, value] of Object.entries(parsed)) {
      if (typeof value === "string" && value.endsWith(".json")) index[key] = value;
    }
    return index;
  } catch {
    return {};
  }
}

function readDraftObjectLines(value: unknown): EditalDraftObjectLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): EditalDraftObjectLine[] => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
    const raw = entry as Record<string, unknown>;
    if (typeof raw["skill"] !== "string" || typeof raw["label"] !== "string") return [];
    return [
      {
        skill: raw["skill"],
        label: raw["label"],
        description: draftText(raw["description"]),
        quote: typeof raw["quote"] === "string" ? raw["quote"] : "",
        page: typeof raw["page"] === "number" ? raw["page"] : 0,
      },
    ];
  });
}

function readDraftRuleLines(value: unknown): ConcursoRuleLine[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): ConcursoRuleLine[] => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
    const raw = entry as Record<string, unknown>;
    if (typeof raw["key"] !== "string") return [];
    const origin = raw["origin"];
    if (typeof origin !== "object" || origin === null || Array.isArray(origin)) return [];
    const originRaw = origin as Record<string, unknown>;
    if (typeof originRaw["kind"] !== "string" || typeof originRaw["ref"] !== "string") return [];
    return [
      {
        key: raw["key"] as ExamRuleKey,
        value: raw["value"],
        origin: ruleOrigin(originRaw["kind"], originRaw["ref"]),
        status: "draft",
      },
    ];
  });
}

function readDroppedRuleLines(value: unknown): { key: string; reason: string }[] {
  if (!Array.isArray(value)) return [];
  return value.flatMap((entry): { key: string; reason: string }[] => {
    if (typeof entry !== "object" || entry === null || Array.isArray(entry)) return [];
    const raw = entry as Record<string, unknown>;
    if (typeof raw["key"] !== "string" || typeof raw["reason"] !== "string") return [];
    return [{ key: raw["key"], reason: raw["reason"] }];
  });
}

function readStringArray(value: unknown): string[] {
  return Array.isArray(value) ? value.filter((entry): entry is string => typeof entry === "string") : [];
}

function draftText(value: unknown): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

/** S-156 — an approved source that covers one edital object. */
export interface EstudarSourceLine {
  /** Catalog source id when the approved entry was imported; null for a reading-list entry. */
  sourceId: string | null;
  title: string;
  /** Chapters with active reading items (S-139). */
  chapters: number;
  imported: boolean;
}

/** S-156 — a candidate waiting for "Abrir e aprovar" or "Recusar". */
export interface EstudarCandidateLine {
  candidateId: string;
  title: string;
  author?: string;
  locator?: string;
  url?: string;
  mode: "suggest" | "search";
}

/** One edital object with its evidence, its sources and its pending candidates. */
export interface ConcursoStudyObject extends ObjectStanding {
  description: string | null;
  sourceLines: EstudarSourceLine[];
  candidateLines: EstudarCandidateLine[];
}

/** S-156 — `search` exists only when the active provider declares native web search. */
export interface EstudarSearchAvailability {
  available: boolean;
  reason: string | null;
}

/** S-156 — Concursos → Estudar: the edital's objects in plan order. */
export interface ConcursosEstudarView {
  area: "concursos.estudar";
  profile: ExamProfile | null;
  profiles: ConcursoSelectorLine[];
  objects: ConcursoStudyObject[];
  search: EstudarSearchAvailability;
  actions: ViewAction[];
}

export interface ConcursosEstudarOptions {
  /** Injected by the caller that knows the active model; defaults to unavailable. */
  search?: EstudarSearchAvailability;
}

/**
 * S-156 — the Estudar sub-tab. The objects come from the edital and are ordered
 * by `concursoPlan`: weakest accuracy first, then frequency in the imported past
 * exams. A source covers an object when the learner approved a candidate for
 * that skill (S-155) or when a catalog target names both the skill and a source;
 * reading-list entries count as approved sources but have no chapters.
 *
 * The payload is read-only and names no key. `search` is unavailable unless the
 * caller says otherwise, because the web process does not own the model entry.
 */
export function concursosEstudar(
  evidence: DatabaseSync | null,
  learner: DatabaseSync | null,
  targets: readonly Target[],
  profileId?: string,
  options: ConcursosEstudarOptions = {},
): ConcursosEstudarView {
  const profiles = readProfiles(evidence);
  const id = selectedId(profiles, profileId);
  const profile = profiles.find((entry) => entry.profileId === id) ?? null;
  const search = options.search ?? {
    available: false,
    reason: "o modelo do provedor ativo não declara compat.webSearch: true",
  };

  if (profile === null) {
    return {
      area: "concursos.estudar",
      profile: null,
      profiles: selectorOf(profiles),
      objects: [],
      search,
      actions: [{ label: "adicionar concurso", command: "/concurso add" }],
    };
  }

  const pastQuestions = readSkillQuestionCounts(evidence, profile.profileId);
  const accuracy = readSkillAccuracy(learner, profile.profileId);
  const candidates = readCandidateRows(evidence).filter(
    (candidate) => candidate.profileId === null || candidate.profileId === profile.profileId,
  );
  const sources = readSourceLines(evidence);

  const standings = profile.knowledge.map((knowledge): ConcursoStudyObject => {
    const ofSkill = candidates.filter((candidate) => candidate.subject === knowledge.skill);
    const approved = ofSkill.filter((candidate) => candidate.status === "approved");
    const pending = ofSkill.filter((candidate) => candidate.status === "proposed");

    const sourceLines = approved.map((candidate) => sourceLineFor(candidate, sources));
    for (const target of targets) {
      if (!namesSkill(target, knowledge.skill)) continue;
      for (const sourceId of target.sourceIds ?? []) {
        if (sourceLines.some((line) => line.sourceId === sourceId)) continue;
        const stored = sources.find((source) => source.sourceId === sourceId);
        sourceLines.push({
          sourceId,
          title: stored?.title ?? sourceId,
          chapters: stored?.chapters ?? 0,
          imported: stored !== undefined,
        });
      }
    }

    return {
      skill: knowledge.skill,
      label: knowledge.label,
      description: knowledge.description ?? null,
      pastQuestions: pastQuestions.get(knowledge.skill) ?? 0,
      accuracy: accuracy.get(knowledge.skill) ?? null,
      sources: sourceLines.length,
      pendingCandidates: pending.length,
      sourceLines,
      candidateLines: pending.map((candidate) => candidateLineFor(candidate)),
    };
  });

  return {
    area: "concursos.estudar",
    profile,
    profiles: selectorOf(profiles),
    objects: concursoPlan(standings),
    search,
    actions: [
      { label: "candidatos a fonte", command: "/sources candidates" },
      { label: "edital", command: `/concurso show ${profile.profileId}` },
    ],
  };
}

interface CandidateRow {
  candidateId: string;
  subject: string;
  profileId: string | null;
  mode: "suggest" | "search";
  title: string;
  author?: string;
  locator?: string;
  url?: string;
  status: "proposed" | "approved" | "rejected";
}

interface SourceLineRow {
  sourceId: string;
  title: string;
  chapters: number;
}

function readCandidateRows(evidence: DatabaseSync | null): CandidateRow[] {
  if (evidence === null || !hasTable(evidence, "source_candidates")) return [];
  const rows = evidence
    .prepare(
      `SELECT candidate_id, subject, profile_id, mode, title, author, locator, url, status
         FROM source_candidates ORDER BY created_at, candidate_id`,
    )
    .all() as Row[];

  return rows.map((row): CandidateRow => {
    const author = optionalText(row["author"]);
    const locator = optionalText(row["locator"]);
    const url = optionalText(row["url"]);
    const profile = optionalText(row["profile_id"]);
    const status = String(row["status"]);
    return {
      candidateId: String(row["candidate_id"]),
      subject: String(row["subject"]),
      profileId: profile,
      mode: row["mode"] === "search" ? "search" : "suggest",
      title: String(row["title"]),
      status: status === "approved" || status === "rejected" ? status : "proposed",
      ...(author === null ? {} : { author }),
      ...(locator === null ? {} : { locator }),
      ...(url === null ? {} : { url }),
    };
  });
}

function readSourceLines(evidence: DatabaseSync | null): SourceLineRow[] {
  if (evidence === null || !hasTable(evidence, "sources")) return [];
  const sources = evidence.prepare("SELECT source_id, title FROM sources ORDER BY source_id").all() as Row[];
  const chapters = new Map<string, Set<number>>();
  if (hasTable(evidence, "reading_items")) {
    const rows = evidence
      .prepare("SELECT source_id, chapter_ord FROM reading_items WHERE status = 'active'")
      .all() as Row[];
    for (const row of rows) {
      const sourceId = String(row["source_id"]);
      const ords = chapters.get(sourceId) ?? new Set<number>();
      ords.add(Number(row["chapter_ord"]));
      chapters.set(sourceId, ords);
    }
  }

  return sources.map((row): SourceLineRow => {
    const sourceId = String(row["source_id"]);
    const title = optionalText(row["title"]);
    return { sourceId, title: title ?? sourceId, chapters: chapters.get(sourceId)?.size ?? 0 };
  });
}

function sourceLineFor(candidate: CandidateRow, sources: readonly SourceLineRow[]): EstudarSourceLine {
  const title = candidate.title.trim().toLowerCase();
  const stored = sources.find((source) => source.title.trim().toLowerCase() === title);
  if (stored === undefined) {
    return { sourceId: null, title: candidate.title, chapters: 0, imported: false };
  }
  return { sourceId: stored.sourceId, title: stored.title, chapters: stored.chapters, imported: true };
}

function candidateLineFor(candidate: CandidateRow): EstudarCandidateLine {
  return {
    candidateId: candidate.candidateId,
    title: candidate.title,
    mode: candidate.mode,
    ...(candidate.author === undefined ? {} : { author: candidate.author }),
    ...(candidate.locator === undefined ? {} : { locator: candidate.locator }),
    ...(candidate.url === undefined ? {} : { url: candidate.url }),
  };
}

/** Questions with each skill in the banks linked to this edital. */
function readSkillQuestionCounts(evidence: DatabaseSync | null, profileId: string): Map<string, number> {
  const counts = new Map<string, number>();
  if (evidence === null || !hasTable(evidence, "questions") || !hasTable(evidence, "question_banks")) {
    return counts;
  }
  const rows = evidence
    .prepare(
      `SELECT q.skills_json FROM questions q
         JOIN question_banks b ON b.bank_id = q.bank_id
        WHERE b.profile_id = ?`,
    )
    .all(profileId) as Row[];

  for (const row of rows) {
    const raw = row["skills_json"];
    if (raw === null || raw === undefined) continue;
    const skills = JSON.parse(String(raw)) as unknown;
    if (!Array.isArray(skills)) continue;
    for (const skill of new Set(skills.filter((entry): entry is string => typeof entry === "string"))) {
      counts.set(skill, (counts.get(skill) ?? 0) + 1);
    }
  }
  return counts;
}

/** The edital's own simulations and trainings, per skill; null when never tried. */
function readSkillAccuracy(learner: DatabaseSync | null, profileId: string): Map<string, number> {
  const results = readExamResults(learner).filter((result) => result.profileId === profileId);
  const summary = summarizeProgress(results, []);
  return new Map(summary.skills.map((skill) => [skill.skill, skill.accuracy]));
}

/** A concurso target names its skill in public parameters, with a catalog fallback. */
function namesSkill(target: Target, skill: string): boolean {
  const named = target.publicParameters["skill"];
  if (typeof named === "string") return named === skill;
  return target.skills?.includes(skill) ?? false;
}

function optionalText(value: SQLOutputValue | undefined): string | null {
  return typeof value === "string" && value.length > 0 ? value : null;
}

export function provasPerfisView(evidence: DatabaseSync | null, context: ProvasViewContext = {}): ProvasPerfisView {
  const attempts = readAttemptCounts(context.learner ?? null);
  const banks = readBanks(evidence, attempts);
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
      sections: profileSectionLines(profile.sections, profile.knowledge),
      knowledge: profile.knowledge,
      ...(profile.scoringNotes === undefined ? {} : { scoringNotes: profile.scoringNotes }),
      banks: linked.map((bank) => ({
        bankId: bank.bankId,
        origin: bank.origin,
        ...(bank.board === undefined ? {} : { board: bank.board }),
        ...(bank.year === undefined ? {} : { year: bank.year }),
        questionCount: bank.questionCount,
        attemptCount: bank.attemptCount,
      })),
      actions: [...examActions(profile.profileId), { label: "edital", command: `/concurso show ${profile.profileId}` }],
    };
  });
  const shared = provasSharedView(context);
  const chosen = selectedId(profiles, context.selectedProfileId ?? undefined);
  const progress = progressoConcursos(evidence, context.learner ?? null, context.targets ?? []);

  return {
    area: "provas.perfis",
    profiles: lines,
    concursoProfiles: selectorOf(profiles),
    selectedProfileId: chosen,
    cards: buildIndexCards(profiles, progress, chosen),
    timeZone: routineTimeZone(context.learner ?? null, context.timeZone ?? "UTC"),
    ...shared,
    actions: provasActions(),
  };
}

export function provasBancosView(evidence: DatabaseSync | null, context: ProvasViewContext = {}): ProvasBancosView {
  const attempts = readAttemptCounts(context.learner ?? null);
  const profiles = readProfiles(evidence);
  return {
    area: "provas.bancos",
    banks: readBanks(evidence, attempts),
    concursoProfiles: selectorOf(profiles),
    selectedProfileId: selectedId(profiles, context.selectedProfileId ?? undefined),
    ...provasSharedView(context),
    actions: provasActions(),
  };
}

/** `blocked` comes from the caller: the simulation state is S-134's business. */
export function provasBancoView(
  evidence: DatabaseSync | null,
  bankId: string | undefined,
  blocked: boolean,
  context: ProvasViewContext = {},
): ProvasBancoView {
  const banks = readBanks(evidence, readAttemptCounts(context.learner ?? null));
  const profiles = readProfiles(evidence);
  const bank = bankId === undefined ? null : (banks.find((entry) => entry.bankId === bankId) ?? null);
  const chosen = selectedId(profiles, context.selectedProfileId ?? undefined);

  if (blocked) {
    // The browser must not become a way to read the next question ahead.
    return {
      area: "provas.banco",
      bank,
      blocked: true,
      message: "simulado em andamento",
      questions: [],
      concursoProfiles: selectorOf(profiles),
      selectedProfileId: chosen,
      actions: provasActions(),
    };
  }

  const questions =
    bank === null || evidence === null
      ? []
      : readQuestions(evidence, bank.bankId).map((question): BrowserQuestion => {
          const figures = readQuestionFigures(evidence, question.questionId);
          const cropAssetIds = readQuestionCropAssetIds(evidence, bank.bankId, question.questionId);
          const pinned = pinnedQuestionLine(question, figures, [], true, cropAssetIds);
          return {
            questionId: question.questionId,
            kind: question.kind,
            statement: pinned.statement,
            ...(question.options === undefined ? {} : { options: question.options }),
            ...(question.skills === undefined ? {} : { skills: question.skills }),
            figures: pinned.figures,
            cropAssetIds: pinned.cropAssetIds,
            visual: pinned.visual,
          };
        });

  return {
    area: "provas.banco",
    bank,
    blocked: false,
    message: null,
    questions,
    concursoProfiles: selectorOf(profiles),
    selectedProfileId: chosen,
    actions: bank === null ? provasActions() : [...examActions(undefined, bank.bankId), ...provasActions()],
  };
}

export function provasSimuladosView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  profileId?: string,
): ProvasSimuladosView {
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
    selectedProfileId: selectedId(profiles, profileId),
    actions: provasActions(),
  };
}

export function provasSimuladoView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  examId: string | undefined,
  profileId?: string,
): ProvasSimuladoView {
  const profiles = readProfiles(evidence);
  const result = examId === undefined ? null : readExamResult(learner, examId);
  return {
    area: "provas.simulado",
    examId: examId ?? null,
    result,
    concursoProfiles: selectorOf(profiles),
    selectedProfileId: selectedId(profiles, profileId),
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
export function provasDesempenhoView(
  summary: ProgressSummary,
  evidence: DatabaseSync | null,
  profileId?: string,
): ProvasDesempenhoView {
  const profiles = readProfiles(evidence);
  return {
    area: "provas.desempenho",
    skills: summary.skills,
    banks: summary.banks,
    examCount: summary.examCount,
    text: formatProgress(summary),
    concursoProfiles: selectorOf(profiles),
    selectedProfileId: selectedId(profiles, profileId),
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
function readBanks(evidence: DatabaseSync | null, attempts: ReadonlyMap<string, number> = new Map()): BankLine[] {
  if (evidence === null) return [];
  const rows = evidence
    .prepare(
      `SELECT b.bank_id, b.origin, b.board, b.year, b.profile_id, COUNT(q.question_id) AS question_count
         FROM question_banks b LEFT JOIN questions q ON q.bank_id = b.bank_id
        GROUP BY b.bank_id ORDER BY b.bank_id`,
    )
    .all() as Row[];
  const sourcePdfs = readBankPdfPaths(evidence);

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
      hasPdf: sourcePdfs.has(bankId),
      attemptCount: attempts.get(bankId) ?? 0,
    };
  });
}

/** S-199 — stored simulations per bank, for the removal confirmation. */
function readAttemptCounts(learner: DatabaseSync | null): Map<string, number> {
  const counts = new Map<string, number>();
  if (learner === null) return counts;
  try {
    const rows = learner.prepare("SELECT bank_id, COUNT(*) AS n FROM exam_results GROUP BY bank_id").all() as Row[];
    for (const row of rows) counts.set(String(row["bank_id"]), Number(row["n"]));
  } catch {
    // A profile without the exam table yet has no attempts.
  }
  return counts;
}

/** S-199 — the profile selector, shipped profiles and build estimate of every Provas tab. */
function provasSharedView(context: ProvasViewContext): {
  learnerProfiles: string[];
  activeLearnerProfile: string | null;
  shippedProfiles: ShippedProfileLine[];
  buildEstimate: BankBuildEstimate;
} {
  const dataDir = context.paths === undefined ? null : dirname(dirname(context.paths.dir));
  const active = context.paths?.profile ?? null;
  const learnerProfiles =
    dataDir === null ? [] : [...new Set([...listProfiles(dataDir), ...(active === null ? [] : [active])])].sort();
  return {
    learnerProfiles,
    activeLearnerProfile: active,
    shippedProfiles: shippedProfiles(context.shippedProfileRoot),
    buildEstimate: context.estimate ?? readBuildEstimate(),
  };
}

/** Files under the repository root; the module lives at `<root>/web/views/`. */
function repositoryRoot(): string {
  return resolve(fileURLToPath(new URL("../../", import.meta.url)));
}

interface ShippedProfileFile extends ShippedProfileLine {
  path: string;
}

/** S-199 — the edital JSONs shipped under `tests/fixtures/profiles/` and `examples/`. */
function shippedProfileFiles(root = repositoryRoot()): ShippedProfileFile[] {
  const found = new Map<string, ShippedProfileFile>();
  const visit = (directory: string): void => {
    let entries: Dirent[];
    try {
      entries = readdirSync(directory, { withFileTypes: true });
    } catch {
      return;
    }
    for (const entry of entries) {
      const path = join(directory, entry.name);
      if (entry.isDirectory()) {
        if (entry.name === "node_modules" || entry.name.startsWith(".")) continue;
        visit(path);
        continue;
      }
      if (!entry.isFile() || !entry.name.toLowerCase().endsWith(".json")) continue;
      const profile = readShippedProfile(path);
      if (profile !== null && !found.has(profile.profileId)) found.set(profile.profileId, profile);
    }
  };
  for (const relative of ["tests/fixtures/profiles", "examples"]) visit(join(root, relative));
  return [...found.values()].sort((left, right) => left.profileId.localeCompare(right.profileId));
}

function readShippedProfile(path: string): ShippedProfileFile | null {
  try {
    if (statSync(path).size > 1_000_000) return null;
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    if (parsed === null || typeof parsed !== "object" || Array.isArray(parsed)) return null;
    const record = parsed as Record<string, unknown>;
    const profileId = typeof record["profileId"] === "string" ? record["profileId"] : null;
    if (profileId === null || !Array.isArray(record["sections"]) || !Array.isArray(record["knowledge"])) return null;
    const title = typeof record["title"] === "string" ? record["title"] : profileId;
    return { profileId, title, path };
  } catch {
    return null;
  }
}

/** S-199 — the shipped profiles as the page lists them: name and title, never a path. */
export function shippedProfiles(root?: string): ShippedProfileLine[] {
  return shippedProfileFiles(root).map(({ profileId, title }) => ({ profileId, title }));
}

/**
 * S-199 — resolves one shipped profile to its absolute path. The page never
 * carries or shows the path; the server answers it for the button that adds
 * the profile.
 */
export function resolveShippedProfilePath(profileId: string, root?: string): string | null {
  const wanted = profileId.trim();
  if (wanted.length === 0) return null;
  return shippedProfileFiles(root).find((profile) => profile.profileId === wanted)?.path ?? null;
}

/**
 * S-199 — the same S-128 inputs `/bank build` prints: three calls per page,
 * 1500 tokens per call, and the price of the configured extraction model.
 */
export function readBuildEstimate(env: NodeJS.ProcessEnv = process.env): BankBuildEstimate {
  const defaults: BankBuildEstimate = {
    callsPerPage: 3,
    tokensPerCall: 1500,
    model: null,
    inputPerMTok: null,
    outputPerMTok: null,
  };
  const agentDir = env["PI_CODING_AGENT_DIR"]?.trim() || join(homedir(), ".pi", "agent");
  const models =
    readJsonFile(join(agentDir, "models.json")) ??
    readJsonFile(join(repositoryRoot(), "examples/learner-workspace/models.json"));
  const settings = readJsonFile(join(agentDir, "settings.json"));
  const wantedProvider =
    settings !== null && typeof settings["defaultProvider"] === "string" ? settings["defaultProvider"] : null;
  const wantedModel =
    settings !== null && typeof settings["defaultModel"] === "string" ? settings["defaultModel"] : null;

  let chosen: { provider: string; id: string; cost: Record<string, unknown> } | null = null;
  if (models !== null && typeof models === "object") {
    const providers = (models as Record<string, unknown>)["providers"];
    if (providers !== null && typeof providers === "object" && !Array.isArray(providers)) {
      for (const [provider, config] of Object.entries(providers as Record<string, unknown>)) {
        if (config === null || typeof config !== "object" || Array.isArray(config)) continue;
        const entries = (config as Record<string, unknown>)["models"];
        if (!Array.isArray(entries)) continue;
        for (const raw of entries) {
          if (raw === null || typeof raw !== "object" || Array.isArray(raw)) continue;
          const modelId = (raw as Record<string, unknown>)["id"];
          if (typeof modelId !== "string" || modelId.length === 0) continue;
          const cost = (raw as Record<string, unknown>)["cost"];
          const priced = cost !== null && typeof cost === "object" && !Array.isArray(cost);
          const candidate = {
            provider,
            id: modelId,
            cost: priced ? (cost as Record<string, unknown>) : {},
          };
          if (chosen === null && priced) chosen = candidate;
          if (wantedProvider === provider && wantedModel === modelId) {
            chosen = candidate;
            break;
          }
        }
      }
    }
  }
  if (chosen === null) return defaults;
  const input = typeof chosen.cost["input"] === "number" ? chosen.cost["input"] : null;
  const output = typeof chosen.cost["output"] === "number" ? chosen.cost["output"] : null;
  return {
    ...defaults,
    model: `${chosen.provider}/${chosen.id}`,
    inputPerMTok: input,
    outputPerMTok: output,
  };
}

function readJsonFile(path: string): Record<string, unknown> | null {
  try {
    const parsed = JSON.parse(readFileSync(path, "utf8")) as unknown;
    return parsed !== null && typeof parsed === "object" && !Array.isArray(parsed)
      ? (parsed as Record<string, unknown>)
      : null;
  } catch {
    return null;
  }
}

/** S-196 — the PDF a build recorded, when the file is still there. */
function readBankPdfPaths(evidence: DatabaseSync): Set<string> {
  const found = new Set<string>();
  if (!hasTable(evidence, "bank_builds")) return found;
  const rows = evidence.prepare("SELECT bank_id, args_json FROM bank_builds").all() as Row[];
  for (const row of rows) {
    let args: { prova?: unknown };
    try {
      args = JSON.parse(String(row["args_json"])) as { prova?: unknown };
    } catch {
      continue;
    }
    if (typeof args.prova === "string" && args.prova.trim() !== "" && existsSync(resolve(args.prova))) {
      found.add(String(row["bank_id"]));
    }
  }
  return found;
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

/** S-196 — the region crops the bank already rendered, by deterministic asset id. */
export function readQuestionCropAssetIds(evidence: DatabaseSync, bankId: string, questionId: string): string[] {
  if (!hasTable(evidence, "assets")) return [];
  const found: string[] = [];
  for (let ord = 1; ord <= 2; ord += 1) {
    const assetId = regionCropAssetId(bankId, questionId, ord);
    const row = evidence.prepare("SELECT 1 AS found FROM assets WHERE asset_id = ?").get(assetId);
    if (row !== undefined) found.push(assetId);
  }
  return found;
}

const EXAM_SUMMARY_COLUMNS =
  "exam_id, bank_id, profile_id, started_at, submitted_at, minutes, n, correct, total, pending";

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

function hasTable(db: DatabaseSync, name: string): boolean {
  return db.prepare("SELECT 1 FROM sqlite_master WHERE type = 'table' AND name = ?").get(name) !== undefined;
}

/** Raised by `loadView("exam.current")` when no simulation is running. */
export class ExamNotActiveError extends Error {
  readonly status = 409;

  constructor(message = "nenhum simulado em andamento") {
    super(message);
    this.name = "ExamNotActiveError";
  }
}

/**
 * The simulation is the session `.web-state.json` names. Its row must still be
 * an unsubmitted `exam_simulation`; after `/exam submit` the browser reopens.
 */
export function simulationState(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  sessionId: string | null,
): SimulationViewState {
  const snapshot = examSnapshot(learner, evidence, sessionId);
  return {
    active: snapshot.active,
    phase: snapshot.phase,
    currentQuestionId: snapshot.currentQuestionId,
    questionFigureIds: snapshot.questionFigureIds,
  };
}

interface ExamSnapshot {
  active: boolean;
  /** True when `.web-state.json` names a session row that exists in the store. */
  sessionKnown: boolean;
  mode: "simulation" | "diagnostic";
  step: DiagnosticPhase | null;
  diagnosis: Diagnosis | null;
  skill: string | null;
  phase: Phase;
  examId: string | null;
  index: number;
  total: number;
  deadlineAt: string | null;
  currentQuestionId: string | null;
  questionFigureIds: string[];
  /** S-194 — the profile whose knowledge labels the skills, when the exam has one. */
  profileId: string | null;
}

/**
 * S-134 — reads the live exam row without touching keys, attempts' verdicts or
 * rubrics. `index` is the question being answered (1-based); when every item was
 * answered it stays at `total` and `currentQuestionId` is null so the card can
 * offer submission.
 */
function examSnapshot(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  sessionId: string | null,
): ExamSnapshot {
  const idle: ExamSnapshot = {
    active: false,
    sessionKnown: false,
    mode: "simulation",
    step: null,
    diagnosis: null,
    skill: null,
    phase: "Gate",
    examId: null,
    index: 0,
    total: 0,
    deadlineAt: null,
    currentQuestionId: null,
    questionFigureIds: [],
    profileId: null,
  };
  if (learner === null || sessionId === null) return idle;

  const row = learner
    .prepare("SELECT phase, target_json, mode, deadline_at, submitted_at FROM exercises WHERE session_id = ?")
    .get(sessionId) as Row | undefined;
  if (row === undefined) return idle;

  const phase = String(row["phase"] ?? "Gate") as Phase;
  const deadlineAt =
    row["deadline_at"] === null || row["deadline_at"] === undefined ? null : String(row["deadline_at"]);
  const mode = String(row["mode"] ?? "study");
  const target = JSON.parse(String(row["target_json"])) as Target;
  // S-186 — a diagnostic training is visible as a session of its own, with its
  // step and the question in front of the learner.
  if (mode === "diagnostic_training") {
    return diagnosticSnapshot(evidence, sessionId, phase, target);
  }
  if (mode !== "exam_simulation" || row["submitted_at"] !== null) {
    return { ...idle, sessionKnown: true, phase, deadlineAt };
  }

  const parameters = readExamParameters(target.publicParameters);
  const answeredRow = learner.prepare("SELECT COUNT(*) AS n FROM attempts WHERE session_id = ?").get(sessionId) as
    | Row
    | undefined;
  const answered = Number(answeredRow?.["n"] ?? 0);
  if (parameters === null) {
    return {
      active: true,
      sessionKnown: true,
      mode: "simulation",
      step: null,
      diagnosis: null,
      skill: null,
      phase,
      examId: sessionId,
      index: Math.max(1, answered + 1),
      total: Math.max(1, answered + 1),
      deadlineAt,
      currentQuestionId: null,
      questionFigureIds: [],
      profileId: null,
    };
  }

  const drawn =
    parameters.questionIds === undefined ? drawExamQuestionIds(parameters, evidence) : parameters.questionIds;
  const existing = evidence === null ? drawn : existingQuestionIds(evidence, drawn);
  const total = existing.length > 0 ? existing.length : parameters.n;
  const currentQuestionId = existing[answered] ?? null;
  const questionFigureIds =
    currentQuestionId === null || evidence === null ? [] : questionFigureIdsFor(evidence, currentQuestionId);

  return {
    active: true,
    sessionKnown: true,
    mode: "simulation",
    step: null,
    diagnosis: null,
    skill: null,
    phase,
    examId: sessionId,
    index: Math.max(1, Math.min(answered + 1, total)),
    total,
    deadlineAt,
    currentQuestionId,
    questionFigureIds,
    profileId: parameters.profileId ?? null,
  };
}

/**
 * S-196 — the figures the current question may show: its linked figures plus the
 * page crops of its own region. A crop of another question never enters the
 * list, so the figure route keeps refusing it (ADR-014 §2).
 */
function questionFigureIdsFor(evidence: DatabaseSync, questionId: string): string[] {
  const figures = readQuestionFigures(evidence, questionId).map((figure) => figure.assetId);
  const question = readQuestionById(evidence, questionId);
  const crops = question === null ? [] : readQuestionCropAssetIds(evidence, question.bankId, questionId);
  return [...new Set([...figures, ...crops])];
}

/**
 * S-186 — the diagnostic training as a web session. `index` counts questions
 * set out or answered: during `remediate` there is no current item, only the
 * gap's skill. The proposal is exposed only while the harness waits for the
 * learner's confirm/contest.
 */
function diagnosticSnapshot(
  evidence: DatabaseSync | null,
  sessionId: string,
  phase: Phase,
  target: Target,
): ExamSnapshot {
  const parameters = readExamParameters(target.publicParameters);
  const diagnostic = parameters?.diagnostic;
  if (parameters === null || diagnostic === undefined) {
    return {
      active: false,
      sessionKnown: true,
      mode: "diagnostic",
      step: null,
      diagnosis: null,
      skill: null,
      phase,
      examId: sessionId,
      index: 0,
      total: 0,
      deadlineAt: null,
      currentQuestionId: null,
      questionFigureIds: [],
      profileId: parameters?.profileId ?? null,
    };
  }

  const currentQuestionId = diagnostic.phase === "remediate" ? null : diagnostic.current;
  const question =
    currentQuestionId === null || evidence === null ? null : readQuestionById(evidence, currentQuestionId);
  const gap = diagnostic.gaps.find((candidate) => candidate.questionId === diagnostic.current);
  const step = diagnostic.phase;
  const asked = diagnostic.asked.length;
  const total = Math.max(parameters.n, asked + (currentQuestionId === null ? 0 : 1), 1);
  const questionFigureIds =
    currentQuestionId === null || evidence === null ? [] : questionFigureIdsFor(evidence, currentQuestionId);

  return {
    active: diagnostic.done !== true,
    sessionKnown: true,
    mode: "diagnostic",
    step,
    diagnosis: step === "diagnose" ? (diagnostic.proposed ?? null) : null,
    skill: gap?.skill ?? question?.skills?.[0] ?? null,
    phase,
    examId: sessionId,
    index: Math.max(1, Math.min(asked + 1, total)),
    total,
    deadlineAt: null,
    currentQuestionId,
    questionFigureIds,
    profileId: parameters.profileId ?? null,
  };
}

/** S-134 — the current question alone, as the web card renders it. */
function examCurrentView(
  learner: DatabaseSync | null,
  evidence: DatabaseSync | null,
  sessionId: string | null,
): ExamCurrentView {
  const snapshot = examSnapshot(learner, evidence, sessionId);
  const empty: ExamCurrentView = {
    area: "exam.current",
    mode: "simulation",
    step: null,
    diagnosis: null,
    skill: null,
    examId: null,
    index: 0,
    total: 0,
    kind: null,
    statement: null,
    options: [],
    figureIds: [],
    page: null,
    sourceId: null,
    skillLabel: null,
    skillLabels: [],
    deadlineAt: null,
  };
  // A state file that names no stored session yet has nothing to inspect; the
  // server answers 200 with this empty payload so a fresh page opens quietly.
  if (!snapshot.sessionKnown) return empty;
  if (!snapshot.active || snapshot.examId === null) throw new ExamNotActiveError();

  const question =
    snapshot.currentQuestionId === null || evidence === null
      ? null
      : readQuestionById(evidence, snapshot.currentQuestionId);
  const figures = question === null || evidence === null ? [] : readQuestionFigures(evidence, question.questionId);
  const knowledge =
    snapshot.profileId === null || evidence === null || !hasTable(evidence, "exam_profiles")
      ? []
      : (readProfiles(evidence).find((profile) => profile.profileId === snapshot.profileId)?.knowledge ?? []);
  const sourceId = question === null || evidence === null ? null : bankSourceId(evidence, question.bankId);
  const pinned = question === null ? null : pinnedQuestionLine(question, figures, knowledge, sourceId !== null);

  return {
    area: "exam.current",
    mode: snapshot.mode,
    step: snapshot.step,
    diagnosis: snapshot.diagnosis,
    skill: snapshot.skill,
    examId: snapshot.examId,
    index: snapshot.index,
    total: snapshot.total,
    kind: question?.kind ?? null,
    statement: pinned?.statement ?? null,
    options: question?.options === undefined ? [] : [...question.options],
    figureIds: [...snapshot.questionFigureIds],
    page: pinned?.page ?? null,
    sourceId,
    skillLabel: snapshot.skill === null ? null : skillLabel(snapshot.skill, knowledge),
    skillLabels: pinned?.skillLabels ?? [],
    deadlineAt: snapshot.deadlineAt,
  };
}

/** S-194 — the source PDF a bank's questions can render a page from, when known. */
function bankSourceId(evidence: DatabaseSync, bankId: string): string | null {
  if (!hasTable(evidence, "question_banks")) return null;
  const row = evidence.prepare("SELECT notice_json FROM question_banks WHERE bank_id = ?").get(bankId) as
    | Row
    | undefined;
  const raw = row?.["notice_json"];
  if (raw === null || raw === undefined) return null;
  let notice: { sourceId?: unknown };
  try {
    notice = JSON.parse(String(raw)) as { sourceId?: unknown };
  } catch {
    return null;
  }
  const sourceId = notice.sourceId;
  if (typeof sourceId !== "string" || sourceId.trim() === "") return null;
  return evidence.prepare("SELECT 1 AS found FROM sources WHERE source_id = ?").get(sourceId) === undefined
    ? null
    : sourceId;
}

/** Same draw as `/exam`; a bank exam stores no explicit id list (S-118/S-125). */
function drawExamQuestionIds(parameters: ExamParameters, evidence: DatabaseSync | null): string[] {
  if (evidence === null) return [];
  const questions = readQuestions(evidence, parameters.bankId);
  const drawn = drawQuestions(questions, parameters.n, parameters.seed, {
    allowGenerated: parameters.allowGenerated,
    ...(parameters.skills === undefined ? {} : { skills: parameters.skills }),
    ...(parameters.kind === undefined ? {} : { kind: parameters.kind }),
  });
  // S-194 — the diagnostic draw drops the questions whose figure the bank
  // cannot present, so a garbled legacy statement never reaches the card.
  if (parameters.mode !== "diagnostic") return drawn;
  const byId = new Map(questions.map((question) => [question.questionId, question]));
  const candidates = drawn.flatMap((questionId): DiagnosticFigureQuestion[] => {
    const question = byId.get(questionId);
    if (question === undefined) return [];
    return [
      {
        questionId,
        statement: question.statement,
        figureIds: readQuestionFigures(evidence, questionId).map((figure) => figure.assetId),
        sourceAvailable: bankSourceId(evidence, question.bankId) !== null,
      },
    ];
  });
  return selectDiagnosticQuestions(candidates).kept.map((question) => question.questionId);
}

function existingQuestionIds(evidence: DatabaseSync, questionIds: readonly string[]): string[] {
  const statement = evidence.prepare("SELECT 1 AS found FROM questions WHERE question_id = ?");
  return questionIds.filter((questionId) => statement.get(questionId) !== undefined);
}

export const views: Record<string, ViewBuilder> = {
  "concursos.index": ({ databases, options, paths, timeZone }) =>
    concursosIndex(
      databases.evidence,
      databases.learner,
      (options.catalog ?? loadCatalogSet(paths.catalogDir)).targets,
      {
        ...(options.id === undefined ? {} : { selectedProfileId: options.id }),
        timeZone,
      },
    ) as unknown as View,
  "concursos.visao": ({ databases, options, paths }) =>
    concursosVisao(databases.evidence, options.id, { paths, learner: databases.learner }),
  "concursos.progresso": ({ databases, options, paths }) =>
    concursosProgresso(
      databases.evidence,
      databases.learner,
      (options.catalog ?? loadCatalogSet(paths.catalogDir)).targets,
      options.id,
    ),
  "concursos.edital-draft": ({ databases, options, paths }) =>
    concursosEditalDraft(databases.evidence, paths.dir, options.id),
  "concursos.estudar": ({ databases, options, paths }) =>
    concursosEstudar(
      databases.evidence,
      databases.learner,
      (options.catalog ?? loadCatalogSet(paths.catalogDir)).targets,
      options.id,
    ),
  "provas.perfis": ({ databases, paths, options, timeZone }) =>
    provasPerfisView(databases.evidence, {
      paths,
      learner: databases.learner,
      targets: (options.catalog ?? loadCatalogSet(paths.catalogDir)).targets,
      timeZone,
      ...(options.id === undefined ? {} : { selectedProfileId: options.id }),
    }),
  "provas.bancos": ({ databases, paths, options }) =>
    provasBancosView(databases.evidence, {
      paths,
      learner: databases.learner,
      ...(options.id === undefined ? {} : { selectedProfileId: options.id }),
    }),
  "provas.banco": ({ databases, harness, options, paths }) =>
    provasBancoView(
      databases.evidence,
      options.id,
      simulationState(databases.learner, databases.evidence, harness.sessionId).active,
      {
        paths,
        learner: databases.learner,
        ...(options.id === undefined ? {} : { selectedProfileId: options.id }),
      },
    ),
  "provas.simulados": ({ databases, options }) =>
    provasSimuladosView(databases.learner, databases.evidence, options.id),
  "provas.simulado": ({ databases, options }) =>
    provasSimuladoView(databases.learner, databases.evidence, options.id, options.id),
  "provas.desempenho": ({ databases, options }) =>
    provasDesempenhoView(
      summarizeProgress(readExamResults(databases.learner), recurrences(databases.learner)),
      databases.evidence,
      options.id,
    ),
  "exam.current": ({ databases, harness }) => examCurrentView(databases.learner, databases.evidence, harness.sessionId),
};
