/**
 * S-129 — the style of an imported question bank, pure side.
 *
 * The profile is what `/bank generate` imitates: the mix of formats, the number
 * of options, the median statement length and the skill distribution. The
 * analysis reads statements and options only; a key never reaches this module
 * (the evidence store does not return one).
 *
 * Format detection is heuristic on purpose: the reference may be a real exam,
 * so the module recognizes the direct question, the "avalie as afirmações"
 * family and the assertion-reason pair (I / PORQUE / II). A statement that
 * matches nothing is a direct question.
 *
 * `src/ingestion` may import `src/core` and `src/state` only (AGENTS.md).
 */

export type QuestionFormat = "direct" | "statements" | "assertion_reason";

export interface StyleQuestion {
  statement: string;
  options?: string[];
  skills: string[];
}

export interface StyleProfile {
  formats: Record<QuestionFormat, number>;
  optionsPerQuestion: 4 | 5;
  medianStatementWords: number;
  skills: Record<string, number>;
}

/**
 * The five alternatives of the assertion-reason format, in the order the
 * format uses. `/bank generate` writes them verbatim, so a generated question
 * never gets a free-form fifth option.
 */
export const ASSERTION_REASON_OPTIONS: readonly string[] = [
  "As asserções I e II são proposições verdadeiras, e a II é uma justificativa correta da I.",
  "As asserções I e II são proposições verdadeiras, mas a II não é uma justificativa correta da I.",
  "A asserção I é uma proposição verdadeira, e a II é uma proposição falsa.",
  "A asserção I é uma proposição falsa, e a II é uma proposição verdadeira.",
  "As asserções I e II são proposições falsas.",
];

/** One pass over the bank's questions: format mix, option count, length and skills. */
export function analyzeStyle(questions: readonly StyleQuestion[]): StyleProfile {
  const formats: Record<QuestionFormat, number> = { direct: 0, statements: 0, assertion_reason: 0 };
  const skills: Record<string, number> = {};
  const wordCounts: number[] = [];
  let fourOptions = 0;
  let fiveOptions = 0;

  for (const question of questions) {
    formats[detectFormat(question.statement, question.options)] += 1;
    wordCounts.push(countWords(question.statement));

    // A skill repeated in one question counts once: the distribution is by
    // question, not by mention.
    const unique = new Set(question.skills.map((skill) => skill.trim()).filter((skill) => skill !== ""));
    for (const skill of unique) skills[skill] = (skills[skill] ?? 0) + 1;

    if (question.options !== undefined) {
      if (question.options.length === 4) fourOptions += 1;
      else if (question.options.length === 5) fiveOptions += 1;
    }
  }

  return {
    formats,
    // Unknown and absent option counts fall back to the profile default (5).
    optionsPerQuestion: fourOptions > 0 && fourOptions > fiveOptions ? 4 : 5,
    medianStatementWords: median(wordCounts),
    skills,
  };
}

function detectFormat(statement: string, options: readonly string[] | undefined): QuestionFormat {
  const text = normalize(statement);
  const optionText = (options ?? []).map(normalize).join(" ");
  if (looksLikeAssertionReason(text, optionText)) return "assertion_reason";
  if (looksLikeStatements(text)) return "statements";
  return "direct";
}

/**
 * Assertion-reason is anchored on the word "asserção" plus one of its markers:
 * the PORQUE connector, the "relação proposta" wording, the fixed options or a
 * pair of roman propositions. A plain "avalie as asserções" without any of
 * these is left to the statements detector.
 */
function looksLikeAssertionReason(text: string, optionText: string): boolean {
  const mentionsAssertion = /asserc(ao|oes)/u.test(text) || /asserc(ao|oes)/u.test(optionText);
  if (!mentionsAssertion) {
    return /\bporque\b/u.test(text) && romanMarkerCount(text) >= 2;
  }
  return (
    /\bporque\b/u.test(text) ||
    /\brelacao proposta\b/u.test(text) ||
    /\bjustificativa correta\b/u.test(optionText) ||
    romanMarkerCount(text) >= 2
  );
}

const STATEMENT_PHRASES: readonly string[] = [
  "avalie as afirmacoes",
  "avalie as afirmativas",
  "avalie as assertivas",
  "julgue as afirmacoes",
  "julgue as afirmativas",
  "analise as afirmacoes",
  "analise as afirmativas",
  "analise as assertivas",
  "considere as afirmacoes",
  "classifique as afirmacoes",
  "sobre as afirmacoes",
];

function looksLikeStatements(text: string): boolean {
  if (STATEMENT_PHRASES.some((phrase) => text.includes(phrase))) return true;
  return romanMarkerCount(text) >= 2 && /(afirmac|afirmativ|assertiv)/u.test(text);
}

/** `I.`, `II)` and `III.` in a normalized statement. */
function romanMarkerCount(text: string): number {
  return text.match(/\b(?:i|ii|iii)[.)]/gu)?.length ?? 0;
}

function countWords(statement: string): number {
  const text = normalize(statement);
  return text === "" ? 0 : text.split(" ").length;
}

function median(values: readonly number[]): number {
  if (values.length === 0) return 0;
  const sorted = [...values].sort((left, right) => left - right);
  const middle = Math.floor(sorted.length / 2);
  if (sorted.length % 2 === 1) return sorted[middle] ?? 0;
  const before = sorted[middle - 1] ?? 0;
  const after = sorted[middle] ?? 0;
  return (before + after) / 2;
}

/** Lowercase, without accents and with punctuation collapsed to single spaces. */
function normalize(value: string): string {
  return value
    .normalize("NFKD")
    .replace(/\p{M}+/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]+/gu, " ")
    .trim();
}
