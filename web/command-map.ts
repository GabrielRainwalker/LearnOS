/**
 * S-197 — the command map: every command and subcommand has a place in the web.
 *
 * The map is the contract the area specs (S-198…S-201) fill in. `status` says
 * whether the control exists today (`web`), whether a later spec owns it
 * (`planned`, with the owning spec) or whether it stays in the terminal because it is an
 * operator action (`terminalOnly`, with a pt-BR `reason`).
 *
 * `tests/web/command-map.test.ts` imports the extension with the S-189 Pi shim,
 * collects every registered command and every subcommand named by its usage
 * string, and fails when one is missing here. It also renders each area with
 * fixture views and checks that every `web` entry has a control carrying
 * `data-command` in that area.
 *
 * The browser cannot import this TypeScript module (the static server only
 * serves `web/public/`), so `web/public/app.js` keeps the small palette table.
 * `tests/web/palette.test.ts` keeps the two in agreement for the bare commands.
 */

/** One area of the side menu (`MENU` in `web/public/shell.js`). */
export type CommandArea =
  | "inicio"
  | "estudar"
  | "biblioteca"
  | "aprofundar"
  | "concursos"
  | "idiomas"
  | "percursos"
  | "revisoes"
  | "progresso"
  | "caderno"
  | "config";

/** Where a command lives in the web. */
export type CommandStatus = "web" | "planned" | "terminalOnly";

export interface CommandMapEntry {
  /** The registered command, without the leading slash (`"library"`). */
  command: string;
  /** The subcommand, or `""` for the command itself. */
  sub: string;
  /** The area that owns the control. */
  area: CommandArea;
  /** The Portuguese label of the control, as the learner reads it. */
  control: string;
  status: CommandStatus;
  /** The owning spec when `planned` (`"S-200"`), or why an operator command stays in the terminal (pt-BR). */
  reason?: string;
}

/** The learner-facing area names the palette and the map test use. */
export const AREA_LABELS: Readonly<Record<CommandArea, string>> = {
  inicio: "Início",
  estudar: "Estudar",
  biblioteca: "Biblioteca",
  aprofundar: "Aprofundar",
  concursos: "Concursos",
  idiomas: "Idiomas",
  percursos: "Percursos",
  revisoes: "Revisões",
  progresso: "Progresso",
  caderno: "Caderno",
  config: "Configurações",
};

/** The `data-command` value of an entry: `library import`, or just `library`. */
export function commandKey(entry: Pick<CommandMapEntry, "command" | "sub">): string {
  return entry.sub.length > 0 ? `${entry.command} ${entry.sub}` : entry.command;
}

/**
 * One entry per command and subcommand. The order follows the registration
 * order in `extensions/learning-os/index.ts`, then the lane registries.
 */
export const COMMAND_MAP: readonly CommandMapEntry[] = [
  // Root commands.
  { command: "study", sub: "", area: "biblioteca", control: "Estudar o capítulo", status: "web" },
  {
    command: "study-resume",
    sub: "",
    area: "estudar",
    control: "Retomar o exercício",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "close",
    sub: "",
    area: "estudar",
    control: "Fechar a fonte",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "status",
    sub: "",
    area: "estudar",
    control: "Ver o painel",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "contest",
    sub: "",
    area: "estudar",
    control: "Contestar a correção",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "contest-decide",
    sub: "",
    area: "estudar",
    control: "Decidir a contestação",
    status: "planned",
    reason: "S-200",
  },
  { command: "retrieve", sub: "", area: "revisoes", control: "Abrir a recuperação vencida", status: "web" },

  // Data lane.
  { command: "backup", sub: "", area: "config", control: "Fazer backup agora", status: "web" },
  {
    command: "backup",
    sub: "list",
    area: "config",
    control: "Listar backups",
    status: "planned",
    reason: "S-201",
  },
  {
    command: "backup",
    sub: "verify",
    area: "config",
    control: "Verificar backup",
    status: "planned",
    reason: "S-201",
  },
  { command: "backup", sub: "restore", area: "config", control: "Restaurar backup", status: "web" },
  { command: "profile", sub: "", area: "config", control: "Perfis de aprendiz", status: "web" },
  { command: "note", sub: "", area: "caderno", control: "Nova nota", status: "web" },
  { command: "note", sub: "edit", area: "caderno", control: "Editar a nota", status: "web" },
  { command: "note", sub: "delete", area: "caderno", control: "Apagar a nota", status: "web" },
  { command: "scan", sub: "", area: "caderno", control: "Digitalizar uma resposta", status: "web" },
  {
    command: "scan",
    sub: "confirm",
    area: "caderno",
    control: "Confirmar a transcrição",
    status: "planned",
    reason: "S-198",
  },
  {
    command: "scan",
    sub: "edit",
    area: "caderno",
    control: "Editar a transcrição",
    status: "planned",
    reason: "S-198",
  },
  {
    command: "scan",
    sub: "discard",
    area: "caderno",
    control: "Descartar a digitalização",
    status: "planned",
    reason: "S-198",
  },
  {
    command: "routine",
    sub: "",
    area: "config",
    control: "Rotina de estudo",
    status: "planned",
    reason: "S-201",
  },
  { command: "routine", sub: "set", area: "config", control: "Salvar o horário do dia", status: "web" },
  {
    command: "routine",
    sub: "clear",
    area: "config",
    control: "Limpar o horário do dia",
    status: "planned",
    reason: "S-201",
  },
  { command: "routine", sub: "exception", area: "config", control: "Adicionar exceção", status: "web" },
  { command: "hoje", sub: "", area: "inicio", control: "Plano de hoje", status: "web" },
  {
    command: "sync",
    sub: "",
    area: "config",
    control: "Dois computadores",
    status: "planned",
    reason: "S-201",
  },
  { command: "sync", sub: "export", area: "config", control: "Exportar agora", status: "web" },
  { command: "sync", sub: "import", area: "config", control: "Trazer do outro computador", status: "web" },
  {
    command: "sync",
    sub: "status",
    area: "config",
    control: "Estado do sync",
    status: "planned",
    reason: "S-201",
  },
  {
    command: "sync",
    sub: "conflict",
    area: "config",
    control: "Resolver o conflito",
    status: "planned",
    reason: "S-201",
  },
  {
    command: "remind",
    sub: "",
    area: "config",
    control: "Lembretes",
    status: "planned",
    reason: "S-201",
  },
  { command: "remind", sub: "ics", area: "config", control: "Baixar o calendário (.ics)", status: "web" },
  { command: "remind", sub: "auto", area: "config", control: "Atualizar o .ics sozinho", status: "web" },
  {
    command: "remind",
    sub: "status",
    area: "config",
    control: "Estado dos lembretes",
    status: "planned",
    reason: "S-201",
  },

  // Sources lane.
  {
    command: "figure",
    sub: "",
    area: "biblioteca",
    control: "Abrir a figura",
    status: "planned",
    reason: "S-198",
  },
  {
    command: "figure",
    sub: "approve",
    area: "biblioteca",
    control: "Usar como estímulo",
    status: "planned",
    reason: "S-198",
  },
  {
    command: "figure",
    sub: "revoke",
    area: "biblioteca",
    control: "Retirar o estímulo",
    status: "planned",
    reason: "S-198",
  },
  { command: "library", sub: "", area: "biblioteca", control: "Listar as fontes", status: "web" },
  {
    command: "library",
    sub: "import",
    area: "biblioteca",
    control: "Importar arquivo",
    status: "planned",
    reason: "S-198",
  },
  {
    command: "library",
    sub: "figures",
    area: "biblioteca",
    control: "Figuras da fonte",
    status: "planned",
    reason: "S-198",
  },
  {
    command: "library",
    sub: "classify",
    area: "biblioteca",
    control: "Classificar a fonte",
    status: "planned",
    reason: "S-198",
  },
  { command: "library", sub: "review", area: "biblioteca", control: "Revisar os itens", status: "web" },
  { command: "library", sub: "chapters", area: "biblioteca", control: "Dividir em capítulos", status: "web" },
  { command: "library", sub: "items", area: "biblioteca", control: "Gerar perguntas", status: "web" },
  {
    command: "library",
    sub: "reextract",
    area: "biblioteca",
    control: "Reprocessar o texto",
    status: "planned",
    reason: "S-198",
  },
  {
    command: "library",
    sub: "language",
    area: "biblioteca",
    control: "Idioma da fonte",
    status: "planned",
    reason: "S-198",
  },
  {
    command: "synthesize",
    sub: "",
    area: "aprofundar",
    control: "Gerar a síntese",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "approve-synthesis",
    sub: "",
    area: "aprofundar",
    control: "Abrir e aprovar a síntese",
    status: "web",
  },
  {
    command: "reject-synthesis",
    sub: "",
    area: "aprofundar",
    control: "Rejeitar a síntese",
    status: "planned",
    reason: "S-200",
  },
  { command: "coverage", sub: "", area: "biblioteca", control: "Ver a cobertura", status: "web" },
  { command: "deepen", sub: "", area: "aprofundar", control: "Comparar fontes", status: "web" },
  {
    command: "deepen",
    sub: "status",
    area: "aprofundar",
    control: "Estado da comparação",
    status: "planned",
    reason: "S-200",
  },
  { command: "deepen", sub: "practice", area: "aprofundar", control: "Praticar o que é novo", status: "web" },
  {
    command: "synthesis",
    sub: "",
    area: "aprofundar",
    control: "Ver a síntese",
    status: "planned",
    reason: "S-200",
  },
  { command: "video", sub: "", area: "idiomas", control: "Vídeos", status: "planned", reason: "S-200" },
  {
    command: "video",
    sub: "add",
    area: "idiomas",
    control: "Adicionar um vídeo",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "video",
    sub: "open",
    area: "idiomas",
    control: "Abrir o vídeo",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "bank",
    sub: "",
    area: "concursos",
    control: "Listar os bancos",
    status: "planned",
    reason: "S-199",
  },
  {
    command: "bank",
    sub: "import",
    area: "concursos",
    control: "Importar prova",
    status: "planned",
    reason: "S-199",
  },
  { command: "bank", sub: "build", area: "concursos", control: "Montar banco", status: "web" },
  { command: "bank", sub: "generate", area: "concursos", control: "Gerar questões parecidas", status: "web" },
  { command: "bank", sub: "show", area: "concursos", control: "Ver questões", status: "web" },
  { command: "bank", sub: "regions", area: "concursos", control: "Gerar recortes da prova", status: "web" },
  {
    command: "bank",
    sub: "remove",
    area: "concursos",
    control: "Remover banco",
    status: "planned",
    reason: "S-199",
  },
  {
    command: "concurso",
    sub: "",
    area: "concursos",
    control: "Listar os concursos",
    status: "planned",
    reason: "S-199",
  },
  {
    command: "concurso",
    sub: "list",
    area: "concursos",
    control: "Listar os concursos",
    status: "planned",
    reason: "S-199",
  },
  { command: "concurso", sub: "add", area: "concursos", control: "Adicionar concurso", status: "web" },
  {
    command: "concurso",
    sub: "from-edital",
    area: "concursos",
    control: "Aceitar objetos do edital",
    status: "web",
  },
  { command: "concurso", sub: "show", area: "concursos", control: "Edital do concurso", status: "web" },
  {
    command: "concurso",
    sub: "link",
    area: "concursos",
    control: "Ligar banco ao concurso",
    status: "planned",
    reason: "S-199",
  },
  {
    command: "concurso",
    sub: "study",
    area: "concursos",
    control: "Estudar objeto do edital",
    status: "planned",
    reason: "S-199",
  },
  { command: "concurso", sub: "rules", area: "concursos", control: "Regras do edital", status: "web" },
  {
    command: "sources",
    sub: "",
    area: "aprofundar",
    control: "Fontes do assunto",
    status: "planned",
    reason: "S-200",
  },
  { command: "sources", sub: "find", area: "aprofundar", control: "Procurar livros e artigos", status: "web" },
  {
    command: "sources",
    sub: "candidates",
    area: "aprofundar",
    control: "Candidatos a fonte",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "sources",
    sub: "list",
    area: "aprofundar",
    control: "Listar candidatos",
    status: "planned",
    reason: "S-200",
  },
  { command: "sources", sub: "approve", area: "aprofundar", control: "Aprovar a fonte", status: "web" },
  { command: "sources", sub: "reject", area: "aprofundar", control: "Recusar a fonte", status: "web" },
  {
    command: "listening",
    sub: "",
    area: "idiomas",
    control: "Escuta",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "listening",
    sub: "add",
    area: "idiomas",
    control: "Adicionar um trecho",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "listening",
    sub: "items",
    area: "idiomas",
    control: "Gerar itens",
    status: "planned",
    reason: "S-200",
  },

  // Course lane.
  {
    command: "next",
    sub: "",
    area: "percursos",
    control: "Próximo alvo",
    status: "planned",
    reason: "S-200",
  },

  // Adaptive lane.
  { command: "map", sub: "", area: "percursos", control: "Mapa de pré-requisitos", status: "web" },
  {
    command: "map",
    sub: "suggest",
    area: "percursos",
    control: "Sugerir relações",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "map",
    sub: "relations",
    area: "percursos",
    control: "Relações aprovadas",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "progress",
    sub: "",
    area: "progresso",
    control: "Visão geral",
    status: "planned",
    reason: "S-200",
  },
  { command: "remediate", sub: "", area: "estudar", control: "Abrir a remediação", status: "web" },
  {
    command: "usage",
    sub: "",
    area: "progresso",
    control: "Uso e custo",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "budget",
    sub: "",
    area: "config",
    control: "Orçamento",
    status: "planned",
    reason: "S-201",
  },
  { command: "budget", sub: "set", area: "config", control: "Salvar os limites", status: "web" },
  {
    command: "budget",
    sub: "reset",
    area: "config",
    control: "Restaurar o orçamento padrão",
    status: "terminalOnly",
    reason: "comando de operador: restaura os limites de orçamento no terminal.",
  },
  {
    command: "explore",
    sub: "",
    area: "aprofundar",
    control: "Conversa livre",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "explore",
    sub: "stop",
    area: "aprofundar",
    control: "Voltar ao tutor guiado",
    status: "planned",
    reason: "S-200",
  },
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
  {
    command: "rubric",
    sub: "",
    area: "progresso",
    control: "Rubrica da resposta",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "investigate",
    sub: "",
    area: "estudar",
    control: "Investigar",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "investigate",
    sub: "status",
    area: "estudar",
    control: "Estado da investigação",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "investigate",
    sub: "close",
    area: "estudar",
    control: "Encerrar a investigação",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "investigate",
    sub: "prediction",
    area: "estudar",
    control: "Primeira solução",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "portfolio",
    sub: "",
    area: "progresso",
    control: "Portfólio",
    status: "planned",
    reason: "S-200",
  },
  { command: "exam", sub: "", area: "concursos", control: "Iniciar simulado", status: "web" },
  { command: "exam", sub: "submit", area: "concursos", control: "Entregar simulado", status: "web" },
  { command: "exam", sub: "history", area: "concursos", control: "Histórico de simulados", status: "web" },
  { command: "exam", sub: "report", area: "concursos", control: "Relatório do simulado", status: "web" },
  { command: "exam", sub: "regrade", area: "concursos", control: "Corrigir simulado", status: "web" },
  { command: "exam", sub: "confirm", area: "estudar", control: "Confirmar o diagnóstico", status: "web" },
  { command: "exam", sub: "contest", area: "estudar", control: "Contestar o diagnóstico", status: "web" },
  { command: "exam", sub: "next", area: "estudar", control: "Próxima questão", status: "web" },
  {
    command: "exam",
    sub: "remediate",
    area: "concursos",
    control: "Reteste de remediação",
    status: "planned",
    reason: "S-200",
  },
  {
    command: "exam",
    sub: "retest",
    area: "concursos",
    control: "Reteste",
    status: "planned",
    reason: "S-200",
  },
];
