/**
 * S-138 — `reading.generic`: a deterministic verifier over harness-held keys
 * (ADR-016).
 *
 * Items generated from any book chapter are stored in the EvidenceStore, and
 * only their ids reach the catalog (`publicParameters.itemId`). The pack asks an
 * injected, read-only `ReadingResolver` for the key, for the prompt and for the
 * active pool of a chapter; nothing here reads SQLite, calls a model or exposes
 * a key to the tutor. A missing resolver or an unknown/retired item never
 * passes: the verification reports the item as unavailable.
 *
 * Item kinds: multiple choice (answer by letter or by the correct option text),
 * true/false, short exact answer (case- and accent-insensitive) and numeric with
 * tolerance (a comma decimal is accepted).
 *
 * Oracle: docs/specs/S-138.md and docs/decisions/ADR-016-pack-de-leitura.md.
 */
import { normalizeChoice } from "../../core/exam.ts";
import type { ActionKind, HintLevel, SlotKind, Target, VerifyFieldResult, VerifyResult } from "../../core/types.ts";
import { asNumber, type DomainPack, type ParsedSubmission, within } from "../pack.ts";

export const READING_ID = "reading.generic";
export const READING_VERSION = "1.0.0";

export type ReadingKind = "multiple_choice" | "true_false" | "short" | "numeric";

export const READING_KINDS: readonly ReadingKind[] = ["multiple_choice", "true_false", "short", "numeric"];

/** Item grouping, one target per category and chapter. Not a `SlotKind`. */
export type ReadingCategory = "reconhecer" | "aplicar" | "relacionar";

export const READING_CATEGORIES: readonly ReadingCategory[] = ["reconhecer", "aplicar", "relacionar"];

/**
 * The answer the verifier compares. `multiple_choice` and `short` use a string
 * (the correct option text and the exact answer), `true_false` a boolean and
 * `numeric` a number with an optional tolerance.
 */
export interface ReadingKey {
  kind: ReadingKind;
  answer: string | number | boolean;
  /** Other accepted forms, compared with the same normalization as `answer`. */
  accepted?: string[];
  /** Numeric answers only. */
  tolerance?: number;
}

/**
 * Everything the pack may ask about stored items. The extension injects the
 * store-backed implementation; a key for an unknown or retired item is null and
 * a retired item never appears in a pool.
 */
export interface ReadingResolver {
  key(itemId: string): ReadingKey | null;
  /** Active item ids of one chapter and category, in stable order. */
  pool(sourceId: string, chapterOrd: number, category: ReadingCategory): readonly string[];
  /** What the learner sees; never the key. */
  prompt(itemId: string): { text: string; options?: string[] } | null;
}

let activeResolver: ReadingResolver | null = null;

/** Installs (or clears, with null) the key resolver used by this pack. */
export function setReadingResolver(resolver: ReadingResolver | null): void {
  activeResolver = resolver;
}

/** One item's target parameters: the id is the only handle the catalog keeps. */
export interface ReadingParameters {
  readonly sourceId: string;
  readonly chapterOrd: number;
  readonly category: ReadingCategory;
  readonly itemId: string;
  readonly block?: ReadingBlockParameters;
}

/** S-244 — the reading block a bound target belongs to. */
export interface ReadingBlockParameters {
  readonly sourceId: string;
  readonly chapterOrd: number;
  readonly index: number;
  readonly startPage: number;
  readonly endPage: number;
  readonly itemIds: readonly string[];
  readonly readOnly: boolean;
}

function requiredString(record: Record<string, unknown>, key: string): string {
  const value = record[key];
  if (typeof value !== "string" || value.trim() === "") {
    throw new Error(`reading.generic: publicParameters need '${key}' as a non-empty string`);
  }
  return value;
}

function readBlock(raw: unknown): ReadingBlockParameters | undefined {
  if (raw === undefined || raw === null) return undefined;
  if (typeof raw !== "object" || Array.isArray(raw)) {
    throw new Error("reading.generic: publicParameters.block must be an object");
  }
  const record = raw as Record<string, unknown>;
  const sourceId = requiredString(record, "sourceId");
  const chapterOrd = record["chapterOrd"];
  const index = record["index"];
  const startPage = record["startPage"];
  const endPage = record["endPage"];
  if (typeof chapterOrd !== "number" || !Number.isInteger(chapterOrd) || chapterOrd < 1) {
    throw new Error("reading.generic: block.chapterOrd must be a positive integer");
  }
  if (typeof index !== "number" || !Number.isInteger(index) || index < 0) {
    throw new Error("reading.generic: block.index must be a non-negative integer");
  }
  if (
    typeof startPage !== "number" ||
    !Number.isInteger(startPage) ||
    startPage < 1 ||
    typeof endPage !== "number" ||
    !Number.isInteger(endPage) ||
    endPage < startPage
  ) {
    throw new Error("reading.generic: block needs a valid startPage/endPage range");
  }
  const itemIds = record["itemIds"];
  if (!Array.isArray(itemIds) || itemIds.some((id) => typeof id !== "string" || id.trim() === "")) {
    throw new Error("reading.generic: block.itemIds must be an array of non-empty strings");
  }
  const readOnly = record["readOnly"];
  if (typeof readOnly !== "boolean") {
    throw new Error("reading.generic: block.readOnly must be a boolean");
  }
  return {
    sourceId,
    chapterOrd,
    index,
    startPage,
    endPage,
    itemIds: [...(itemIds as string[])],
    readOnly,
  };
}

function isCategory(value: unknown): value is ReadingCategory {
  return typeof value === "string" && (READING_CATEGORIES as readonly string[]).includes(value);
}

/** Validates the target shape the overlays (S-139) write. */
export function readParameters(publicParameters: Readonly<Record<string, unknown>>): ReadingParameters {
  const sourceId = requiredString(publicParameters, "sourceId");
  const itemId = requiredString(publicParameters, "itemId");
  const chapterOrd = publicParameters["chapterOrd"];
  if (typeof chapterOrd !== "number" || !Number.isInteger(chapterOrd) || chapterOrd < 1) {
    throw new Error("reading.generic: publicParameters need chapterOrd as a positive integer");
  }
  const category = publicParameters["category"];
  if (!isCategory(category)) {
    throw new Error(`reading.generic: publicParameters need category one of ${READING_CATEGORIES.join(", ")}`);
  }
  const block = readBlock(publicParameters["block"]);
  return {
    sourceId,
    chapterOrd,
    category,
    itemId,
    ...(block === undefined ? {} : { block }),
  };
}

/**
 * Case- and accent-insensitive normalization for short answers and option texts:
 * NFKC, lowercase, diacritics removed, whitespace collapsed.
 */
export function normalizeReadingAnswer(raw: string): string {
  return raw.normalize("NFKC").toLowerCase().normalize("NFD").replace(/\p{M}/gu, "").trim().replace(/\s+/gu, " ");
}

const TRUE_FORMS: readonly string[] = ["v", "verdadeiro", "true"];
const FALSE_FORMS: readonly string[] = ["f", "falso", "false"];

/** `v/f`, `verdadeiro/falso`, `true/false`, also with a trailing dot. */
export function parseBooleanAnswer(raw: string): boolean | undefined {
  const normalized = normalizeReadingAnswer(raw).replace(/[.!]$/u, "");
  if (TRUE_FORMS.includes(normalized)) return true;
  if (FALSE_FORMS.includes(normalized)) return false;
  return undefined;
}

/**
 * Extracts every interpretation the verifier may need without judging: the
 * trimmed text, a number (comma decimal included), a true/false value and a
 * multiple-choice letter. `verify` picks the field its key names.
 */
export function parseSubmission(raw: string): ParsedSubmission {
  const answer = raw.trim();
  if (answer === "") return { production: raw, values: {}, formatError: "no answer found" };

  const values: Record<string, unknown> = { answer };
  const number = asNumber(answer);
  if (number !== undefined) values["number"] = number;
  const choice = normalizeChoice(answer, 26);
  if (choice !== null) values["choice"] = choice;
  const boolean = parseBooleanAnswer(answer);
  if (boolean !== undefined) values["boolean"] = boolean;
  return { production: raw, values, formatError: null };
}

function unavailable(): VerifyResult {
  return {
    ok: false,
    fields: [{ field: "item indisponível", expected: 0, observed: undefined, tolerance: 0, ok: false }],
    failedFields: ["item indisponível"],
  };
}

function field(ok: boolean): VerifyFieldResult {
  return { field: "answer", expected: ok ? 0 : -1, observed: ok ? 0 : -1, tolerance: 0, ok };
}

function acceptedForms(key: ReadingKey): string[] {
  const forms: string[] = [];
  if (typeof key.answer === "string") forms.push(key.answer);
  for (const form of key.accepted ?? []) forms.push(form);
  return forms.map(normalizeReadingAnswer).filter((form) => form !== "");
}

function verifyMultipleChoice(
  itemId: string,
  key: ReadingKey,
  values: Readonly<Record<string, unknown>>,
): VerifyResult {
  const written = typeof values["answer"] === "string" ? values["answer"] : "";
  const options = activeResolver?.prompt(itemId)?.options ?? [];
  const letter = normalizeChoice(written, options.length);
  const index = letter === null ? -1 : letter.charCodeAt(0) - "A".charCodeAt(0);
  const candidate = index >= 0 ? (options[index] ?? written) : written;
  const ok = acceptedForms(key).includes(normalizeReadingAnswer(candidate));
  return { ok, fields: [field(ok)], failedFields: ok ? [] : ["answer"] };
}

function verifyTrueFalse(key: ReadingKey, values: Readonly<Record<string, unknown>>): VerifyResult {
  const fromValues = values["boolean"];
  const observed =
    typeof fromValues === "boolean"
      ? fromValues
      : parseBooleanAnswer(typeof values["answer"] === "string" ? values["answer"] : "");
  const ok = typeof key.answer === "boolean" && observed === key.answer;
  return { ok, fields: [field(ok)], failedFields: ok ? [] : ["answer"] };
}

function verifyShort(key: ReadingKey, values: Readonly<Record<string, unknown>>): VerifyResult {
  const written = normalizeReadingAnswer(typeof values["answer"] === "string" ? values["answer"] : "");
  const ok = written !== "" && acceptedForms(key).includes(written);
  return { ok, fields: [field(ok)], failedFields: ok ? [] : ["answer"] };
}

function verifyNumeric(key: ReadingKey, values: Readonly<Record<string, unknown>>): VerifyResult {
  const expected = typeof key.answer === "number" ? key.answer : Number.NaN;
  const observed = asNumber(values["number"] ?? values["answer"]);
  const tolerance = typeof key.tolerance === "number" && key.tolerance >= 0 ? key.tolerance : 0;
  const ok = Number.isFinite(expected) && within(expected, observed, tolerance);
  return { ok, fields: [field(ok)], failedFields: ok ? [] : ["answer"] };
}

/**
 * Deterministic check against the injected key. A missing resolver, an unknown
 * item or a retired item (`key()` returns null) is reported as unavailable and
 * never passes, whatever the learner wrote.
 */
export function verify(target: Target, values: Readonly<Record<string, unknown>>): VerifyResult {
  const parameters = readParameters(target.publicParameters);
  const key = activeResolver?.key(parameters.itemId) ?? null;
  if (key === null) return unavailable();

  switch (key.kind) {
    case "multiple_choice":
      return verifyMultipleChoice(parameters.itemId, key, values);
    case "true_false":
      return verifyTrueFalse(key, values);
    case "short":
      return verifyShort(key, values);
    case "numeric":
      return verifyNumeric(key, values);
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
  none: "Pense de novo no que o capítulo afirma.",
  H0: "Pense de novo no que o capítulo afirma.",
  H1: "Volte ao trecho do capítulo que trata do item.",
  H2: "Localize a passagem que responde à pergunta.",
  H3: "Reduza a resposta ao termo ou número essencial.",
  H4: "Compare o que você escreveu com o que o trecho afirma diretamente.",
  reveal: "Resposta revelada.",
};

export function canonicalInstruction(
  action: ActionKind,
  hint: HintLevel,
  context?: Readonly<Record<string, unknown>> | Target,
): string {
  if (action === "read") {
    const block = blockFromContext(context);
    if (block !== undefined) return `Leia as páginas ${block.startPage} a ${block.endPage}.`;
  }
  switch (action) {
    case "hint":
      return HINT_TEMPLATES[hint];
    case "retry":
      return "Apresente sua nova resposta.";
    case "attempt":
      return "Responda com a fonte fechada.";
    case "vary":
      return "Resolva o novo item do capítulo com a fonte fechada.";
    case "select_model":
      return "Decida qual parte do capítulo responde e justifique antes de responder.";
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

function blockFromContext(
  context: Readonly<Record<string, unknown>> | Target | undefined,
): ReadingBlockParameters | undefined {
  if (context === undefined || context === null || typeof context !== "object") return undefined;
  const parameters =
    "publicParameters" in context
      ? ((context as Target).publicParameters as Readonly<Record<string, unknown>>)
      : (context as Readonly<Record<string, unknown>>);
  const raw = parameters["block"];
  if (raw === undefined || raw === null) return undefined;
  try {
    return readBlock(raw);
  } catch {
    return undefined;
  }
}

/**
 * The next active item of the same `(sourceId, chapterOrd, category)` pool, by
 * seed. S-184: the isomorph must have a different verified key from the item
 * just answered; an item with the same key is a repetition, not a new item.
 * When no such item exists, the summary says so (the tutor tells the learner
 * and the slot waits) instead of pretending the pool produced a new question.
 * The key never appears here.
 */
export function varyItem(
  base: Readonly<Record<string, unknown>>,
  seed: number,
): { publicParameters: Record<string, unknown>; summary: string } {
  const parameters = readParameters(base);
  const wholePool = activeResolver?.pool(parameters.sourceId, parameters.chapterOrd, parameters.category) ?? [];
  const allowed = parameters.block === undefined ? null : new Set(parameters.block.itemIds);
  const pool = allowed === null ? wholePool : wholePool.filter((itemId) => allowed.has(itemId));
  const baseKey = activeResolver?.key(parameters.itemId) ?? null;
  const baseSignature = baseKey === null ? null : keySignature(baseKey);
  const others = pool.filter((itemId) => {
    if (itemId === parameters.itemId) return false;
    if (baseSignature === null) return true;
    const key = activeResolver?.key(itemId) ?? null;
    return key !== null && keySignature(key) !== baseSignature;
  });
  const normalizedSeed = Math.abs(Math.floor(Number.isFinite(seed) ? seed : 0));

  if (others.length === 0) {
    const repeated = pool[0] ?? parameters.itemId;
    return {
      publicParameters: { ...base, itemId: repeated },
      summary:
        pool.length === 0
          ? "Sem itens ativos nesta categoria: repete o item atual."
          : baseSignature === null
            ? "Pool de itens esgotado: repete o item mais antigo do capítulo."
            : "Pool de itens esgotado: nenhum item novo tem chave diferente da atual; diga isso ao aprendiz e a recuperação fica aguardando.",
    };
  }

  const next = others[normalizedSeed % others.length];
  if (next === undefined) throw new Error("reading.generic: no reading item to vary to");
  return {
    publicParameters: { ...base, itemId: next },
    summary: `Novo item do capítulo ${parameters.chapterOrd} (${parameters.category}).`,
  };
}

/** S-184 — the identity of a verified answer, kind included. */
function keySignature(key: ReadingKey): string {
  if (typeof key.answer === "boolean") return `${key.kind}:${key.answer ? "true" : "false"}`;
  if (typeof key.answer === "number") return `${key.kind}:${String(key.answer)}`;
  return `${key.kind}:${normalizeReadingAnswer(key.answer)}`;
}

export const readingPack: DomainPack = {
  id: READING_ID,
  version: READING_VERSION,
  label: "Leitura: itens de um capítulo com verificação determinística",
  parseSubmission,
  verify,
  defaultSlots,
  canonicalInstruction,
  varyItem,
};
