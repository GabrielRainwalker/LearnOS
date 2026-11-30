/**
 * S-129 — the copy check behind `/bank generate`, pure side.
 *
 * A generated question is discarded when it is too close to any reference
 * statement: either the five-word graphemes overlap enough (Jaccard ≥ 0.25) or
 * a long literal run (≥ 60 characters) is shared. Both checks run on a
 * normalized text (no accents, no punctuation, single spaces), so a reworded
 * copy with different punctuation still trips them.
 *
 * `src/ingestion` may import `src/core` and `src/state` only (AGENTS.md).
 */

const NGRAM = 5;
const JACCARD_THRESHOLD = 0.25;
const COMMON_SUBSTRING = 60;

/** True when the candidate copies a reference, by five-word overlap or a long shared run. */
export function tooSimilar(candidate: string, references: readonly string[]): boolean {
  const candidateText = normalize(candidate);
  if (candidateText === "") return false;

  const candidateGrams = ngrams(candidateText, NGRAM);
  for (const reference of references) {
    const referenceText = normalize(reference);
    if (referenceText === "") continue;

    if (hasCommonSubstring(candidateText, referenceText, COMMON_SUBSTRING)) return true;

    const referenceGrams = ngrams(referenceText, NGRAM);
    if (candidateGrams.size === 0 || referenceGrams.size === 0) continue;
    if (jaccard(candidateGrams, referenceGrams) >= JACCARD_THRESHOLD) return true;
  }
  return false;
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

function ngrams(text: string, size: number): Set<string> {
  const words = text === "" ? [] : text.split(" ");
  const grams = new Set<string>();
  for (let index = 0; index + size <= words.length; index += 1) {
    grams.add(words.slice(index, index + size).join(" "));
  }
  return grams;
}

function jaccard(left: ReadonlySet<string>, right: ReadonlySet<string>): number {
  const [small, large] = left.size <= right.size ? [left, right] : [right, left];
  let intersection = 0;
  for (const gram of small) {
    if (large.has(gram)) intersection += 1;
  }
  const union = left.size + right.size - intersection;
  return union === 0 ? 0 : intersection / union;
}

/**
 * Whether the two texts share a literal run of at least `minimum` characters.
 * Two rolling rows are enough; the scan stops the moment the threshold is hit.
 */
function hasCommonSubstring(left: string, right: string, minimum: number): boolean {
  if (left.length < minimum || right.length < minimum) return false;

  let previous = new Uint16Array(right.length + 1);
  let current = new Uint16Array(right.length + 1);
  for (let row = 1; row <= left.length; row += 1) {
    for (let column = 1; column <= right.length; column += 1) {
      if (left.charCodeAt(row - 1) === right.charCodeAt(column - 1)) {
        const length = (previous[column - 1] ?? 0) + 1;
        current[column] = length;
        if (length >= minimum) return true;
      } else {
        current[column] = 0;
      }
    }
    const swap = previous;
    previous = current;
    current = swap;
    current.fill(0);
  }
  return false;
}
