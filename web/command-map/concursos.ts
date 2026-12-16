/**
 * S-221 — the command map entries owned by the concursos area.
 */
import type { CommandMapEntry } from "../command-map.ts";

export const COMMAND_MAP: readonly CommandMapEntry[] = [
  { command: "bank", sub: "", area: "concursos", control: "Listar os bancos", status: "web" },
  { command: "bank", sub: "import", area: "concursos", control: "Importar prova", status: "web" },
  { command: "bank", sub: "build", area: "concursos", control: "Montar banco", status: "web" },
  { command: "bank", sub: "generate", area: "concursos", control: "Gerar questões parecidas", status: "web" },
  { command: "bank", sub: "show", area: "concursos", control: "Ver questões", status: "web" },
  { command: "bank", sub: "regions", area: "concursos", control: "Gerar recortes da prova", status: "web" },
  { command: "bank", sub: "remove", area: "concursos", control: "Remover banco", status: "web" },
  {
    command: "concurso",
    sub: "",
    area: "concursos",
    control: "Listar os concursos",
    status: "terminalOnly",
    reason: "sem argumentos só mostra a ajuda; a barra de perfis lista os concursos.",
  },
  {
    command: "concurso",
    sub: "list",
    area: "concursos",
    control: "Listar os concursos",
    status: "terminalOnly",
    reason: "a lista já aparece na barra de Provas.",
  },
  { command: "concurso", sub: "add", area: "concursos", control: "Adicionar concurso", status: "web" },
  { command: "concurso", sub: "from-edital", area: "concursos", control: "Aceitar objetos do edital", status: "web" },
  { command: "concurso", sub: "show", area: "concursos", control: "Edital do concurso", status: "web" },
  {
    command: "concurso",
    sub: "link",
    area: "concursos",
    control: "Ligar banco ao concurso",
    status: "terminalOnly",
    reason: "o banco é ligado ao perfil na importação.",
  },
  { command: "concurso", sub: "study", area: "concursos", control: "Estudar objeto do edital", status: "web" },
  { command: "concurso", sub: "rules", area: "concursos", control: "Regras do edital", status: "web" },
  { command: "exam", sub: "", area: "concursos", control: "Iniciar simulado", status: "web" },
  { command: "exam", sub: "submit", area: "concursos", control: "Entregar simulado", status: "web" },
  { command: "exam", sub: "history", area: "concursos", control: "Histórico de simulados", status: "web" },
  { command: "exam", sub: "report", area: "concursos", control: "Relatório do simulado", status: "web" },
  { command: "exam", sub: "regrade", area: "concursos", control: "Corrigir simulado", status: "web" },
];
