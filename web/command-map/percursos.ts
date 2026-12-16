/**
 * S-221 — the command map entries owned by the percursos area.
 */
import type { CommandMapEntry } from "../command-map.ts";

export const COMMAND_MAP: readonly CommandMapEntry[] = [
  { command: "next", sub: "", area: "percursos", control: "Próximo alvo", status: "web" },
  { command: "map", sub: "", area: "percursos", control: "Mapa de pré-requisitos", status: "web" },
  { command: "map", sub: "suggest", area: "percursos", control: "Sugerir relações", status: "web" },
  { command: "map", sub: "relations", area: "percursos", control: "Relações aprovadas", status: "web" },
  {
    command: "route",
    sub: "",
    area: "percursos",
    control: "Rota por fase",
    status: "terminalOnly",
    reason: "comando de operador: configura o roteamento de modelos no terminal.",
  },
  {
    command: "route",
    sub: "set",
    area: "percursos",
    control: "Definir a rota de uma fase",
    status: "terminalOnly",
    reason: "comando de operador: configura o roteamento de modelos no terminal.",
  },
  {
    command: "route",
    sub: "clear",
    area: "percursos",
    control: "Limpar a rota de uma fase",
    status: "terminalOnly",
    reason: "comando de operador: configura o roteamento de modelos no terminal.",
  },
];
