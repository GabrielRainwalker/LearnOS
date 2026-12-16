/**
 * S-221 — the command map entries owned by the inicio area.
 */
import type { CommandMapEntry } from "../command-map.ts";

export const COMMAND_MAP: readonly CommandMapEntry[] = [
  { command: "hoje", sub: "", area: "inicio", control: "Plano de hoje", status: "web" },
];
