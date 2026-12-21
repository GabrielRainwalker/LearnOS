/**
 * S-221 — the command map entries owned by the revisoes area.
 */
import type { CommandMapEntry } from "../command-map.ts";

export const COMMAND_MAP: readonly CommandMapEntry[] = [
  { command: "retrieve", sub: "", area: "revisoes", control: "Abrir a recuperação vencida", status: "web" },
  {
    command: "remind",
    sub: "",
    area: "revisoes",
    control: "Lembretes",
    status: "terminalOnly",
    reason: "sem argumentos só mostra o estado; a seção já mostra a linha de estado",
  },
  { command: "remind", sub: "ics", area: "revisoes", control: "Baixar o calendário (.ics)", status: "web" },
  { command: "remind", sub: "auto", area: "revisoes", control: "Atualizar sozinho a cada sessão", status: "web" },
  { command: "remind", sub: "status", area: "revisoes", control: "Estado dos lembretes", status: "web" },
  {
    command: "retention",
    sub: "tidy",
    area: "revisoes",
    control: "Não revisar mais",
    status: "terminalOnly",
    reason: "reorganização pontual das revisões antigas, disparada manualmente no terminal.",
  },
];
