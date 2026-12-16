/**
 * S-221 — the command map entries owned by the progresso area.
 */
import type { CommandMapEntry } from "../command-map.ts";

export const COMMAND_MAP: readonly CommandMapEntry[] = [
  { command: "progress", sub: "", area: "progresso", control: "Visão geral", status: "web" },
  { command: "usage", sub: "", area: "progresso", control: "Uso e custo", status: "web" },
  { command: "rubric", sub: "", area: "progresso", control: "Rubrica da resposta", status: "web" },
  { command: "portfolio", sub: "", area: "progresso", control: "Portfólio", status: "web" },
];
