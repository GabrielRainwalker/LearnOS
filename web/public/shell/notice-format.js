/**
 * S-236 — the pure parser for learner notices.
 *
 * The extension writes notices with `ACTION_MARK` and `DETAIL_MARK`. A notice
 * with neither mark comes back untouched, so notices written before the marks
 * existed still show as plain text.
 */

export const ACTION_MARK = "\u21b3 ";
export const DETAIL_MARK = "\u22ef ";

/**
 * S-241 — a client-raised failure keeps its plain sentence and moves the raw
 * error to the detail line that `parseNotice` renders under "Detalhes técnicos".
 */
export function clientErrorNotice(sentence, error) {
  const text = typeof sentence === "string" ? sentence : String(sentence ?? "");
  const detail = typeof error === "string" ? error : String(error ?? "");
  const trimmed = detail.trim();
  return trimmed.length === 0 ? text : `${text}\n${DETAIL_MARK}${trimmed}`;
}

/**
 * Splits a notice into its sentence, action lines and technical detail lines.
 * Lines that start with the action mark split on the first ": " into label and
 * command; lines that start with the detail mark become detail strings.
 */
export function parseNotice(message) {
  const raw = typeof message === "string" ? message : String(message ?? "");
  const lines = raw.split(/\r?\n/u);
  const textLines = [];
  const actions = [];
  const details = [];
  for (const line of lines) {
    if (line.startsWith(ACTION_MARK)) {
      const body = line.slice(ACTION_MARK.length);
      const separator = body.indexOf(": ");
      if (separator === -1) actions.push({ label: body, command: "" });
      else {
        actions.push({
          label: body.slice(0, separator),
          command: body.slice(separator + 2),
        });
      }
      continue;
    }
    if (line.startsWith(DETAIL_MARK)) {
      details.push(line.slice(DETAIL_MARK.length));
      continue;
    }
    textLines.push(line);
  }
  if (actions.length === 0 && details.length === 0) return { text: raw, actions: [], details: [] };
  return { text: textLines.join("\n"), actions, details };
}
