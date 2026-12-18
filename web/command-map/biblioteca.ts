/**
 * S-221 — the command map entries owned by the biblioteca area.
 */
import type { CommandMapEntry } from "../command-map.ts";

export const COMMAND_MAP: readonly CommandMapEntry[] = [
  { command: "study", sub: "", area: "biblioteca", control: "Estudar o capítulo", status: "web" },
  { command: "figure", sub: "", area: "biblioteca", control: "Abrir a figura", status: "web" },
  { command: "figure", sub: "approve", area: "biblioteca", control: "Usar como estímulo", status: "web" },
  { command: "figure", sub: "revoke", area: "biblioteca", control: "Retirar o estímulo", status: "web" },
  { command: "library", sub: "", area: "biblioteca", control: "Listar as fontes", status: "web" },
  { command: "library", sub: "import", area: "biblioteca", control: "Importar arquivo", status: "web" },
  { command: "library", sub: "figures", area: "biblioteca", control: "Figuras da fonte", status: "web" },
  { command: "library", sub: "classify", area: "biblioteca", control: "Classificar a fonte", status: "web" },
  { command: "library", sub: "review", area: "biblioteca", control: "Revisar os itens", status: "web" },
  // S-233 — `library chapters --prune` is the same subcommand: the material
  // page's ⋯ menu offers it as "Limpar seções de sumário e índice".
  { command: "library", sub: "chapters", area: "biblioteca", control: "Dividir em capítulos", status: "web" },
  { command: "library", sub: "items", area: "biblioteca", control: "Gerar perguntas", status: "web" },
  { command: "library", sub: "prepare", area: "biblioteca", control: "Preparar o livro", status: "web" },
  { command: "library", sub: "reextract", area: "biblioteca", control: "Reprocessar o texto", status: "web" },
  { command: "library", sub: "cover", area: "biblioteca", control: "Escolher a capa", status: "web" },
  { command: "coverage", sub: "", area: "biblioteca", control: "Ver a cobertura", status: "web" },
];
