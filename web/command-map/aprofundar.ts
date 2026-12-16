/**
 * S-221 — the command map entries owned by the aprofundar area.
 */
import type { CommandMapEntry } from "../command-map.ts";

export const COMMAND_MAP: readonly CommandMapEntry[] = [
  { command: "synthesize", sub: "", area: "aprofundar", control: "Gerar a síntese", status: "web" },
  { command: "approve-synthesis", sub: "", area: "aprofundar", control: "Abrir e aprovar a síntese", status: "web" },
  { command: "reject-synthesis", sub: "", area: "aprofundar", control: "Rejeitar a síntese", status: "web" },
  { command: "deepen", sub: "", area: "aprofundar", control: "Comparar fontes", status: "web" },
  { command: "deepen", sub: "status", area: "aprofundar", control: "Estado da comparação", status: "web" },
  { command: "deepen", sub: "practice", area: "aprofundar", control: "Praticar o que é novo", status: "web" },
  { command: "synthesis", sub: "", area: "aprofundar", control: "Ver a síntese", status: "web" },
  {
    command: "sources",
    sub: "",
    area: "aprofundar",
    control: "Fontes do assunto",
    status: "terminalOnly",
    reason: "sem argumentos só lista candidatos; os botões enviam candidates ou list.",
  },
  { command: "sources", sub: "find", area: "aprofundar", control: "Procurar livros e artigos", status: "web" },
  { command: "sources", sub: "candidates", area: "aprofundar", control: "Candidatos a fonte", status: "web" },
  { command: "sources", sub: "list", area: "aprofundar", control: "Listar candidatos", status: "web" },
  { command: "sources", sub: "approve", area: "aprofundar", control: "Aprovar a fonte", status: "web" },
  { command: "sources", sub: "reject", area: "aprofundar", control: "Recusar a fonte", status: "web" },
  { command: "explore", sub: "", area: "aprofundar", control: "Conversa livre", status: "web" },
  { command: "explore", sub: "stop", area: "aprofundar", control: "Voltar ao tutor guiado", status: "web" },
  { command: "investigate", sub: "", area: "aprofundar", control: "Investigar", status: "web" },
  { command: "investigate", sub: "status", area: "aprofundar", control: "Estado da investigação", status: "web" },
  { command: "investigate", sub: "close", area: "aprofundar", control: "Encerrar a investigação", status: "web" },
  { command: "investigate", sub: "prediction", area: "aprofundar", control: "Primeira solução", status: "web" },
];
