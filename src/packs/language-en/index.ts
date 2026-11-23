/**
 * English language pack (S-98): vocabulary and reading, verified
 * deterministically.
 *
 * Two item kinds:
 *  - `vocabulary`: the learner gives the English word for a Portuguese
 *    definition. The accepted forms live here, in code the tutor cannot read;
 *  - `reading`: after reading a passage, the learner answers comprehension
 *    questions with an option letter or a short exact string.
 *
 * The answers are keyed by item id: the catalog names the prompt (vocabulary)
 * or the passage and question ids (reading), and the pack resolves them through
 * its own tables. `varyItem` cycles through the item list of the same kind, so
 * every item the harness can bind is one this verifier knows. The passage text
 * itself is a source: it is hidden while the attempt is closed by the same rule
 * as any other source.
 */
import type { ActionKind, HintLevel, SlotKind, Target, VerifyFieldResult, VerifyResult } from "../../core/types.ts";
import type { DomainPack, ParsedSubmission } from "../pack.ts";

export const LANGUAGE_EN_ID = "language.en";
export const LANGUAGE_EN_VERSION = "1.0.0";

export type LanguageKind = "vocabulary" | "reading";

export const LANGUAGE_KINDS: readonly LanguageKind[] = ["vocabulary", "reading"];

export type LanguagePromptLanguage = "pt" | "en";

/** One vocabulary item: a prompt (what the learner sees) and the prompt's language. */
export interface VocabularyItem {
  readonly itemId: string;
  readonly prompt: string;
  readonly lang: LanguagePromptLanguage;
}

/** One reading question; `accepted` are the correct option texts. */
export interface ReadingQuestion {
  readonly id: string;
  readonly prompt: string;
  readonly options?: readonly string[];
  readonly accepted: readonly string[];
}

/** One passage item: the source id and its comprehension questions. */
export interface ReadingItem {
  readonly itemId: string;
  readonly title: string;
  readonly questions: readonly ReadingQuestion[];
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
  },
  {
    itemId: "vocab-02",
    prompt: "Passagem da água líquida para o vapor, sem ferver necessariamente.",
    lang: "pt",
  },
  {
    itemId: "vocab-03",
    prompt: "Passagem do vapor de água para gotículas líquidas.",
    lang: "pt",
  },
  {
    itemId: "vocab-04",
    prompt: "Desgaste do solo ou da rocha pela ação da água, do vento ou do gelo.",
    lang: "pt",
  },
  {
    itemId: "vocab-05",
    prompt: "Força que atrai os corpos para o centro da Terra.",
    lang: "pt",
  },
  {
    itemId: "vocab-06",
    prompt: "Força que se opõe ao movimento entre duas superfícies em contato.",
    lang: "pt",
  },
  {
    itemId: "vocab-07",
    prompt: "Partícula de carga negativa que orbita o núcleo do átomo.",
    lang: "pt",
  },
  {
    itemId: "vocab-08",
    prompt: "Substância que acelera uma reação sem ser consumida por ela.",
    lang: "pt",
  },
  {
    itemId: "vocab-09",
    prompt: "Líquido que dissolve outra substância, formando uma solução.",
    lang: "pt",
  },
  {
    itemId: "vocab-10",
    prompt: "Lugar onde uma espécie vive e encontra alimento e abrigo.",
    lang: "pt",
  },
  {
    itemId: "vocab-11",
    prompt: "Animal que caça outros animais para se alimentar.",
    lang: "pt",
  },
  {
    itemId: "vocab-12",
    prompt: "Estado em que duas forças ou processos opostos se equilibram.",
    lang: "pt",
  },
];

/**
 * Accepted forms, keyed by item id. `publicParameters` names the prompt, never
 * the id: a derived target that copies a prompt still resolves through the same
 * table, and a prompt the pack does not know has no answer at all.
 */
const VOCABULARY_ANSWERS: Readonly<Record<string, readonly string[]>> = {
  "vocab-01": ["photosynthesis"],
  "vocab-02": ["evaporation"],
  "vocab-03": ["condensation"],
  "vocab-04": ["erosion"],
  "vocab-05": ["gravity"],
  "vocab-06": ["friction"],
  "vocab-07": ["electron"],
  "vocab-08": ["catalyst"],
  "vocab-09": ["solvent"],
  "vocab-10": ["habitat"],
  "vocab-11": ["predator"],
  "vocab-12": ["equilibrium"],
};

/**
 * The readings. Each passage is a `passages/<passageSourceId>/blocks.json`
 * next to this file; the questions here carry the answers, the catalog only
 * the prompts.
 */
export const READING_ITEMS: readonly ReadingItem[] = [
  {
    itemId: "tidal-energy",
    title: "Tidal energy",
    questions: [
      {
        id: "turbine-driver",
        prompt: "What turns the blades of a tidal turbine?",
        accepted: ["moving water", "water", "the current"],
      },
      {
        id: "current-frequency",
        prompt: "How often do the strongest currents arrive?",
        accepted: ["twice a day", "two times a day"],
      },
      {
        id: "tide-pull",
        prompt: "Which two bodies cause the tides?",
        accepted: ["the moon and the sun", "moon and sun", "the sun and the moon"],
      },
    ],
  },
  {
    itemId: "urban-trees",
    title: "Urban trees",
    questions: [
      {
        id: "street-materials",
        prompt: "What two materials store heat in city streets?",
        accepted: ["concrete and asphalt", "asphalt and concrete"],
      },
      {
        id: "roots-flooding",
        prompt: "How do tree roots reduce flooding after a storm?",
        accepted: [
          "they help rain soak into the ground",
          "help rain soak into the ground",
          "rain soaks into the ground",
        ],
      },
      {
        id: "planner-count",
        prompt: "What do planners count before choosing a species?",
        accepted: ["the shade it will give", "the shade in twenty years", "shade in twenty years"],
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

export type LanguageParameters =
  | { readonly kind: "vocabulary"; readonly prompt: string; readonly lang: LanguagePromptLanguage }
  | {
      readonly kind: "reading";
      readonly passageSourceId: string;
      readonly questions: readonly ReadingQuestionParameters[];
    };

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
    throw new Error(`language.en: publicParameters need '${key}' as a non-empty string`);
  }
  return value;
}

function readQuestion(value: unknown, index: number): ReadingQuestionParameters {
  if (!isRecord(value)) throw new Error(`language.en: questions[${index}] must be an object`);
  const id = requiredString(value, "id");
  const prompt = requiredString(value, "prompt");
  const options = value["options"];
  if (options === undefined) return { id, prompt };
  if (!Array.isArray(options) || options.some((option) => typeof option !== "string" || option.trim() === "")) {
    throw new Error(`language.en: questions[${index}].options must be non-empty strings`);
  }
  return { id, prompt, options: options as string[] };
}

/** Validates the two item shapes the pack accepts. */
export function readParameters(publicParameters: Readonly<Record<string, unknown>>): LanguageParameters {
  const kind = publicParameters["kind"];
  if (kind === "vocabulary") {
    const lang = publicParameters["lang"];
    if (lang !== "pt" && lang !== "en") {
      throw new Error("language.en: vocabulary publicParameters need lang 'pt' or 'en'");
    }
    return { kind: "vocabulary", prompt: requiredString(publicParameters, "prompt"), lang };
  }
  if (kind === "reading") {
    const passageSourceId = requiredString(publicParameters, "passageSourceId");
    const rawQuestions = publicParameters["questions"];
    if (!Array.isArray(rawQuestions) || rawQuestions.length === 0) {
      throw new Error("language.en: reading publicParameters need a non-empty questions array");
    }
    const questions = rawQuestions.map((question, index) => readQuestion(question, index));
    const seen = new Set<string>();
    for (const question of questions) {
      if (seen.has(question.id)) throw new Error(`language.en: duplicate question id '${question.id}'`);
      seen.add(question.id);
    }
    return { kind: "reading", passageSourceId, questions };
  }
  throw new Error(`language.en: publicParameters need kind one of ${LANGUAGE_KINDS.join(", ")}`);
}

/** The accepted forms of the vocabulary item whose prompt is `prompt`. */
export function vocabularyAccepted(prompt: string): readonly string[] {
  const wanted = normalizeAnswer(prompt);
  const item = VOCABULARY_ITEMS.find((candidate) => normalizeAnswer(candidate.prompt) === wanted);
  return item === undefined ? [] : (VOCABULARY_ANSWERS[item.itemId] ?? []);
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

/** Public parameters of one passage: questions without their answers. */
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

/** `1.`, `1)`, `q1:`, `question 2 -` mark one answer; anything else is free text. */
const LABELLED_LINE = /^\s*(?:q(?:uestion)?|pergunta)\s*(\d+)\s*[:.)-]\s*(.+)$/i;
const NUMBERED_LINE = /^\s*(\d+)\s*[:.)-]\s*(.+)$/;

const ANSWER_LABEL = /^\s*(?:resposta|answer)\s*[:=-]\s*/i;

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

/** Exactly one field per question (`q1…qn`) or the single vocabulary `answer`. */
export function verify(target: Target, values: Readonly<Record<string, unknown>>): VerifyResult {
  const parameters = readParameters(target.publicParameters);
  return parameters.kind === "vocabulary" ? verifyVocabulary(parameters, values) : verifyReading(parameters, values);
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
    if (!next) throw new Error("language.en: no vocabulary item to vary to");
    return {
      publicParameters: vocabularyParameters(next),
      summary: "Novo item: dê em inglês o termo da nova definição.",
    };
  }

  const current = READING_ITEMS.findIndex((item) => item.itemId === parameters.passageSourceId);
  const next = READING_ITEMS[nextIndex(current, seed, READING_ITEMS.length)];
  if (!next) throw new Error("language.en: no passage to vary to");
  return {
    publicParameters: readingParameters(next),
    summary: `Novo item: leia "${next.title}" e responda às perguntas.`,
  };
}

export const languageEnPack: DomainPack = {
  id: LANGUAGE_EN_ID,
  version: LANGUAGE_EN_VERSION,
  label: "Inglês: vocabulário e leitura com verificação determinística",
  parseSubmission,
  verify,
  defaultSlots,
  canonicalInstruction,
  varyItem,
};
