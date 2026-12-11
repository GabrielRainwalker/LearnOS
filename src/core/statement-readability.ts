/**
 * S-196 — when a question is a picture, not prose.
 *
 * Legacy exam banks keep only the extracted text. A visual question (a concrete
 * poem, a graph, a table the extractor could not read) arrives as noise such as
 * "b a p b o a a w …", or ends with the legacy marker
 * "figuras/tabelas: ver prova original". Those questions are shown as a crop of
 * the page they came from; the extracted text is only a searchable appendix.
 *
 * Everything here is pure and works on a single string: no PDF, no store, no
 * model. The two rules of the spec are counted, not guessed:
 *
 *  - a run of twelve or more one-letter tokens, the shape of a concrete poem
 *    flattened by the extractor;
 *  - fewer than 60 % dictionary-like words, the shape of any other unreadable
 *    extraction.
 *
 * Numbers, formulas and common one-letter Portuguese words (`a`, `e`, `o`, `é`)
 * still count as readable text, so an ordinary statement with a formula is not
 * mistaken for a picture.
 */

/** The threshold the spec names: 12 one-letter tokens already mean noise. */
export const ONE_LETTER_TOKEN_LIMIT = 12;

/** Below this share of dictionary-like words the text is unreadable. */
export const DICTIONARY_WORD_SHARE = 0.6;

/** The legacy extraction marker: "figuras/tabelas: ver prova original". */
const ORIGINAL_PAGE_MARKER = /figuras?\s*\/\s*tabelas?\s*:\s*ver prova original/iu;

/** One-letter words that are real prose in pt-BR; they count as dictionary-like. */
const SINGLE_LETTER_WORDS: ReadonlySet<string> = new Set(["a", "e", "o", "é", "à", "á", "ó", "ú", "í"]);

export interface StatementReadability {
  /** True when the text can stand on its own as prose. */
  readable: boolean;
  /** Tokens made of exactly one letter. */
  oneLetterTokens: number;
  /** Longest uninterrupted run of one-letter tokens. */
  oneLetterRun: number;
  /** Dictionary-like words divided by all words (0 when there are no words). */
  dictionaryShare: number;
  /** The legacy marker that names the original page. */
  hasOriginalPageMarker: boolean;
  /** The extractor said the question depends on a figure. */
  needsFigure: boolean;
  /** The question should be presented as a crop of its source page. */
  visual: boolean;
}

export interface StatementReadabilityOptions {
  needsFigure?: boolean;
}

/**
 * Measures one extracted statement. `visual` is true when the extractor marked
 * the question, when the legacy marker is present, or when the text itself is
 * unreadable. All three reasons are reported separately, so a caller can tell
 * the learner why a crop replaced the text.
 */
export function statementReadability(
  statement: string,
  options: StatementReadabilityOptions = {},
): StatementReadability {
  const text = typeof statement === "string" ? statement : "";
  const tokens = text.split(/\s+/u).filter((token) => token.length > 0);
  const words = tokens.filter((token) => /\p{L}/u.test(token));
  const oneLetterTokens = tokens.filter((token) => isOneLetterToken(token)).length;
  const oneLetterRun = longestOneLetterRun(tokens);
  const dictionaryShare = words.length === 0 ? 0 : countDictionaryWords(words) / words.length;
  const readable = oneLetterRun < ONE_LETTER_TOKEN_LIMIT && dictionaryShare >= DICTIONARY_WORD_SHARE;
  const needsFigure = options.needsFigure === true;
  const hasOriginalPageMarker = ORIGINAL_PAGE_MARKER.test(text);

  return {
    readable,
    oneLetterTokens,
    oneLetterRun,
    dictionaryShare,
    hasOriginalPageMarker,
    needsFigure,
    visual: needsFigure || hasOriginalPageMarker || !readable,
  };
}

/** True when the extraction is noise: a concrete poem or another broken text layer. */
export function isUnreadableStatement(statement: string): boolean {
  return !statementReadability(statement).readable;
}

/** True when the question should be shown as a crop of its source page. */
export function isVisualStatement(statement: string, needsFigure = false): boolean {
  return statementReadability(statement, { needsFigure }).visual;
}

function isOneLetterToken(token: string): boolean {
  const letters = [...token].filter((char) => /\p{L}/u.test(char));
  return letters.length === 1 && !/\p{N}/u.test(token);
}

function longestOneLetterRun(tokens: readonly string[]): number {
  let longest = 0;
  let current = 0;
  for (const token of tokens) {
    if (isOneLetterToken(token)) {
      current += 1;
      longest = Math.max(longest, current);
      continue;
    }
    current = 0;
  }
  return longest;
}

function countDictionaryWords(words: readonly string[]): number {
  let count = 0;
  for (const word of words) {
    if (isDictionaryWord(word)) count += 1;
  }
  return count;
}

/**
 * A word is dictionary-like when it has at least two letters, carries a digit
 * (a formula or a measurement) or is a real one-letter Portuguese word. A lone
 * poem letter (`b`, `p`, `w`) is not a word.
 */
function isDictionaryWord(word: string): boolean {
  const letters = [...word].filter((char) => /\p{L}/u.test(char));
  if (letters.length >= 2) return true;
  if (/\p{N}/u.test(word)) return true;
  return letters.length === 1 && SINGLE_LETTER_WORDS.has(letters[0]?.toLocaleLowerCase("pt-BR") ?? "");
}
