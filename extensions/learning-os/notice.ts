/**
 * S-236 — the one place that formats learner notices with an action or a
 * technical detail line. The web parser (`web/public/shell/notice-format.js`)
 * reads the same two marks; the terminal shows the lines as written.
 */

export const ACTION_MARK = "↳ ";
export const DETAIL_MARK = "⋯ ";

/** Joins the sentence and its extra lines with newlines. */
export function notice(text: string, ...extras: string[]): string {
  return [text, ...extras].join("\n");
}

/** An action line: the label the web shows as a button, and the command it sends. */
export function action(label: string, command: string): string {
  return `${ACTION_MARK}${label}: ${command}`;
}

/** A technical detail line: ids, paths and raw errors live here, never in the sentence. */
export function technical(text: string): string {
  return `${DETAIL_MARK}${text}`;
}

/** A missing-information notice with the usage synopsis under "Detalhes técnicos". */
export function usage(synopsis: string): string {
  return notice("Faltou uma informação para esse pedido.", technical(`Uso: ${synopsis}`));
}
