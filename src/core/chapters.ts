/**
 * S-198 — the one rule that decides which outline entries are not chapters to
 * study: front and back matter (contents, preface, index, answers…). Pure, so
 * the command, the tests and the checker in `web/public/ui-dialog.js` agree.
 *
 * The patterns are deliberately title-shaped, never a fuzzy match: a real
 * chapter called "Index cards" would still be offered to the learner.
 */
const FRONT_BACK_MATTER_PATTERNS = [
  /\bcontents?\b/iu,
  /\bsum[áa]rio\b/iu,
  /\bpref[áa]cio\b/iu,
  /\bpreface\b/iu,
  /\b[íi]ndice\b/iu,
  /\bindex\b/iu,
  /\bap[êe]ndice\b/iu,
  /\bappendix\b/iu,
  /\bto the teacher\b/iu,
  /\blist of\b/iu,
  /\bbibliografia\b/iu,
  /\breferences?\b/iu,
  /\banswers?\b/iu,
  /\brespostas?\b/iu,
  /\balfabeto\b/iu,
  /\balphabet\b/iu,
  /\bprefix(?:es|os)?\b/iu,
  /\bhints?\b/iu,
  /\bmiscel[âa]nea\b/iu,
  /\bmiscellaneous\b/iu,
];

/** True when an outline entry is front or back matter, not a chapter to study. */
export function isFrontOrBackMatter(title: string): boolean {
  const text = typeof title === "string" ? title : "";
  return FRONT_BACK_MATTER_PATTERNS.some((pattern) => pattern.test(text));
}
