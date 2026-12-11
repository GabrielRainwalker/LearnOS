/**
 * S-159 — `language.pt`: interpretation of real texts, critical reading and the
 * weekly writing by rubric.
 *
 * Three item kinds:
 *  - `interpretation`: four questions about a real text plus one critical-reading
 *    question ("qual é a tese e qual argumento é mais fraco"). Every question is
 *    a `reading.generic` item (S-138), so the harness-held key decides; the pack
 *    never sees the answer and never grades by prose.
 *  - `critical_reading`: the same critical question alone, answered by option
 *    letter. It is multiple choice with a stored key and has no model grading.
 *  - `writing`: a text of up to 30 lines corrected by rubric (S-99). The model
 *    proposes the descriptor levels; `validateRubricResult` refuses anything the
 *    rubric does not authorize. A writing grade is formative feedback, never an
 *    attempt that fills a slot, and it never fills a reading slot.
 *
 * The text itself is a source: `visibilityForPhase` hides it while the learner
 * answers (invariant 3), and `verify` never reads it.
 *
 * The essay rule comes from the active concurso (S-152), installed by the
 * extension through `setEssayRuleResolver`. A confirmed rule that names the
 * edital's rubric makes the pack use that rubric; otherwise the weekly writing
 * uses the rubric shipped in `rubrics/writing-opinion.json`.
 */
import { readFileSync } from "node:fs";

import { parseRubric, type Rubric, type RubricResult, validateRubricResult } from "../../core/rubric.ts";
import type { ActionKind, HintLevel, SlotKind, Target, VerifyFieldResult, VerifyResult } from "../../core/types.ts";
import type { DomainPack, ParsedSubmission } from "../pack.ts";
import {
  parseSubmission as parseReadingSubmission,
  READING_ID,
  READING_VERSION,
  type ReadingCategory,
  readingPack,
} from "../reading/index.ts";

export const LANGUAGE_PT_ID = "language.pt";
export const LANGUAGE_PT_VERSION = "1.0.0";

/** The weekly writing is limited by the canvas: at most 30 lines. */
export const WRITING_MAX_LINES = 30;

/** Exactly four interpretation questions; the fifth question is the critical one. */
export const INTERPRETATION_QUESTION_COUNT = 4;

export type LanguagePtKind = "interpretation" | "critical_reading" | "writing";

export const LANGUAGE_PT_KINDS: readonly LanguagePtKind[] = ["interpretation", "critical_reading", "writing"];

/** The reading.generic text a language.pt question delegates to. */
interface ReadingTextRef {
  readonly sourceId: string;
  readonly chapterOrd: number;
  readonly category: ReadingCategory;
}

export interface InterpretationParameters extends ReadingTextRef {
  readonly kind: "interpretation";
  /** The four interpretation items, in the order the learner answers them. */
  readonly itemIds: readonly string[];
  /** The fifth question: the critical-reading item, answered by letter. */
  readonly criticalItemId: string;
}

export interface CriticalReadingParameters extends ReadingTextRef {
  readonly kind: "critical_reading";
  readonly itemId: string;
}

export interface WritingParameters {
  readonly kind: "writing";
  readonly maxLines: number;
}

export type LanguagePtParameters = InterpretationParameters | CriticalReadingParameters | WritingParameters;

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`language.pt: publicParameters need '${key}' as a non-empty string`);
  }
  return value;
}

function requiredCategory(value: unknown): ReadingCategory {
  if (value !== "reconhecer" && value !== "aplicar" && value !== "relacionar") {
    throw new Error("language.pt: publicParameters need category 'reconhecer', 'aplicar' or 'relacionar'");
  }
  return value;
}

function requiredChapter(value: unknown): number {
  if (typeof value !== "number" || !Number.isInteger(value) || value < 1) {
    throw new Error("language.pt: publicParameters need chapterOrd as a positive integer");
  }
  return value;
}

function readingRef(record: Record<string, unknown>): ReadingTextRef {
  return {
    sourceId: requiredString(record, "sourceId"),
    chapterOrd: requiredChapter(record["chapterOrd"]),
    category: requiredCategory(record["category"]),
  };
}

/** Validates the three item shapes the pack accepts. Never reads a key. */
export function readParameters(publicParameters: Readonly<Record<string, unknown>>): LanguagePtParameters {
  const kind = publicParameters["kind"];
  if (kind === "interpretation") {
    const ref = readingRef(publicParameters);
    const rawIds = publicParameters["itemIds"];
    if (!Array.isArray(rawIds) || rawIds.length !== INTERPRETATION_QUESTION_COUNT) {
      throw new Error(
        `language.pt: interpretation publicParameters need exactly ${INTERPRETATION_QUESTION_COUNT} itemIds`,
      );
    }
    const itemIds = rawIds.map((value, index) => {
      if (typeof value !== "string" || value.trim() === "") {
        throw new Error(`language.pt: interpretation itemIds[${index}] must be a non-empty string`);
      }
      return value;
    });
    const criticalItemId = requiredString(publicParameters, "criticalItemId");
    if (itemIds.includes(criticalItemId)) {
      throw new Error("language.pt: the critical item must be different from the interpretation items");
    }
    if (new Set(itemIds).size !== itemIds.length) {
      throw new Error("language.pt: interpretation itemIds must be unique");
    }
    return {
      kind: "interpretation",
      sourceId: ref.sourceId,
      chapterOrd: ref.chapterOrd,
      category: ref.category,
      itemIds,
      criticalItemId,
    };
  }
  if (kind === "critical_reading") {
    return {
      kind: "critical_reading",
      sourceId: requiredString(publicParameters, "sourceId"),
      chapterOrd: requiredChapter(publicParameters["chapterOrd"]),
      category: requiredCategory(publicParameters["category"]),
      itemId: requiredString(publicParameters, "itemId"),
    };
  }
  if (kind === "writing") {
    const rawMax = publicParameters["maxLines"] ?? WRITING_MAX_LINES;
    if (typeof rawMax !== "number" || !Number.isInteger(rawMax) || rawMax < 1) {
      throw new Error("language.pt: writing publicParameters need maxLines as a positive integer");
    }
    return { kind: "writing", maxLines: Math.min(rawMax, WRITING_MAX_LINES) };
  }
  throw new Error(`language.pt: publicParameters need kind one of ${LANGUAGE_PT_KINDS.join(", ")}`);
}

// ---- writing rubrics --------------------------------------------------------

const WRITING_OPINION_FILE = new URL("./rubrics/writing-opinion.json", import.meta.url);

let cachedWritingOpinion: Rubric | null = null;

/** The rubric shipped with the pack; read once, validated by the S-99 parser. */
export function writingOpinionRubric(): Rubric {
  if (cachedWritingOpinion === null) {
    const raw: unknown = JSON.parse(readFileSync(WRITING_OPINION_FILE, "utf8"));
    cachedWritingOpinion = parseRubric(raw);
  }
  return cachedWritingOpinion;
}

/**
 * S-152 — the active concurso's essay rule. `confirmed` is what the learner
 * confirmed; `rubric` is the edital's rubric (S-105) when the notice carries
 * one, null when it does not. The extension installs the resolver; a missing
 * resolver or an unconfirmed rule never selects an edital rubric.
 */
export interface EssayRule {
  readonly confirmed: boolean;
  readonly rubric: Rubric | null;
}

export interface EssayRuleResolver {
  activeEssayRule(): EssayRule | null;
}

export let essayRuleResolver: EssayRuleResolver | null = null;

/** Installs (or clears, with null) the resolver used to pick the essay rubric. */
export function setEssayRuleResolver(resolver: EssayRuleResolver | null): void {
  essayRuleResolver = resolver;
}

export interface RubricChoice {
  readonly rubric: Rubric;
  /** `edital` only for a confirmed concurso rule that names the notice rubric. */
  readonly source: "edital" | "pack";
}

/** The rubric the weekly writing uses: the edital's when a confirmed rule names it. */
export function writingRubric(): RubricChoice {
  const rule = essayRuleResolver?.activeEssayRule() ?? null;
  if (rule !== null && rule.confirmed && rule.rubric !== null) return { rubric: rule.rubric, source: "edital" };
  return { rubric: writingOpinionRubric(), source: "pack" };
}

/**
 * One writing grade, always formative. The levels come from the rubric in use
 * (the edital's or the pack's) and are validated by `validateRubricResult`; the
 * copy handed to the validator is marked non-official on purpose, because the
 * weekly writing is never an official grade even when the notice rubric is.
 */
export interface WritingGrade extends RubricResult {
  readonly rubricSource: "edital" | "pack";
  readonly formative: true;
  readonly note: string;
}

export const FORMATIVE_NOTE = "nota formativa, não oficial";

export function gradeWriting(raw: unknown): WritingGrade {
  const choice = writingRubric();
  const result = validateRubricResult({ ...choice.rubric, official: false }, raw);
  return { ...result, rubricSource: choice.source, formative: true, note: FORMATIVE_NOTE };
}

// ---- submission and verification -------------------------------------------

/** `1.`, `1)`, `q1:` or `pergunta 2 -` mark one answer; anything else is free text. */
const LABELLED_LINE = /^\s*(?:q(?:uestion)?|pergunta)\s*(\d+)\s*[:.)-]\s*(.+)$/i;
const NUMBERED_LINE = /^\s*(\d+)\s*[:.)-]\s*(.+)$/;
const ANSWER_LABEL = /^\s*(?:resposta|answer)\s*[:=-]\s*/i;

/**
 * Extracts the answers without judging: numbered lines become `q1…qn` (the
 * interpretation and critical formats), anything else becomes `answer` (the
 * writing format). A model score is not an answer and is never read.
 */
export function parseSubmission(raw: string): ParsedSubmission {
  const values: Record<string, unknown> = {};
  for (const line of raw.split(/\r?\n/)) {
    const match = LABELLED_LINE.exec(line) ?? NUMBERED_LINE.exec(line);
    if (!match) continue;
    const number = match[1];
    const text = match[2];
    if (number === undefined || text === undefined) continue;
    const key = `q${Number(number)}`;
    if (values[key] === undefined) values[key] = text.trim();
  }
  if (Object.keys(values).length > 0) return { production: raw, values, formatError: null };

  const answer = raw.replace(ANSWER_LABEL, "").trim();
  if (answer === "") return { production: raw, values: {}, formatError: "no answer found" };
  return { production: raw, values: { answer }, formatError: null };
}

function field(name: string, ok: boolean): VerifyFieldResult {
  return { field: name, expected: ok ? 0 : -1, observed: ok ? 0 : -1, tolerance: 0, ok };
}

/** A synthetic `reading.generic` target: the S-138 verifier reads only these parameters. */
function readingTarget(ref: ReadingTextRef, itemId: string): Target {
  return {
    targetId: `reading.generic:${ref.sourceId}:${ref.chapterOrd}:${itemId}`,
    statement: "Responder, com o texto fechado, à pergunta sobre o texto.",
    domainId: READING_ID,
    domainVersion: READING_VERSION,
    retention: "consultar",
    requiredSlots: [],
    hiddenCues: [],
    publicParameters: {
      sourceId: ref.sourceId,
      chapterOrd: ref.chapterOrd,
      category: ref.category,
      itemId,
    },
  };
}

/** One answer through the S-138 resolver; a missing item or key never passes. */
function verifyQuestion(ref: ReadingTextRef, itemId: string, written: unknown): boolean {
  if (typeof written !== "string" || written.trim() === "") return false;
  const parsed = parseReadingSubmission(written);
  if (parsed.formatError !== null) return false;
  return readingPack.verify(readingTarget(ref, itemId), parsed.values).ok;
}

function verifyInterpretation(
  parameters: InterpretationParameters,
  values: Readonly<Record<string, unknown>>,
): VerifyResult {
  const fields = parameters.itemIds.map((itemId, index) =>
    field(`q${index + 1}`, verifyQuestion(parameters, itemId, values[`q${index + 1}`])),
  );
  const criticalIndex = parameters.itemIds.length + 1;
  fields.push(
    field(`q${criticalIndex}`, verifyQuestion(parameters, parameters.criticalItemId, values[`q${criticalIndex}`])),
  );
  const failedFields = fields.filter((result) => !result.ok).map((result) => result.field);
  return { ok: failedFields.length === 0, fields, failedFields };
}

function verifyCriticalReading(
  parameters: CriticalReadingParameters,
  values: Readonly<Record<string, unknown>>,
): VerifyResult {
  const written = values["answer"] ?? values["q1"];
  const ok = verifyQuestion(parameters, parameters.itemId, written);
  return { ok, fields: [field("answer", ok)], failedFields: ok ? [] : ["answer"] };
}

/**
 * A writing target is never verified: the rubric grade is feedback, not a
 * verification, so `verify` reports the rubric as the field that did not pass.
 * This is what keeps a writing answer from ever filling a slot.
 */
function verifyWriting(): VerifyResult {
  return {
    ok: false,
    fields: [{ field: "rubrica", expected: -1, observed: -1, tolerance: 0, ok: false }],
    failedFields: ["rubrica"],
  };
}

/** Exactly one field per question (`q1…q5`), the single critical `answer`, or the writing rubric. */
export function verify(target: Target, values: Readonly<Record<string, unknown>>): VerifyResult {
  const parameters = readParameters(target.publicParameters);
  switch (parameters.kind) {
    case "interpretation":
      return verifyInterpretation(parameters, values);
    case "critical_reading":
      return verifyCriticalReading(parameters, values);
    case "writing":
      return verifyWriting();
  }
}

/** Core slot kinds only; the harness still assigns the slot by phase. */
export function defaultSlots(retention: Target["retention"]): readonly SlotKind[] {
  switch (retention) {
    case "descartar":
      return [];
    case "consultar":
      return ["closed_production"];
    case "fluente":
      return ["closed_production", "new_item_execution", "later_retrieval"];
  }
}

const HINT_TEMPLATES: Record<HintLevel, string> = {
  none: "Pense de novo no que o texto afirma.",
  H0: "Pense de novo no que o texto afirma.",
  H1: "Volte ao parágrafo que trata da pergunta.",
  H2: "Localize a passagem que responde à pergunta.",
  H3: "Reduza a resposta à ideia essencial do parágrafo.",
  H4: "Compare o que você escreveu com o que o texto afirma diretamente.",
  reveal: "Resposta revelada.",
};

export function canonicalInstruction(action: ActionKind, hint: HintLevel): string {
  switch (action) {
    case "hint":
      return HINT_TEMPLATES[hint];
    case "retry":
      return "Apresente sua nova resposta.";
    case "attempt":
      return "Responda com o texto fechado.";
    case "vary":
      return "Responda ao novo item do texto com a fonte fechada.";
    case "select_model":
      return "Decida qual parte do texto responde e justifique antes de responder.";
    case "read":
      return "Leia o parágrafo indicado até conseguir responder.";
    case "orient":
      return "Escreva o alvo em uma frase com verbo e escolha a retenção.";
    case "stop":
      return "Encerre esta tentativa.";
    case "advance":
      return "Pode avançar para o próximo alvo.";
  }
}

/**
 * The next active item of the same reading pool, by seed, through the S-138
 * resolver. The interpretation keeps its four questions and swaps only the
 * critical one; the week's writing keeps the same proposal.
 */
export function varyItem(
  base: Readonly<Record<string, unknown>>,
  seed: number,
): { publicParameters: Record<string, unknown>; summary: string } {
  const parameters = readParameters(base);

  if (parameters.kind === "writing") {
    return { publicParameters: { ...base }, summary: "A proposta de escrita da semana continua a mesma." };
  }

  const currentItemId = parameters.kind === "interpretation" ? parameters.criticalItemId : parameters.itemId;
  const varied = readingPack.varyItem(
    {
      sourceId: parameters.sourceId,
      chapterOrd: parameters.chapterOrd,
      category: parameters.category,
      itemId: currentItemId,
    },
    seed,
  );
  const nextId = String(varied.publicParameters["itemId"]);
  if (parameters.kind === "interpretation") {
    return {
      publicParameters: { ...base, criticalItemId: nextId },
      summary: "Novo item de leitura crítica do mesmo texto.",
    };
  }
  return { publicParameters: { ...base, itemId: nextId }, summary: "Novo item de leitura crítica do mesmo texto." };
}

export const languagePtPack: DomainPack = {
  id: LANGUAGE_PT_ID,
  version: LANGUAGE_PT_VERSION,
  label: "Português: interpretação de textos reais, leitura crítica e escrita por rubrica",
  parseSubmission,
  verify,
  defaultSlots,
  canonicalInstruction,
  varyItem,
};
