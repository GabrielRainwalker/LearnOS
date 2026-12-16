/**
 * S-221 — the command map entries owned by the config area.
 */
import type { CommandMapEntry } from "../command-map.ts";

export const COMMAND_MAP: readonly CommandMapEntry[] = [
  { command: "backup", sub: "", area: "config", control: "Fazer backup agora", status: "web" },
  { command: "backup", sub: "list", area: "config", control: "Listar backups", status: "web" },
  { command: "backup", sub: "verify", area: "config", control: "Verificar backup", status: "web" },
  { command: "backup", sub: "restore", area: "config", control: "Restaurar backup", status: "web" },
  { command: "profile", sub: "", area: "config", control: "Perfis de aprendiz", status: "web" },
  {
    command: "routine",
    sub: "",
    area: "config",
    control: "Rotina de estudo",
    status: "terminalOnly",
    reason: "sem argumentos só mostra o estado; a grade mostra a rotina.",
  },
  { command: "routine", sub: "set", area: "config", control: "Salvar o horário do dia", status: "web" },
  {
    command: "routine",
    sub: "clear",
    area: "config",
    control: "Limpar o horário do dia",
    status: "terminalOnly",
    reason: "a grade da rotina limpa o dia enviando /routine clear <dia>.",
  },
  { command: "routine", sub: "exception", area: "config", control: "Adicionar exceção", status: "web" },
  {
    command: "sync",
    sub: "",
    area: "config",
    control: "Dois computadores",
    status: "terminalOnly",
    reason: "sem argumentos só mostra a ajuda; as ações estão nos botões da seção",
  },
  { command: "sync", sub: "export", area: "config", control: "Exportar agora", status: "web" },
  { command: "sync", sub: "import", area: "config", control: "Trazer do outro computador", status: "web" },
  { command: "sync", sub: "status", area: "config", control: "Estado do sync", status: "web" },
  { command: "budget", sub: "", area: "config", control: "Orçamento", status: "web" },
  { command: "budget", sub: "set", area: "config", control: "Salvar os limites", status: "web" },
  {
    command: "budget",
    sub: "reset",
    area: "config",
    control: "Restaurar o orçamento padrão",
    status: "terminalOnly",
    reason: "comando de operador: restaura os limites de orçamento no terminal.",
  },
];
