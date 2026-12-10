/**
 * S-127 — the official answer key, parsed deterministically.
 *
 * A gabarito is data, never a model guess: every key in a bank built by
 * `/bank build` comes from this parser. It accepts the two shapes Poppler
 * produces for an answer key — one answer per line, or a two-column table —
 * because both carry the same `number → answer` pairs. The order in the file is
 * irrelevant: keys are placed by their printed number, so a missing number is
 * reported instead of shifting every key after it.
 *
 * `src/ingestion` may import `src/core` and `src/state` only (AGENTS.md).
 */

/** One objective question's official answer, or the notice that it was annulled. */
export type AnswerKey = string | "ANULADA";

export interface ParsedAnswerKey {
  keys: Map<number, AnswerKey>;
  problems: string[];
}

/**
 * A number followed by a letter or by ANULADA. Both `1 A` and the cells of a
 * two-column table (`1   C   6   A`) match; a number followed by any other word
 * (a year in a header, for instance) does not.
 */
const ANSWER_CELL = /(\d{1,3})\s*(?:[-–—.:)]\s*)?(ANULADA|[A-E])(?![A-Za-zÀ-ÿ])/giu;

/**
 * Reads the answers of objective questions numbered 1…`expectedCount`. The
 * returned map only contains numbers in that range; a gap, a duplicate or an
 * out-of-range number becomes a problem line. A duplicate keeps the first
 * occurrence, because reordering a table must never change a key silently.
 */
export function parseAnswerKey(text: string, expectedCount: number): ParsedAnswerKey {
  const keys = new Map<number, AnswerKey>();
  const problems: string[] = [];
  const seen = new Set<number>();

  // S-193 — a gabarito saved on Windows can carry CRLF; the pairs are the same.
  const normalized = text.replace(/\r\n?/gu, "\n");

  for (const match of normalized.matchAll(ANSWER_CELL)) {
    const numberText = match[1];
    const answerText = match[2];
    if (numberText === undefined || answerText === undefined) continue;

    const number = Number(numberText);
    if (number < 1 || number > expectedCount) {
      problems.push(`a questão ${number} está fora do intervalo 1…${expectedCount}`);
      continue;
    }
    if (seen.has(number)) {
      problems.push(`a questão ${number} aparece mais de uma vez; vale a primeira resposta`);
      continue;
    }
    seen.add(number);
    keys.set(number, answerText.toUpperCase());
  }

  if (keys.size === 0) problems.push("nenhuma resposta encontrada no gabarito");
  for (let number = 1; number <= expectedCount; number++) {
    if (!keys.has(number)) problems.push(`falta a resposta da questão ${number}`);
  }

  // A two-column table prints 1…N in row order (1, N/2+1, 2, …); callers get
  // the answers in question order regardless of the layout.
  const ordered = new Map([...keys.entries()].sort(([left], [right]) => left - right));
  return { keys: ordered, problems };
}
