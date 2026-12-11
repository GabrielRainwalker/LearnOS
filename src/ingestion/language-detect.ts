/**
 * S-187 — the language of a source, from its own words.
 *
 * The library and the Idiomas area need to know in which language a text is
 * written, so an English "Leitura" never offers a Portuguese physics book. The
 * detector is deliberately small and explainable: it counts how many of the
 * tokens of a sample are common function words (stopwords) of Portuguese,
 * English or Spanish, and calls the language with the highest ratio. No model,
 * no dependency and no guessing beyond the three packs the canvas ships.
 *
 * A text with too few function words (a formula, a table, a list of names) has
 * no language: the caller keeps the previous value and the learner can edit it
 * in the Biblioteca.
 */

export type SourceLanguage = "pt" | "en" | "es";

export const SOURCE_LANGUAGES: readonly SourceLanguage[] = ["pt", "en", "es"];

/** Below this ratio even the best language is a guess. */
export const MIN_LANGUAGE_RATIO = 0.15;

const STOPWORDS: Readonly<Record<SourceLanguage, ReadonlySet<string>>> = {
  pt: new Set([
    "o",
    "a",
    "os",
    "as",
    "um",
    "uma",
    "uns",
    "umas",
    "de",
    "do",
    "da",
    "dos",
    "das",
    "em",
    "no",
    "na",
    "nos",
    "nas",
    "ao",
    "aos",
    "à",
    "às",
    "por",
    "para",
    "com",
    "sem",
    "que",
    "e",
    "é",
    "são",
    "foi",
    "foram",
    "ser",
    "está",
    "estão",
    "como",
    "se",
    "seu",
    "sua",
    "seus",
    "suas",
    "mais",
    "menos",
    "quando",
    "onde",
    "porque",
    "não",
    "sim",
    "também",
    "ou",
    "mas",
    "entre",
    "sobre",
    "pelo",
    "pela",
    "este",
    "esta",
    "isso",
    "esse",
    "essa",
  ]),
  en: new Set([
    "the",
    "a",
    "an",
    "and",
    "or",
    "but",
    "of",
    "to",
    "in",
    "on",
    "at",
    "for",
    "with",
    "from",
    "by",
    "as",
    "is",
    "are",
    "was",
    "were",
    "be",
    "been",
    "being",
    "it",
    "this",
    "that",
    "these",
    "those",
    "its",
    "his",
    "her",
    "their",
    "our",
    "your",
    "not",
    "no",
    "yes",
    "when",
    "where",
    "why",
    "how",
    "which",
    "who",
    "over",
    "under",
    "between",
    "about",
    "into",
    "than",
    "then",
    "there",
    "here",
    "also",
    "we",
    "they",
    "he",
    "she",
    "i",
    "you",
  ]),
  es: new Set([
    "el",
    "la",
    "los",
    "las",
    "un",
    "una",
    "unos",
    "unas",
    "de",
    "del",
    "en",
    "con",
    "sin",
    "por",
    "para",
    "que",
    "y",
    "es",
    "son",
    "era",
    "fueron",
    "ser",
    "está",
    "están",
    "como",
    "se",
    "su",
    "sus",
    "más",
    "menos",
    "cuando",
    "donde",
    "porque",
    "no",
    "sí",
    "también",
    "o",
    "pero",
    "entre",
    "sobre",
    "este",
    "esta",
    "esto",
    "ese",
    "esa",
    "al",
    "lo",
    "le",
    "les",
  ]),
};

/** Letters and digits only; accents stay so `más` is not read as Portuguese `mas`. */
export function languageTokens(text: string): string[] {
  if (typeof text !== "string" || text.length === 0) return [];
  return text
    .toLowerCase()
    .split(/[^\p{L}\p{N}]+/u)
    .filter((token) => token.length > 0);
}

/** The stopword ratio of each language for one sample. */
export function languageScores(text: string): Record<SourceLanguage, number> {
  const tokens = languageTokens(text);
  const scores: Record<SourceLanguage, number> = { pt: 0, en: 0, es: 0 };
  if (tokens.length === 0) return scores;
  for (const language of SOURCE_LANGUAGES) {
    const stopwords = STOPWORDS[language];
    let hits = 0;
    for (const token of tokens) {
      if (stopwords.has(token)) hits += 1;
    }
    scores[language] = hits / tokens.length;
  }
  return scores;
}

/**
 * The language of `text`, or `null` when no language stands out. A tie is not a
 * detection: a mixed or too-short sample must not overwrite a language the
 * learner already chose.
 */
export function detectLanguage(text: string): SourceLanguage | null {
  const scores = languageScores(text);
  const ranked = [...SOURCE_LANGUAGES].sort((left, right) => scores[right] - scores[left]);
  const best = ranked[0];
  const second = ranked[1];
  if (best === undefined || second === undefined) return null;
  if (scores[best] < MIN_LANGUAGE_RATIO) return null;
  if (scores[best] === scores[second]) return null;
  return best;
}

/**
 * A source's language from whatever text the import already has: the title plus
 * the first blocks. The sample cap keeps the detector linear on a whole book.
 */
export function detectSourceLanguage(title: string | undefined, blocks: readonly string[] = []): SourceLanguage | null {
  const sample = [title ?? "", ...blocks.slice(0, 8)].join(" ");
  return detectLanguage(sample);
}
