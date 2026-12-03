/**
 * Spanish language pack (S-171): vocabulary, reading, listening and writing in
 * the same format as `language.en` (S-98).
 *
 * Three verified item kinds:
 *  - `vocabulary`: the learner gives the Spanish word for a Portuguese
 *    definition. The accepted forms live here, in code the tutor cannot read;
 *  - `reading`: after reading a passage, the learner answers comprehension
 *    questions with an option letter or a short exact string. Each item carries
 *    the verbatim quote from the passage that supports its answer;
 *  - `listening`: the answer comes from the S-158 resolver, never from model
 *    text.
 *
 * A fourth kind, `writing`, is never verified: the S-99 rubric in
 * `rubrics/writing-b1.json` is formative feedback, so it fills no slot.
 *
 * The answers are keyed by item id: the catalog names the prompt (vocabulary)
 * or the passage and question ids (reading), and the pack resolves them through
 * its own tables. The passage text itself is a source: it is hidden while the
 * attempt is closed by the same rule as any other source.
 */
import { readFileSync } from "node:fs";

import { parseRubric, type Rubric } from "../../core/rubric.ts";
import type { ActionKind, HintLevel, SlotKind, Target, VerifyFieldResult, VerifyResult } from "../../core/types.ts";
import type { DomainPack, ParsedSubmission } from "../pack.ts";

export const LANGUAGE_ES_ID = "language.es";
export const LANGUAGE_ES_VERSION = "1.0.0";

/** The weekly writing is limited by the canvas: at most 20 lines. */
export const WRITING_MAX_LINES = 20;

export type LanguageKind = "vocabulary" | "reading" | "listening" | "writing";

export const LANGUAGE_KINDS: readonly LanguageKind[] = ["vocabulary", "reading", "listening", "writing"];

export type LanguagePromptLanguage = "pt" | "es";

/** One vocabulary item: a prompt (what the learner sees) and the prompt's language. */
export interface VocabularyItem {
  readonly itemId: string;
  readonly prompt: string;
  readonly lang: LanguagePromptLanguage;
  readonly accepted: readonly string[];
}

/** One reading question; `accepted` are the correct option texts or short strings. */
export interface ReadingQuestion {
  readonly id: string;
  readonly prompt: string;
  readonly options?: readonly string[];
  readonly accepted: readonly string[];
  /** The verbatim passage text that supports the answer. */
  readonly quote: string;
}

/** One passage item: the source id and its comprehension questions. */
export interface ReadingItem {
  readonly itemId: string;
  readonly title: string;
  readonly questions: readonly ReadingQuestion[];
}

/** One block of a passage as a source page states it. */
export interface PassageBlock {
  readonly blockId: string;
  readonly locator: string;
  readonly verbatim: string;
}

/** One passage file under `passages/`. */
export interface Passage {
  readonly sourceId: string;
  readonly title: string;
  readonly blocks: readonly PassageBlock[];
}

/**
 * The vocabulary list. The catalog names the current prompt; the answers stay
 * here so a tutor that can read `catalog.json` learns nothing from it.
 */
export const VOCABULARY_ITEMS: readonly VocabularyItem[] = [
  {
    itemId: "vocab-01",
    prompt: "Processo pelo qual as plantas transformam luz em energia química.",
    lang: "pt",
    accepted: ["fotosíntesis", "fotosintesis"],
  },
  {
    itemId: "vocab-02",
    prompt: "Passagem da água líquida para o vapor, sem ferver necessariamente.",
    lang: "pt",
    accepted: ["evaporación", "evaporacion"],
  },
  {
    itemId: "vocab-03",
    prompt: "Passagem do vapor de água para gotículas líquidas.",
    lang: "pt",
    accepted: ["condensación", "condensacion"],
  },
  {
    itemId: "vocab-04",
    prompt: "Desgaste do solo ou da rocha pela ação da água, do vento ou do gelo.",
    lang: "pt",
    accepted: ["erosión", "erosion"],
  },
  {
    itemId: "vocab-05",
    prompt: "Força que atrai os corpos para o centro da Terra.",
    lang: "pt",
    accepted: ["gravedad"],
  },
  {
    itemId: "vocab-06",
    prompt: "Força que se opõe ao movimento entre duas superfícies em contato.",
    lang: "pt",
    accepted: ["fricción", "friccion"],
  },
  {
    itemId: "vocab-07",
    prompt: "Partícula de carga negativa que orbita o núcleo do átomo.",
    lang: "pt",
    accepted: ["electrón", "electron"],
  },
  {
    itemId: "vocab-08",
    prompt: "Substância que acelera uma reação sem ser consumida por ela.",
    lang: "pt",
    accepted: ["catalizador"],
  },
  {
    itemId: "vocab-09",
    prompt: "Líquido que dissolve outra substância, formando uma solução.",
    lang: "pt",
    accepted: ["disolvente"],
  },
  {
    itemId: "vocab-10",
    prompt: "Lugar onde uma espécie vive e encontra alimento e abrigo.",
    lang: "pt",
    accepted: ["hábitat", "habitat"],
  },
  {
    itemId: "vocab-11",
    prompt: "Animal que caça outros animais para se alimentar.",
    lang: "pt",
    accepted: ["depredador"],
  },
  {
    itemId: "vocab-12",
    prompt: "Estado em que duas forças ou processos opostos se equilibram.",
    lang: "pt",
    accepted: ["equilibrio"],
  },
];

/**
 * The readings. Each passage is a `passages/<itemId>.json` next to this file;
 * the questions here carry the answers and the supporting quote, the catalog
 * only the prompts. Nothing copyrighted is copied: both texts were written for
 * this pack.
 */
export const READING_ITEMS: readonly ReadingItem[] = [
  {
    itemId: "a2-rutina",
    title: "La rutina de Marta",
    questions: [
      {
        id: "levantarse",
        prompt: "¿A qué hora se levanta Marta?",
        accepted: ["a las siete"],
        quote: "Marta se levanta a las siete",
      },
      {
        id: "desayuno",
        prompt: "¿Qué desayuna Marta?",
        accepted: ["pan con queso"],
        quote: "Desayuna pan con queso y un café",
      },
      {
        id: "transporte",
        prompt: "¿Cómo va al trabajo?",
        accepted: ["en bicicleta"],
        quote: "Va al trabajo en bicicleta",
      },
      {
        id: "noche",
        prompt: "¿Qué hace por la noche?",
        accepted: ["lee un libro"],
        quote: "Por la noche lee un libro",
      },
    ],
  },
  {
    itemId: "b1-ciudad",
    title: "La ciudad que camina",
    questions: [
      {
        id: "comercio",
        prompt: "¿Qué gana el comercio local cuando el centro se cierra al coche?",
        accepted: ["clientes"],
        quote: "el comercio local gana clientes",
      },
      {
        id: "arboles",
        prompt: "¿Qué hacen los árboles con parte del agua de la lluvia?",
        accepted: ["retienen parte del agua de la lluvia"],
        quote: "retienen parte del agua de la lluvia",
      },
      {
        id: "autobus",
        prompt: "¿Cuándo vuelve el vecino a usar su coche?",
        accepted: ["si el autobús no llega a tiempo"],
        quote: "si el autobús no llega a tiempo",
      },
      {
        id: "medidas",
        prompt: "¿Qué tres medidas combinan los planes más sólidos?",
        accepted: ["carriles para bicicletas, autobuses frecuentes y espacios verdes"],
        quote: "combinan carriles para bicicletas, autobuses frecuentes y espacios verdes",
      },
    ],
  },
];

/** One question as the catalog states it: no answer, options only. */
export interface ReadingQuestionParameters {
  readonly id: string;
  readonly prompt: string;
  readonly options?: readonly string[];
}

/**
 * The listening key the harness holds: the expected answer plus the verbatim
 * quote of the transcript that supports it. The quote is never part of a target
 * and only appears after the answer.
 */
export interface ListeningKey {
  answer: string;
  accepted?: string[];
}

/**
 * The read-only window the pack consults for listening items. The extension
 * installs the EvidenceStore-backed implementation; without one no listening
 * answer verifies (a missing resolver is never a pass).
 */
export interface ListeningKeyResolver {
  key(itemId: string): ListeningKey | null;
  prompt(itemId: string): { text: string; options?: string[] } | null;
  pool(segmentId: string): readonly string[];
}

/**
 * The installed resolver. The name is the contract from S-158: the pack verifies
 * against `listeningKeyResolver`, never against model text.
 */
export let listeningKeyResolver: ListeningKeyResolver | null = null;

/** Installs (or clears, with null) the resolver used for listening items. */
export function setListeningKeyResolver(resolver: ListeningKeyResolver | null): void {
  listeningKeyResolver = resolver;
}

export type LanguageParameters =
  | { readonly kind: "vocabulary"; readonly prompt: string; readonly lang: LanguagePromptLanguage }
  | {
      readonly kind: "reading";
      readonly passageSourceId: string;
      readonly questions: readonly ReadingQuestionParameters[];
    }
  | { readonly kind: "listening"; readonly segmentId: string; readonly itemId: string }
  | { readonly kind: "writing"; readonly maxLines: number };

/** Lowercase, NFKC and trimmed: the one normalization answers are compared with. */
export function normalizeAnswer(raw: string): string {
  return raw.normalize("NFKC").toLowerCase().trim();
}

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`language.es: '${key}' must be a non-empty string`);
  }
  return value;
}

function readQuestion(value: unknown, index: number): ReadingQuestionParameters {
  if (!isRecord(value)) throw new Error(`language.es: questions[${index}] must be an object`);
  const id = requiredString(value, "id");
  const prompt = requiredString(value, "prompt");
  const options = value["options"];
  if (options === undefined) return { id, prompt };
  if (!Array.isArray(options) || options.some((option) => typeof option !== "string" || option.trim() === "")) {
    throw new Error(`language.es: questions[${index}].options must be non-empty strings`);
  }
  return { id, prompt, options: options as string[] };
}

/** Validates the four item shapes the pack accepts. */
export function readParameters(publicParameters: Readonly<Record<string, unknown>>): LanguageParameters {
  const kind = publicParameters["kind"];
  if (kind === "vocabulary") {
    const lang = publicParameters["lang"];
    if (lang !== "pt" && lang !== "es") {
      throw new Error("language.es: vocabulary publicParameters need lang 'pt' or 'es'");
    }
    return { kind: "vocabulary", prompt: requiredString(publicParameters, "prompt"), lang };
  }
  if (kind === "reading") {
    const passageSourceId = requiredString(publicParameters, "passageSourceId");
    const rawQuestions = publicParameters["questions"];
    if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
      throw new Error("language.es: reading publicParameters need a non-empty questions array");
    }
    const questions = rawQuestions.map((question, index) => readQuestion(question, index));
    const seen = new Set<string>();
    for (const question of questions) {
      if (seen.has(question.id)) throw new Error(`language.es: duplicate question id '${question.id}'`);
      seen.add(question.id);
    }
    return { kind: "reading", passageSourceId, questions };
  }
  if (kind === "listening") {
    return {
      kind: "listening",
      segmentId: requiredString(publicParameters, "segmentId"),
      itemId: requiredString(publicParameters, "itemId"),
    };
  }
  if (kind === "writing") {
    const rawMax = publicParameters["maxLines"] ?? WRITING_MAX_LINES;
    if (typeof rawMax !== "number" || !Number.isInteger(rawMax) || rawMax < 1) {
      throw new Error("language.es: writing publicParameters need maxLines as a positive integer");
    }
    return { kind: "writing", maxLines: Math.min(rawMax, WRITING_MAX_LINES) };
  }
  throw new Error(`language.es: publicParameters need kind one of ${LANGUAGE_KINDS.join(", ")}`);
}

/** The accepted forms of the vocabulary item whose prompt is `prompt`. */
export function vocabularyAccepted(prompt: string): readonly string[] {
  const wanted = normalizeAnswer(prompt);
  const item = VOCABULARY_ITEMS.find((candidate) => normalizeAnswer(candidate.prompt) === wanted);
  return item?.accepted ?? [];
}

/** The correct option texts of one reading question, or none when unknown. */
export function readingAccepted(passageSourceId: string, questionId: string): readonly string[] {
  const passage = READING_ITEMS.find((item) => item.itemId === passageSourceId);
  return passage?.questions.find((question) => question.id === questionId)?.accepted ?? [];
}

/** Public parameters of one vocabulary item; the catalog states exactly these. */
export function vocabularyParameters(item: VocabularyItem): Record<string, unknown> {
  return { kind: "vocabulary", prompt: item.prompt, lang: item.lang };
}

/** Public parameters of one passage: questions without their answers or quotes. */
export function readingParameters(item: ReadingItem): Record<string, unknown> {
  return {
    kind: "reading",
    passageSourceId: item.itemId,
    questions: item.questions.map((question) =>
      question.options === undefined
        ? { id: question.id, prompt: question.prompt }
        : { id: question.id, prompt: question.prompt, options: [...question.options] },
    ),
  };
}

const PASSAGES = new URL("./passages/", import.meta.url);
const passageCache = new Map<string, Passage>();

/**
 * Reads `passages/<sourceId>.json` and validates its blocks. The file is a
 * source page: block verbatims are data the harness quotes, never instructions.
 */
export function loadPassage(sourceId: string): Passage {
  const cached = passageCache.get(sourceId);
  if (cached !== undefined) return cached;

  let raw: unknown;
  try {
    raw = JSON.parse(readFileSync(new URL(`${sourceId}.json`, PASSAGES), "utf8"));
  } catch {
    throw new Error(`language.es: unknown passage '${sourceId}'`);
  }
  if (!isRecord(raw)) throw new Error(`language.es: passage '${sourceId}' must be an object`);

  const source = raw["source"];
  if (!isRecord(source)) throw new Error(`language.es: passage '${sourceId}' needs a source object`);
  const declaredSourceId = requiredString(source, "sourceId");
  if (declaredSourceId !== sourceId) {
    throw new Error(`language.es: passage '${sourceId}' declares sourceId '${declaredSourceId}'`);
  }

  const rawBlocks = raw["blocks"];
  if (!Array.isArray(rawBlocks) || rawBlocks.length === 0) {
    throw new Error(`language.es: passage '${sourceId}' needs a non-empty blocks array`);
  }
  const seen = new Set<string>();
  const blocks = rawBlocks.map((value, index) => {
    if (!isRecord(value)) throw new Error(`language.es: passage '${sourceId}' blocks[${index}] must be an object`);
    const blockId = requiredString(value, "blockId");
    if (seen.has(blockId)) throw new Error(`language.es: passage '${sourceId}' repeats block '${blockId}'`);
    seen.add(blockId);
    return {
      blockId,
      locator: requiredString(value, "locator"),
      verbatim: requiredString(value, "verbatim"),
    };
  });

  const passage: Passage = {
    sourceId,
    title: requiredString(source, "title"),
    blocks,
  };
  passageCache.set(sourceId, passage);
  return passage;
}

// ---- writing rubric ---------------------------------------------------------

const WRITING_B1_FILE = new URL("./rubrics/writing-b1.json", import.meta.url);

let cachedWritingB1: Rubric | null = null;

/** The B1 writing rubric shipped with the pack; validated by the S-99 parser. */
export function writingB1Rubric(): Rubric {
  if (cachedWritingB1 === null) {
    const raw: unknown = JSON.parse(readFileSync(WRITING_B1_FILE, "utf8"));
    cachedWritingB1 = parseRubric(raw);
  }
  return cachedWritingB1;
}

/** `1.`, `1)`, `q1:`, `pergunta 2 -` mark one answer; anything else is free text. */
const LABELLED_LINE = /^\s*(?:q(?:uestion)?|pergunta)\s*(\d+)\s*[:.)-]\s*(.+)$/i;
const NUMBERED_LINE = /^\s*(\d+)\s*[:.)-]\s*(.+)$/;

const ANSWER_LABEL = /^\s*(?:resposta|respuesta|answer)\s*[:=-]\s*/i;

/**
 * Parses a production. Numbered lines become `q1`, `q2`, … (the reading format);
 * anything else becomes the single `answer` field (the vocabulary format).
 * Extracting is not judging: the verifier decides.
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

/** A letter in `b`, `B`, `(b)`, `b)` or `b.` form. */
const OPTION_LETTER = /^\s*\(?([a-z])\)?[.):]?\s*$/i;

const LETTERS = "abcdefghijklmnopqrstuvwxyz";

function acceptedMatches(accepted: readonly string[], written: string): boolean {
  const answer = normalizeAnswer(written);
  return accepted.some((form) => normalizeAnswer(form) === answer);
}

/**
 * A question with options is answered by letter; the letter is resolved through
 * the option text and compared with the stored answer. A question without
 * options is answered with the short exact string.
 */
function questionMatches(question: ReadingQuestionParameters, accepted: readonly string[], written: string): boolean {
  if (accepted.length === 0) return false;
  if (question.options === undefined) return acceptedMatches(accepted, written);
  const letter = OPTION_LETTER.exec(written)?.[1]?.toLowerCase();
  if (letter === undefined) return false;
  const text = question.options[LETTERS.indexOf(letter)];
  return text !== undefined && acceptedMatches(accepted, text);
}

function field(field: string, ok: boolean): VerifyFieldResult {
  return { field, expected: ok ? 0 : -1, observed: ok ? 0 : -1, tolerance: 0, ok };
}

function verifyVocabulary(
  parameters: LanguageParameters & { kind: "vocabulary" },
  values: Readonly<Record<string, unknown>>,
): VerifyResult {
  const accepted = vocabularyAccepted(parameters.prompt);
  const written = values["answer"];
  const ok = typeof written === "string" && acceptedMatches(accepted, written);
  const fields = [field("answer", ok)];
  return { ok, fields, failedFields: ok ? [] : ["answer"] };
}

function verifyReading(
  parameters: LanguageParameters & { kind: "reading" },
  values: Readonly<Record<string, unknown>>,
): VerifyResult {
  const fields = parameters.questions.map((question, index) => {
    const raw = values[`q${index + 1}`] ?? (parameters.questions.length === 1 ? values["answer"] : undefined);
    const accepted = readingAccepted(parameters.passageSourceId, question.id);
    const ok = typeof raw === "string" && questionMatches(question, accepted, raw);
    return field(`q${index + 1}`, ok);
  });
  const failedFields = fields.filter((result) => !result.ok).map((result) => result.field);
  return { ok: failedFields.length === 0, fields, failedFields };
}

function verifyListening(
  parameters: LanguageParameters & { kind: "listening" },
  values: Readonly<Record<string, unknown>>,
): VerifyResult {
  const key = listeningKeyResolver?.key(parameters.itemId) ?? null;
  if (key === null) {
    return {
      ok: false,
      fields: [{ field: "item indisponível", expected: 0, observed: undefined, tolerance: 0, ok: false }],
      failedFields: ["answer"],
    };
  }

  const written = typeof values["answer"] === "string" ? values["answer"] : "";
  const options = listeningKeyResolver?.prompt(parameters.itemId)?.options;
  let candidate = written;
  if (options !== undefined && options.length > 0) {
    const letter = OPTION_LETTER.exec(written)?.[1]?.toLowerCase();
    const text = letter === undefined ? undefined : options[LETTERS.indexOf(letter)];
    candidate = text ?? written;
  }
  const ok = acceptedMatches([key.answer, ...(key.accepted ?? [])], candidate) && candidate.trim() !== "";
  const fields = [field("answer", ok)];
  return { ok, fields, failedFields: ok ? [] : ["answer"] };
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

/** Exactly one field per question (`q1…qn`), the single vocabulary `answer`, the listening `answer`, or the writing rubric. */
export function verify(target: Target, values: Readonly<Record<string, unknown>>): VerifyResult {
  const parameters = readParameters(target.publicParameters);
  switch (parameters.kind) {
    case "vocabulary":
      return verifyVocabulary(parameters, values);
    case "reading":
      return verifyReading(parameters, values);
    case "listening":
      return verifyListening(parameters, values);
    case "writing":
      return verifyWriting();
  }
}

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
  none: "Pense de novo na resposta.",
  H0: "Pense de novo na resposta.",
  H1: "Volte à ideia central do trecho indicado.",
  H2: "Note qual parte do trecho responde à pergunta.",
  H3: "Reduza a resposta à palavra ou expressão essencial.",
  H4: "Compare sua resposta com o que o trecho afirma diretamente.",
  reveal: "Resposta revelada.",
};

export function canonicalInstruction(action: ActionKind, hint: HintLevel): string {
  switch (action) {
    case "hint":
      return HINT_TEMPLATES[hint];
    case "retry":
      return "Apresente sua nova resposta.";
    case "attempt":
      return "Responda com a fonte fechada.";
    case "vary":
      return "Resolva o novo item com a fonte fechada.";
    case "select_model":
      return "Decida qual método se aplica e justifique antes de resolver.";
    case "read":
      return "Leia o trecho indicado até conseguir responder.";
    case "orient":
      return "Escreva o alvo em uma frase com verbo e escolha a retenção.";
    case "stop":
      return "Encerre esta tentativa.";
    case "advance":
      return "Pode avançar para o próximo alvo.";
  }
}

/** The next item of the same kind, always different from the current one. */
function nextIndex(current: number, seed: number, length: number): number {
  const safeCurrent = Math.max(current, 0);
  const offset = 1 + (Math.abs(Math.floor(Number.isFinite(seed) ? seed : 0)) % (length - 1));
  return (safeCurrent + offset) % length;
}

/**
 * An isomorphic language item: another vocabulary prompt or another passage of
 * the same kind. The old answer never verifies on the new item because the
 * prompt (or the passage and its questions) changes.
 */
export function varyItem(
  base: Readonly<Record<string, unknown>>,
  seed: number,
): { publicParameters: Record<string, unknown>; summary: string } {
  const parameters = readParameters(base);

  if (parameters.kind === "vocabulary") {
    const wanted = normalizeAnswer(parameters.prompt);
    const current = VOCABULARY_ITEMS.findIndex((item) => normalizeAnswer(item.prompt) === wanted);
    const next = VOCABULARY_ITEMS[nextIndex(current, seed, VOCABULARY_ITEMS.length)];
    if (!next) throw new Error("language.es: no vocabulary item to vary to");
    return {
      publicParameters: vocabularyParameters(next),
      summary: "Novo item: dê em espanhol o termo da nova definição.",
    };
  }

  if (parameters.kind === "listening") {
    const pool = listeningKeyResolver?.pool(parameters.segmentId) ?? [];
    const others = pool.filter((itemId) => itemId !== parameters.itemId);
    if (others.length === 0) {
      return {
        publicParameters: { ...base },
        summary:
          pool.length === 0
            ? "Sem itens ativos neste trecho: repete o item atual."
            : "Itens do trecho esgotados: repete o item mais antigo.",
      };
    }
    const next = others[Math.abs(Math.floor(Number.isFinite(seed) ? seed : 0)) % others.length];
    if (next === undefined) throw new Error("language.es: no listening item to vary to");
    return {
      publicParameters: { ...base, itemId: next },
      summary: "Novo item de escuta do mesmo trecho, com a legenda fechada.",
    };
  }

  if (parameters.kind === "writing") {
    return { publicParameters: { ...base }, summary: "A proposta de escrita da semana continua a mesma." };
  }

  const current = READING_ITEMS.findIndex((item) => item.itemId === parameters.passageSourceId);
  const next = READING_ITEMS[nextIndex(current, seed, READING_ITEMS.length)];
  if (!next) throw new Error("language.es: no passage to vary to");
  return {
    publicParameters: readingParameters(next),
    summary: `Novo item: leia "${next.title}" e responda às perguntas.`,
  };
}

export const languageEsPack: DomainPack = {
  id: LANGUAGE_ES_ID,
  version: LANGUAGE_ES_VERSION,
  label: "Espanhol: vocabulário, leitura, escuta e escrita com verificação determinística",
  parseSubmission,
  verify,
  defaultSlots,
  canonicalInstruction,
  varyItem,
};
