/**
 * S-221 — the command map entries owned by the estudar area.
 */
import type { CommandMapEntry } from "../command-map.ts";

export const COMMAND_MAP: readonly CommandMapEntry[] = [
  {
    command: "study-resume",
    sub: "",
    area: "estudar",
    control: "Retomar o exercício",
    status: "terminalOnly",
    reason: "a retomada é automática ao abrir a área; o comando fica como atalho.",
  },
  {
    command: "close",
    sub: "",
    area: "estudar",
    control: "Fechar a fonte",
    status: "terminalOnly",
    reason: "a fonte fecha sozinha quando a tentativa começa; o comando fica como atalho.",
  },
  {
    command: "status",
    sub: "",
    area: "estudar",
    control: "Ver o painel",
    status: "terminalOnly",
    reason: "o painel já aparece na área Estudar; o comando só repete a linha de estado.",
  },
  { command: "contest", sub: "", area: "estudar", control: "Contestar a correção", status: "web" },
  {
    command: "contest-decide",
    sub: "",
    area: "estudar",
    control: "Decidir a contestação",
    status: "terminalOnly",
    reason: "decisão do host, não do aprendiz.",
  },
  { command: "remediate", sub: "", area: "estudar", control: "Abrir a remediação", status: "web" },
  { command: "exam", sub: "confirm", area: "estudar", control: "Confirmar o diagnóstico", status: "web" },
  { command: "exam", sub: "contest", area: "estudar", control: "Contestar o diagnóstico", status: "web" },
  { command: "exam", sub: "next", area: "estudar", control: "Próxima questão", status: "web" },
  {
    command: "retention",
    sub: "",
    area: "estudar",
    control: "Guardar para lembrar",
    status: "terminalOnly",
    reason: "o cartão do fim do capítulo confirma as escolhas; o comando fica como atalho.",
  },
  {
    command: "retention",
    sub: "decide",
    area: "estudar",
    control: "Guardar para lembrar",
    status: "terminalOnly",
    reason: "a confirmação acontece no cartão do fim do capítulo; o comando fica como atalho.",
  },
];
