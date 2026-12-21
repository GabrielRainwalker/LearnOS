/**
 * S-117 — the core (pre-lane) slash commands, in registration order.
 *
 * A spec that adds a core command appends one line here and touches no other
 * lane's expectations, so parallel specs never edit the same file.
 */
export const CORE_COMMANDS: readonly string[] = [
  "study",
  "study-resume",
  "close",
  "status",
  "contest",
  "contest-decide",
  "retrieve",
  "retention",
];
