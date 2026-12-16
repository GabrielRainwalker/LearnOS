/**
 * S-221 — the command map entries owned by the caderno area.
 */
import type { CommandMapEntry } from "../command-map.ts";

export const COMMAND_MAP: readonly CommandMapEntry[] = [
  { command: "note", sub: "", area: "caderno", control: "Nova nota", status: "web" },
  { command: "note", sub: "edit", area: "caderno", control: "Editar a nota", status: "web" },
  { command: "note", sub: "delete", area: "caderno", control: "Apagar a nota", status: "web" },
  { command: "scan", sub: "", area: "caderno", control: "Digitalizar uma resposta", status: "web" },
  { command: "scan", sub: "confirm", area: "caderno", control: "Confirmar a transcrição", status: "web" },
  { command: "scan", sub: "edit", area: "caderno", control: "Editar a transcrição", status: "web" },
  { command: "scan", sub: "discard", area: "caderno", control: "Descartar a digitalização", status: "web" },
];
