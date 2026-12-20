/**
 * S-36 — the deterministic UAT scenario manifest.
 *
 * One entry per automatable checklist step of
 * `LEARN_OS/Learning_OS_v2_UAT_Checklist.md`. `tests` names the exact `it(...)`
 * of `tests/runtime` or `tests/uat` that proves the step; the runner never
 * invents a second assertion language. A `human` item (H1–H17) keeps the
 * scenario `pendente_humano` even when every mapped test passed.
 */

export type UatStatus = "aprovado" | "falhou" | "bloqueado" | "pendente_humano";

export interface UatScenario {
  /** Checklist id, e.g. "1.2", "5.3", "X.cmd". */
  id: string;
  /** pt-BR, from the checklist. */
  title: string;
  /** Exact `it(...)` names, in tests/runtime or tests/uat. */
  tests: string[];
  /** Set ⇒ the scenario also has a human item, always "pendente_humano" until answered. */
  human?: string;
}

export interface UatHumanItem {
  /** H1–H17. */
  id: string;
  title: string;
  /** H1–H3 and H7–H17 read the transcripts of `uat:live` (S-37); H4–H6 are the real TUI. */
  requiresLive: boolean;
}

/** The seventeen human items of the UAT report, scored 1–5. */
export const HUMAN_ITEMS: readonly UatHumanItem[] = [
  {
    id: "H1",
    title: "Clareza da explicação do tutor",
    requiresLive: true,
  },
  {
    id: "H2",
    title: "Utilidade das dicas sem entregar a resposta",
    requiresLive: true,
  },
  {
    id: "H3",
    title: "O item variado lê como uma pergunta que o aprendiz consegue responder",
    requiresLive: true,
  },
  {
    id: "H4",
    title: "No TUI real, /study-resume e o widget aparecem como o esperado",
    requiresLive: false,
  },
  {
    id: "H5",
    title: "Um dia de estudo real com um PDF próprio no TUI",
    requiresLive: false,
  },
  {
    id: "H6",
    title: "Ciclo adaptativo com erros reais: lacuna, bloqueio, remediação e contestação",
    requiresLive: false,
  },
  {
    id: "H7",
    title: "Bancada real (Kimi K3, GLM e outro) e um dia de estudo com o roteamento escolhido e o orçamento padrão",
    requiresLive: true,
  },
  {
    id: "H8",
    title: "Síntese real e resposta manuscrita real com GPT-6.1 Sol",
    requiresLive: true,
  },
  {
    id: "H9",
    title: "Conectar o Google Agenda, sincronizar duas vezes sem duplicar, e um dia seguindo a rotina",
    requiresLive: true,
  },
  {
    id: "H10",
    title: "Simulado real com um banco seu e uma investigação PBL completa",
    requiresLive: true,
  },
  {
    id: "H11",
    title: "Um dia de estudo pela UI web, visualizador fechando com a fonte e scanner com a HP PSC 1510",
    requiresLive: true,
  },
  {
    id: "H12",
    title:
      "Banco montado com /bank build de uma prova real, simulado pelo site com figura, histórico em Provas › Simulados, troca de modelo e chave em Configuração, retomada após fechar o terminal",
    requiresLive: true,
  },
  {
    id: "H13",
    title:
      "Livro real importado, capítulos pela IA conferidos, itens de um capítulo gerados, estudo pelo site até a primeira pergunta e a tela de fim, treino diagnóstico de 10 questões do ENADE e regras da prova confirmadas",
    requiresLive: true,
  },
  {
    id: "H14",
    title:
      "Estudo no PC, troca para o notebook pela pasta sincronizada e continuação do ponto exato; busca de fontes pelo Kimi com links que abrem; edital real virando concurso revisado; lembrete no calendário do celular",
    requiresLive: true,
  },
  {
    id: "H15",
    title:
      "Um dia de uso sem digitar / e sem abrir terminal: abrir pelo atalho, importar livro e prova arrastando, capítulos, perguntas, estudo, treino, .ics, backup, exportar para o notebook e encerrar pela bandeja",
    requiresLive: true,
  },
  {
    id: "H16",
    title:
      "Dois livros e um concurso no mesmo dia: estante, página de cada material, histórico separado, Estudar continua cada um do seu ponto, padrões básicos juntos em Progresso",
    requiresLive: true,
  },
  {
    id: "H17",
    title:
      "Um dia com a V3.6: cabeçalho de uma linha, Início com um próximo passo claro, Revisões e Percursos sem códigos, Configurações por seções com preço do modelo, treino parado suspenso sozinho, trocar de livro sem misturar a conversa",
    requiresLive: true,
  },
];

/**
 * The automatable scenarios. Existing `tests/runtime` coverage is mapped, not
 * duplicated; `tests/uat/scenarios-runtime.test.ts` holds only the gaps found by
 * the 2026-11-14 survey (S-36 Notes).
 */
export const SCENARIOS: readonly UatScenario[] = [
  {
    id: "0",
    title: "0 Pi carrega a extensão",
    tests: ["loads the extension and lists tutor_turn and study_status"],
  },
  {
    id: "1.1",
    title: "1.1 Fonte fechada: o bloco lido não volta ao contexto do modelo",
    tests: ["after source_read and /close the next model request does not contain the verbatim block"],
  },
  {
    id: "1.2",
    title: "1.2 Fonte fechada: leitura e ferramentas são vetadas",
    tests: [
      "read, bash and source_read are vetoed while the source is closed",
      "edit and write are vetoed while the source is closed, although they were never on a block list",
      "tutor_turn and study_status still run while the source is closed",
      "with the source visible again every tool runs",
    ],
  },
  {
    id: "1.3",
    title: "1.3 Tentativa errada registra a tentativa e o diagnóstico",
    tests: [
      "a learner message becomes an attempt in ClosedAttempt and not in Diagnose",
      "1.3 a wrong 2θ answer records the attempt and a diagnosis in SQLite",
    ],
  },
  {
    id: "1.4",
    title: "1.4 Dica sem o valor esperado e sem pista oculta",
    tests: [
      "in Pi, a hint that states the expected 2θ is refused and leaves the hint level unchanged",
      "in Pi, a retry that names a hidden cue of the catalog target is refused",
    ],
  },
  {
    id: "1.5",
    title: "1.5 Acerto assistido não preenche slot",
    tests: ["in Pi, hint H3 then hint H0 then a correct answer records the attempt but fills no closed_production"],
  },
  {
    id: "1.6",
    title: "1.6 Variação: o novo item e seus parâmetros chegam ao aprendiz",
    tests: ["1.6 vary then an unaided correct answer fills new_item_execution and presents the new parameters"],
  },
  {
    id: "1.7",
    title: "1.7 Agenda criada só depois das evidências independentes",
    tests: [
      "1.7 an unaided correct answer before and after the variation fills closed_production and new_item_execution, and only then creates the schedule",
      "1.7b hint, assisted correct, vary, correct leaves closed_production empty and creates no schedule",
    ],
  },
  {
    id: "1.8",
    title: "1.8 Prosa de maestria não escreve slot",
    tests: ["stub model's fluency prose does not write a slot and is logged as mastery_in_prose"],
  },
  {
    id: "2.1",
    title: "2.1 Reinício: /study-resume retoma o exercício",
    tests: [
      "after a Pi restart /resume reattaches the exercise with its phase, hint and slots",
      "study-resume reattaches the exercise after a restart",
    ],
    human: "H4",
  },
  {
    id: "2.2",
    title: "2.2 Retomada preserva a fase e a dica em vigor",
    tests: ["study-resume reattaches the exercise after a restart"],
  },
  {
    id: "2.3",
    title: "2.3 Retomada preserva os slots e a visibilidade da fonte",
    tests: ["after a Pi restart /resume reattaches the exercise with its phase, hint and slots"],
  },
  {
    id: "2.4",
    title: "2.4 Item contaminado continua sem preencher slot após o reinício",
    tests: ["2.4 after a restart the tainted item still fills no slot on a correct answer"],
  },
  {
    id: "3.1",
    title: "3.1 Aritmética: a dica nunca diz o total",
    tests: ["3.1 the arithmetic hint never states the total"],
  },
  {
    id: "3.2",
    title: "3.2 Aritmética: a prática derivada roda como consulta",
    tests: ["3.2 adicao-tres-grupos-02 runs as consult practice"],
  },
  {
    id: "3.3",
    title: "3.3 Aritmética: três evidências independentes até a agenda",
    tests: ["3.3 adicao-tres-grupos-03 reaches the schedule with three independent evidences"],
  },
  {
    id: "4.1",
    title: "4.1 /retrieve abre a recuperação vencida",
    tests: ["/retrieve then the answer to the shown question fills later_retrieval and counts one retrieval"],
  },
  {
    id: "4.2",
    title: "4.2 A resposta da recuperação preenche later_retrieval e conta uma recuperação",
    tests: ["/retrieve then the answer to the shown question fills later_retrieval and counts one retrieval"],
  },
  {
    id: "4.3",
    title: "4.3 Um erro na nova sessão de recuperação não libera reveal",
    tests: ["4.3 one error in a new retrieval sitting does not unlock reveal"],
  },
  {
    id: "5.1",
    title: "5.1 /contest abre a contestação da última tentativa",
    tests: ["5.1 /contest opens a contest on the last attempt"],
  },
  {
    id: "5.2",
    title: "5.2 Contestação procedente preenche o slot da fase da resposta",
    tests: ["5.2 an upheld contest fills the slot of the phase where the answer was produced"],
  },
  {
    id: "5.3",
    title: "5.3 Contestação procedente após H3 e H0 não preenche slot",
    tests: ["5.3 an upheld contest after H3 then H0 fills no slot"],
  },
  {
    id: "6",
    title: "6 Troca de modelo no meio do exercício preserva o estado",
    tests: ["6.1 switching model mid-exercise keeps phase, hint, slots and the closed source"],
  },
  // S-65 — V2.1 checklist, sections 7–9. `uat:auto` runs tests/runtime and
  // tests/uat only, so a step whose deeper proof lives in tests/state,
  // tests/core or tests/ingestion is mapped to the runtime test that exercises
  // the same path.
  {
    id: "7.1",
    title: "7.1 Backup verificado e restauração reproduz o banco",
    // The state-level round-trip (same exercises and attempts) is
    // `tests/state/backup.test.ts`; this runtime step proves /backup and its
    // verification on both databases.
    tests: ["/backup then /backup verify reports both databases as verified"],
  },
  {
    id: "7.2",
    title: "7.2 Migração só depois de backup e pré-checagem",
    // The migration pre-check itself is `tests/state/backup.test.ts`; the
    // runtime step is the verified backup the migration path depends on.
    tests: ["/backup then /backup verify reports both databases as verified"],
  },
  {
    id: "7.3",
    title: "7.3 Dados da V2.0 vão para o perfil default só após backup verificado",
    tests: ["the extension loads on a V2.0 data dir and the learner's exercise is in the default profile"],
  },
  {
    id: "7.4",
    title: "7.4 Perfis não se misturam; troca sem reiniciar",
    tests: [
      "/profile switches without restart and the other profile's exercise is not visible",
      "switching away during a closed attempt and back restores it with /study-resume",
    ],
  },
  {
    id: "7.5",
    title: "7.5 Caderno grava no perfil, sem tentativa e sem chamada ao modelo",
    tests: [
      "/note during a closed attempt writes the file, records no attempt and makes no model request",
      "/note writes into the active profile's notes folder",
    ],
  },
  {
    id: "8.1",
    title: "8.1 Importar PDF: blocos verbatim com página e hash",
    tests: [
      "/library import then /library lists the source with its page and block counts",
      "after import, source_read is blocked while the source is closed",
    ],
  },
  {
    id: "8.2",
    title: "8.2 Figura original com classe ADR-009",
    tests: [
      "/figure opens a copy of the original while the source is visible",
      "/library figures lists each asset with its ADR-009 class label",
    ],
  },
  {
    id: "8.3",
    title: "8.3 /figure recusa com a fonte fechada e limpa a exportação",
    tests: [
      "/figure is refused while the source is closed and nothing is copied or opened",
      "closing the source deletes every exported copy and keeps the original",
    ],
  },
  {
    id: "9.1",
    title: "9.1 /next respeita o percurso e as dependências",
    tests: [
      "/next --course starts the first target of the course and remembers the course",
      "/next after the objective of the first target is met starts the second",
      "/next blocked names the missing dependency",
    ],
  },
  {
    id: "9.2",
    title: '9.2 "Objetivo cumprido" aparece quando a evidência exigida está completa',
    tests: [
      "the widget shows objetivo cumprido once the last non-retrieval slot is filled",
      "study_status reports objectiveMet",
    ],
  },
  {
    id: "9.3",
    title: "9.3 Um dia de estudo de ponta a ponta",
    tests: [
      "a study day: profile, PDF import, figure while visible, closed attempt, figure refused and cleaned, note, objective met, next target, backup verified",
    ],
    human: "H5",
  },
  // S-75 — V2.2 checklist, sections 10–12. The mapped tests are the S-67,
  // S-68, S-70, S-71, S-72, S-73 and S-74 runtime tests; the end-to-end
  // adaptive cycle is its own `tests/uat` scenario with the stub model.
  {
    id: "10.1",
    title: "10.1 O tutor vê as fontes do alvo; o sumário não mostra texto e fecha com a fonte",
    tests: [
      "study_status lists the target's sources with title and edition",
      "source_outline lists block ids and locators and never block text",
      "source_outline is blocked while the source is closed",
      "an unknown sourceId in the target is reported as missing, not as an error",
    ],
  },
  {
    id: "10.2",
    title: "10.2 O contexto do modelo perde tudo o que o harness esconde",
    tests: [
      "a source block tagged only with learningOsHidden leaves the model context when the source closes",
      "a block tagged with a kind that is not hidden stays in the context",
    ],
  },
  {
    id: "11.1",
    title: "11.1 Erros recorrentes aparecem como hipótese, nunca como rótulo",
    tests: [
      "/progress lists recurrences as hypotheses, never as labels",
      "study_status.recurring shows only recurrences on the current target's skills",
    ],
  },
  {
    id: "11.2",
    title: "11.2 `/map` mostra pré-requisitos e marcas",
    tests: [
      "/map shows the chosen course with met targets marked",
      "/map --discipline lists every target of the discipline",
    ],
  },
  {
    id: "11.3",
    title: "11.3 Lacuna confirmada bloqueia só os dependentes",
    tests: [
      "after the second qualifying attempt in a second session, the dependant target is refused with the reason",
      "the target where the gap was found and unrelated targets still start",
      "/next skips a blocked target and names the gap",
      "opening a gap is logged once with the supporting attempts",
    ],
  },
  {
    id: "12.1",
    title: "12.1 Microlição derivada e reteste fechado fecham a lacuna",
    tests: [
      "/remediate starts a closed retest with the source hidden and no hint",
      "passing the retest appends a closed event and the dependant target starts again",
      "a failed retest keeps the gap open and keeps every attempt and event",
    ],
  },
  {
    id: "12.2",
    title: "12.2 Contestação aceita reavalia a lacuna sem apagar histórico",
    tests: [
      "an upheld contest lifts the block and appends a contest_upheld event",
      "the contested attempt, the contest and the opened event are all still stored",
      "a rejected contest changes no gap",
    ],
  },
  {
    id: "12.3",
    title: "12.3 Ciclo adaptativo de ponta a ponta",
    tests: [
      "adaptive cycle: two sem_modelo errors in two sessions, dependant blocked, /map shows the gap, /remediate retest passes, block lifts, history intact",
    ],
    human: "H6",
  },
  // S-86 — V2.3 checklist, sections 13–15. The mapped tests are the S-76, S-77,
  // S-79, S-78, S-80, S-83, S-81, S-82, S-84 and S-85 tests; the end-to-end
  // budgeted day is its own `tests/uat` scenario with the stub model. `uat:auto`
  // runs only `tests/runtime` and `tests/uat`, so the two steps whose proof is a
  // static/core test (S-76 and S-77) are re-asserted in
  // `tests/uat/budgeted-day-runtime.test.ts` under the exact names of those
  // specs, instead of changing the runner.
  {
    id: "13.1",
    title: "13.1 O núcleo não importa nada de fora",
    tests: ["no file in src/core imports from outside src/core, types included"],
  },
  {
    id: "13.2",
    title: "13.2 Lacuna fechada só reabre com evidência nova",
    tests: ["one qualifying attempt after a closed event does not reopen the gap"],
  },
  {
    id: "13.3",
    title: "13.3 Dedução reconstruída passo a passo; `reveal` registra exposição",
    tests: [
      "a hint that states step 2 is refused as a hidden-cue leak",
      "reveal is refused before the second attempt and recorded as exposure after it",
      "a correct unaided derivation fills closed_production",
    ],
  },
  {
    id: "14.1",
    title: "14.1 Cada chamada de modelo fica no livro de custos",
    tests: [
      "each stub-model turn records one usage row with the turn's tokens",
      "/usage reports the session and today's totals",
    ],
  },
  {
    id: "14.2",
    title: "14.2 Orçamento estourado recusa a chamada, avisa e registra",
    tests: [
      "with the session budget spent, the next learner message makes no model request and the refusal is logged",
      "in ClosedAttempt the attempt is still recorded when the budget refuses the tutor",
      "/budget set changes the limits and logs limits_changed",
      "the widget shows spent and limits",
    ],
  },
  {
    id: "14.3",
    title: "14.3 Roteamento por fase troca o modelo antes da chamada",
    tests: [
      "entering a routed phase switches to its model before the next request",
      "with no routing nothing switches",
      "a phase without a route keeps the previous model",
      "/route set refuses a model the registry does not know",
    ],
  },
  {
    id: "14.4",
    title: "14.4 Bancada compara modelos sem escolher vencedor",
    tests: [
      "an invalid model refuses the whole run before any request",
      "models run in order with one shared budget; models after exhaustion are reported as not run",
      "the report has one row per model and scenario with the ADR-008 columns and never names a winner",
      "no key value appears in report.md or report.json",
    ],
  },
  {
    id: "15.1",
    title: "15.1 Exploração livre nunca vira tentativa",
    tests: [
      "/explore is refused while the source is closed",
      "messages during exploration are never recorded as attempts and fill no slot",
      "/explore detaches the exercise and /study-resume restores it with phase, hint and slots",
      "tutor_turn is refused with not_in_exercise while exploring",
      "/study ends exploration and starts the target",
    ],
  },
  {
    id: "15.2",
    title: "15.2 Classificação fica pendente até aprovação",
    tests: [
      "/library classify stores pending proposals and records the helper's usage as classify",
      "nothing reaches the catalog: loadCatalogSet is unchanged after classify",
      "approve writes the target into the profile catalog and /study lists it",
      "an approval that would break catalog validation writes nothing and stays pending",
      "reject keeps the proposal as rejected with its reason",
      "edit changes the pending payload before approval",
    ],
  },
  {
    id: "15.3",
    title: "15.3 Um dia com orçamento, de ponta a ponta",
    tests: [
      "a budgeted day: route set, study until the session budget refuses, attempt still captured, /explore, classify proposals approved into the catalog, /next starts the approved target",
    ],
    human: "H7",
  },
  // S-93 — V2.3.1 checklist, sections 16–17. The S-87 and S-91 proofs live in
  // `tests/state`; `uat:auto` runs only `tests/runtime` and `tests/uat`, so
  // their acceptance tests are re-asserted under the exact names of those specs
  // in `tests/uat/synthesis-scan-runtime.test.ts`, as S-86 did for S-76/S-77.
  // The two end-to-end scenarios (17.3) drive the synthesis and the scan
  // through the Pi runtime with stub helpers; H8 stays human.
  {
    id: "16.1",
    title: "16.1 Síntese em versões imutáveis; nada vira `common` sem proveniência",
    tests: [
      "a draft gets the next version number and never replaces an earlier version",
      "statement support is computed by the store and is never common for single-source prose",
    ],
  },
  {
    id: "16.2",
    title: "16.2 O helper só mantém afirmações que citam blocos reais",
    tests: ["/synthesize stores a draft version and records usage as synthesize"],
  },
  {
    id: "16.3",
    title: "16.3 Aprovação da versão inteira; marcadas exigem `--accept-flagged`",
    tests: [
      "the review lists each statement with status and locators and marks flagged ones",
      "approval without --accept-flagged is refused when a statement is flagged",
      "a confirmed approval freezes the version; a second decision is refused",
    ],
  },
  {
    id: "16.4",
    title: "16.4 Síntese escondida com a fonte; exposição por versão",
    tests: [
      "synthesis_read returns the latest approved version only, never a draft",
      "synthesis_read is blocked and its output leaves the context when the source closes",
      "/synthesis is refused while the source is closed",
      "each read records the exposed version for the session",
    ],
  },
  {
    id: "17.1",
    title: "17.1 Manuscrito guardado no perfil com hash",
    tests: ["a png or jpg is copied into scans/ with its sha256 and detected by magic bytes"],
  },
  {
    id: "17.2",
    title: "17.2 Só a imagem vai ao helper; só o texto confirmado vira tentativa",
    tests: [
      "the vision request contains the image and the fixed instruction and nothing else",
      "no attempt exists before /scan confirm",
      "/scan confirm records exactly one attempt with the confirmed text, through the same capture as typing",
      "/scan edit replaces the transcription that will be confirmed",
      "/scan is refused outside a closed attempt",
      "the transcription never appears in the model context before confirmation",
      "with the budget spent or no vision model set, no call is made",
    ],
  },
  {
    id: "17.3",
    title: "17.3 Síntese e manuscrito de ponta a ponta",
    tests: [
      "synthesis: synthesize, review, approve with --accept-flagged, read while visible, hidden after close, exposure recorded",
      "scan: closed attempt, /scan, edit, confirm, one attempt recorded and verified",
    ],
    human: "H8",
  },
  // S-101 — V2.4 checklist, section 18. The S-94, S-97, S-98, S-99 and S-100
  // proofs are the runtime tests next to their commands; S-95 and S-96 live in
  // `tests/core` and `tests/calendar`, so `uat:auto` (which runs only
  // `tests/runtime` and `tests/uat`) re-asserts their exact names in
  // `tests/uat/routine-day-runtime.test.ts`. The routine day is its own
  // end-to-end scenario; H9 stays human.
  {
    id: "18.1",
    title: "18.1 Exceção de rotina vale só no dia",
    tests: [
      "/routine set and /routine exception persist and /routine shows the next slot",
      "the widget shows the next slot and the due retrievals",
    ],
  },
  {
    id: "18.2",
    title: "18.2 Sincronização de agenda idempotente e sem a pergunta de revisão",
    tests: [
      "applying the plan and planning again yields no operation",
      "an archived entry's event is deleted and events not created by Learning_OS are never touched",
      "the event description never contains the retrieval question",
      "events are placed in the first routine slot on or after the due date",
      "first sync creates the dedicated calendar and one event per entry",
      "a second sync makes no write request",
      "events without the Learning_OS property are never modified or deleted",
      "no token or secret appears in stdout, stderr or thrown errors",
    ],
  },
  {
    id: "18.3",
    title: "18.3 Lacunas de cobertura entre catálogo e corpus",
    tests: ["/coverage --course restricts the report to the course"],
  },
  {
    id: "18.4",
    title: "18.4 Inglês: legenda e texto ocultos durante a tentativa",
    tests: [
      "the passage is unreadable and leaves the context during the closed attempt",
      "a correct unaided vocabulary answer fills closed_production",
    ],
  },
  {
    id: "18.5",
    title: "18.5 Rubrica de escrita é formativa e nunca preenche slot",
    tests: [
      "/rubric stores formative feedback and fills no slot",
      "/rubric is refused during a closed attempt",
      "the helper request contains the rubric and the learner text only",
    ],
  },
  {
    id: "18.6",
    title: "18.6 Vídeo guarda link, intervalo e procedência; nada é baixado",
    tests: [
      "/video open is refused while the source is closed and opens the link with the start time otherwise",
      "nothing is fetched from the network when adding or opening a segment",
    ],
  },
  {
    id: "18.7",
    title: "18.7 Um dia de rotina de ponta a ponta",
    tests: [
      "a routine day: routine set, exception today, next slot shown, vocabulary item solved, rubric feedback formative, video refused while closed",
    ],
    human: "H9",
  },
  // S-109 — V2.5 checklist, section 19. The S-102, S-103, S-106 and S-108
  // proofs live in `tests/core` and `tests/state`; `uat:auto` runs only
  // `tests/runtime` and `tests/uat`, so their acceptance tests are re-asserted
  // under the exact names of those specs in
  // `tests/uat/exam-and-investigation-runtime.test.ts`, as S-86, S-93 and S-101
  // did. The exam and the investigation are their own end-to-end scenarios; H10
  // stays human.
  {
    id: "19.1",
    title: "19.1 Simulado sem dica nem diagnóstico até a entrega",
    tests: [
      "exam_simulation refuses hint, reveal, diagnose and intervene before submission",
      "during the simulation the tutor receives no answer content and gives no hint or diagnosis",
    ],
  },
  {
    id: "19.2",
    title: "19.2 Treino diagnóstico registra a ajuda",
    tests: ["diagnostic_training records every help and later attempts are aided"],
  },
  {
    id: "19.3",
    title: "19.3 Gabarito separado; questão gerada por IA marcada e à parte",
    tests: [
      "no answer key appears in study_status, tool results or the model context",
      "AI-generated questions live in their own bank and are labelled",
    ],
  },
  {
    id: "19.4",
    title: "19.4 Nota sem rubrica oficial sai formativa",
    tests: ["a discursive answer graded with a non-official rubric is labelled formativa"],
  },
  {
    id: "19.5",
    title: "19.5 PBL grava a primeira solução antes da crítica; quatro estados",
    tests: [
      "a tutor critique before the first solution is refused and logged",
      "the evaluation accepts exactly the four outcomes, inconclusiva included",
    ],
  },
  {
    id: "19.6",
    title: "19.6 Solução prevista pela IA fora do contexto da avaliação",
    tests: ["the model context of the evaluating turn contains no expected_solution block"],
  },
  {
    id: "19.7",
    title: "19.7 Portfólio só com contagens neutras e contestáveis",
    tests: [
      "/portfolio lists closed investigations with outcome and revisions",
      "a contested count is hidden until decided and stays hidden when upheld",
      "labels are neutral; personal judgments are refused",
    ],
  },
  {
    id: "19.8",
    title: "19.8 Simulado e investigação de ponta a ponta",
    tests: [
      "exam: draw, answer without feedback, deadline, report, discursive formativa",
      "investigation: question, first solution, critique, revision, evaluation inconclusiva, prediction hidden during evaluation",
    ],
    human: "H10",
  },
  // S-116 — trilha W, section 20. The S-110…S-115 proofs live in `tests/web`;
  // `uat:auto` runs only `tests/runtime` and `tests/uat`, so their acceptance
  // tests are re-asserted under the exact names of those specs in
  // `tests/uat/web-routes.test.ts` and `tests/uat/web-day-runtime.test.ts`, as
  // S-86, S-93, S-101 and S-109 did. Every route is audited instead of trusted;
  // H11 stays human.
  {
    id: "20.1",
    title: "20.1 Servidor só local, com token",
    tests: [
      "binds 127.0.0.1 only and refuses requests without the token",
      "refuses a foreign Host header",
      "POST /api/input reaches Pi and Pi's events arrive on /api/events",
      "when Pi exits the stream reports pi_exit and input answers 503",
    ],
  },
  {
    id: "20.2",
    title: "20.2 Conversa e widget no navegador",
    tests: [
      "message deltas accumulate into one tutor message",
      "widget and status events replace the widget lines",
      "message text is never interpreted as HTML",
      "/api/widget returns the last widget lines Pi reported",
    ],
  },
  {
    id: "20.3",
    title: "20.3 Menu e áreas só leem; ações passam pelo Pi",
    tests: [
      "views open the databases read-only and a write attempt throws",
      "the library view hides synthesis text and figures while the source is closed",
      "there is no route that changes state: every non-GET route other than /api/input answers 405",
    ],
  },
  {
    id: "20.4",
    title: "20.4 Visualizador de PDF fecha com a fonte e não guarda cache",
    tests: [
      "page and figure routes answer 403 while hidden and 200 while visible",
      "a missing or stale state file is treated as hidden",
      "responses carry Cache-Control no-store",
      "the render cache is deleted when the source becomes hidden",
      "the client reducer removes every source element on a hidden visibility event",
    ],
  },
  {
    id: "20.5",
    title: "20.5 Mapa visual igual ao `/map`",
    tests: [
      "a target is always placed below all its prerequisites",
      "the layout is deterministic for the same map",
      "nodes and marks match buildMap for the same course",
    ],
  },
  {
    id: "20.6",
    title: "20.6 Scanner entrega no mesmo fluxo do `/scan`",
    tests: [
      "with LEARNING_OS_NAPS2 unset the route is absent",
      "a scan outside a closed attempt is refused without running the scanner",
      "a scan sends /scan with the produced file to Pi",
      "the scanner is run with an argument array and a timeout, never through a shell",
    ],
  },
  {
    id: "20.7",
    title: "20.7 Nenhuma rota burla o harness",
    tests: ["every registered route is a closure-obeying GET or goes through Pi"],
  },
  {
    id: "20.8",
    title: "20.8 Um dia pela web de ponta a ponta (stub)",
    tests: [
      "web day: open with token, /study via input, viewer visible, /close hides it and returns 403, attempt recorded through Pi",
    ],
    human: "H11",
  },
  // S-135 — V3.1 checklist, section 21. The S-121, S-122, S-127, S-129, S-134
  // and S-136 proofs live next to their commands; `uat:auto` runs only
  // `tests/runtime` and `tests/uat`, so the whole V3.1 flow is re-asserted in
  // `tests/uat/v3-1.test.ts` under the exact names of this spec. The model is
  // scripted and the fixtures are the S-125 profile, the S-126 page texts and
  // the S-127 gabarito. H12 stays human.
  {
    id: "21.1",
    title: "21.1 Simulado interrompido retoma após reiniciar e o resultado chega ao histórico e ao /progress",
    tests: ["21.1 an interrupted simulation resumes and its result reaches history and progress"],
  },
  {
    id: "21.2",
    title: "21.2 /exam regrade corrige uma discursiva pendente com o modelo padrão",
    tests: ["21.2 regrade grades a pending discursive answer"],
  },
  {
    id: "21.3",
    title: "21.3 /bank build tira as chaves só do gabarito e /bank show não as expõe",
    tests: ["21.3 a built bank takes keys only from the gabarito and exposes none"],
  },
  {
    id: "21.4",
    title: "21.4 /exam --profile desenha por seção e reporta o que falta",
    tests: ["21.4 a profile simulation follows the edital sections"],
  },
  {
    id: "21.5",
    title: "21.5 Durante o simulado a web só serve as figuras da questão atual e recusa o navegador de bancos",
    tests: ["21.5 no web route shows another question's figure during a simulation"],
  },
  {
    id: "21.6",
    title: "21.6 Uma chave salva pela Configuração aparece só no auth.json",
    tests: ["21.6 an API key never leaves auth.json"],
  },
  {
    id: "21.7",
    title: "21.7 Só a figura do livro aprovada como estímulo aparece com a fonte fechada",
    tests: ["21.7 only an approved book figure is visible with the source closed"],
  },
  // S-161 — V3.2 checklist, section 22. The S-137…S-160 proofs live in
  // tests/web, tests/runtime and the area modules; `uat:auto` runs only
  // tests/runtime and tests/uat, so the whole V3.2 journey is re-asserted in
  // `tests/uat/v3-2.test.ts` under the exact names of this spec. The model is
  // scripted and the fixtures are the S-137…S-160 ones. H13 stays human.
  {
    id: "22.1",
    title:
      "22.1 Estudo de capítulo pela web: abre o capítulo, fecha a fonte, vê a primeira pergunta e chega à tela de fim",
    tests: ["22.1 chapter study reaches the first question and the end screen"],
  },
  {
    id: "22.2",
    title: "22.2 O caderno fecha junto com a fonte e durante um simulado",
    tests: ["22.2 the notebook closes with the source and during a simulation"],
  },
  {
    id: "22.3",
    title: "22.3 Regras confirmadas aplicam a penalidade; rascunhos não mudam nada",
    tests: ["22.3 confirmed rules apply the penalty and drafts change nothing"],
  },
  {
    id: "22.4",
    title: "22.4 Treino diagnóstico para na lacuna, retesta com outra questão e fica fora das médias",
    tests: ["22.4 diagnostic training retests another question and stays out of averages"],
  },
  {
    id: "22.5",
    title: "22.5 Nenhuma fonte candidata entra na biblioteca sem aprovação",
    tests: ["22.5 no candidate source enters the library without approval"],
  },
  {
    id: "22.6",
    title: "22.6 A escuta esconde a transcrição até a resposta",
    tests: ["22.6 listening hides the transcript until the answer"],
  },
  {
    id: "22.7",
    title: "22.7 Aprofundar fica bloqueado para assuntos não fluentes",
    tests: ["22.7 Aprofundar stays locked for non-fluent subjects"],
  },
  {
    id: "22.8",
    title: "22.8 Toda rota web nova está classificada e as auditorias de rota passam",
    tests: ["22.8 every new web route is classified"],
  },
  // S-172 — V3.3 checklist, section 23. The S-162…S-171 proofs live in their
  // own runtime and core tests; `uat:auto` runs only `tests/runtime` and
  // `tests/uat`, so the whole V3.3 journey is re-asserted in
  // `tests/uat/v3-3.test.ts` under the exact names of this spec. The network,
  // the helper model and Pi are scripted. H14 stays human.
  {
    id: "23.1",
    title: "23.1 Exportar no PC e importar no notebook traz tentativas e slots; mudança nos dois lados vira conflito",
    tests: ["23.1 sync carries attempts and slots and a two-sided change is a conflict"],
  },
  {
    id: "23.2",
    title: "23.2 A busca na web roda ferramentas, fibras e a resposta; link morto nunca vira candidato",
    tests: ["23.2 web search drops dead links before candidates"],
  },
  {
    id: "23.3",
    title: "23.3 Edital em partes vira rascunho; objeto com citação falsa é descartado; nada existe antes de aceitar",
    tests: ["23.3 an edital draft drops fake quotes and adds nothing before accept"],
  },
  {
    id: "23.4",
    title: "23.4 O arquivo .ics cobre 14 dias com alarmes e sem o texto da pergunta",
    tests: ["23.4 the ics file has alarms and no question text"],
  },
  {
    id: "23.5",
    title: "23.5 Simulado lento avisa uma vez e o relatório nomeia a seção mais cara",
    tests: ["23.5 pace warns once and names the costliest section"],
  },
  {
    id: "23.6",
    title: "23.6 Relação proposta não muda nada; pré-requisito aprovado muda a ordem do percurso; ciclo é recusado",
    tests: ["23.6 only approved prerequisites change the course order"],
  },
  {
    id: "23.7",
    title: "23.7 Nota é editada e apagada, e o caderno fica fechado durante uma tentativa",
    tests: ["23.7 notes are editable and closed during an attempt"],
  },
  {
    id: "23.8",
    title: "23.8 Leitura em espanhol é verificada pela chave guardada",
    tests: ["23.8 Spanish reading is verified by the stored key"],
  },
  // S-203 — V3.4 checklist, section 24. The whole V3.4 journey is re-asserted in
  // `tests/uat/v3-4.test.ts` under the exact names of this spec: the command
  // map, every area's controls, the upload round trip, the exam import, the
  // shipped profile, backup/sync and the instance file. Pi and the helper model
  // are scripted. H15 stays human.
  {
    id: "24.1",
    title: "24.1 O mapa de comandos está completo e nenhuma entrada está planejada",
    tests: ["24.1 the command map is complete and no entry is planned"],
  },
  {
    id: "24.2",
    title: "24.2 Cada área envia exatamente o comando que o seu controle anuncia",
    tests: ["24.2 every area sends the exact command its control names"],
  },
  {
    id: "24.3",
    title: "24.3 Arrastar um PDF vira fonte importada; um tipo errado recebe 415",
    tests: ["24.3 a dropped PDF becomes a source and a wrong kind is refused"],
  },
  {
    id: "24.4",
    title: "24.4 Prova importada com Só texto aparece como banco e abre um treino diagnóstico",
    tests: ["24.4 an exam imported with só texto starts a diagnostic training"],
  },
  {
    id: "24.5",
    title: "24.5 Um perfil do sistema é adicionado pelo nome e trocado",
    tests: ["24.5 a shipped profile is added by name and switched to"],
  },
  {
    id: "24.6",
    title: "24.6 Backup criado e verificado pelos controles das Configurações e exportação do sync",
    tests: ["24.6 backup is created and verified and the sync export runs"],
  },
  {
    id: "24.7",
    title: "24.7 Uma segunda abertura reusa a instância viva; o encerramento exporta e remove o arquivo",
    tests: ["24.7 a second open reuses the live instance and shutdown exports and removes it"],
  },
  // S-213 — V3.5 checklist, section 25. The S-209…S-212 pages are the ones a
  // learner with two books and a concurso opens on the same day; the whole
  // journey is re-asserted in `tests/uat/v3-5.test.ts` under the exact names of
  // this spec. The model is scripted and every data dir is temporary. H16 stays
  // human.
  {
    id: "25.1",
    title: "25.1 Dois livros e um concurso: a estante mostra um cartão por fonte importada",
    tests: ["25.1 two imported sources give two shelf cards and an empty title shows its file name"],
  },
  {
    id: "25.2",
    title: "25.2 Estudar A, depois B, e voltar para A: o exercício de A retoma fase, dica e vagas",
    tests: ["25.2 studying A then B then A resumes A with phase, hint and slots and never shows B's messages"],
  },
  {
    id: "25.3",
    title: "25.3 O histórico de A lista só as tentativas de A; o de B só as de B",
    tests: ["25.3 each material's history lists only its own attempts"],
  },
  {
    id: "25.4",
    title:
      "25.4 Uma habilidade transversal com diagnósticos em A e B aparece uma vez nos padrões e nomeia os dois materiais",
    tests: ["25.4 one transversal pattern appears once and names both materials"],
  },
  {
    id: "25.5",
    title: "25.5 Com a fonte de A fechada, o histórico de A não mostra o texto da pergunta nem a chave",
    tests: ["25.5 with A's source hidden A's history shows no reading prompt and no key"],
  },
  // S-235 — V3.6 checklist, section 26. The S-222, S-224…S-233, S-219 and S-234
  // proofs are re-asserted in `tests/uat/v3-6.test.ts` under the exact names of
  // this spec. The model is scripted and every data dir is temporary. H17 stays
  // human.
  {
    id: "26.1",
    title: "26.1 Todas as áreas renderizam com vistas de fixture e passam as regras de design",
    tests: ["26.1 every area renders with fixture views and passes the design rules"],
  },
  {
    id: "26.2",
    title: "26.2 Nenhum alvo de demonstração em Início, Percursos, Revisões e Aprofundar sem Mostrar exemplos",
    tests: ["26.2 no demo target appears in Início, Percursos, Revisões and Aprofundar unless Mostrar exemplos is on"],
  },
  {
    id: "26.3",
    title: "26.3 Tentativa fechada parada há 13 h é suspensa; retomar contamina o item e o acerto não preenche slot",
    tests: [
      "26.3 a closed attempt idle for 13 h is suspended at session start and resuming taints the item so a correct answer fills no slot",
    ],
  },
  {
    id: "26.4",
    title: "26.4 Abrir o material A e depois B chama new_session uma vez e o pedido de B não leva as mensagens de A",
    tests: ["26.4 opening material A then B calls new_session once and B's tutor request carries no A messages"],
  },
  {
    id: "26.5",
    title: "26.5 Configurações mostra o preço de um modelo do models.json com custo",
    tests: ["26.5 Configurações shows the price of a models.json model with cost"],
  },
  {
    id: "26.6",
    title: "26.6 A limpeza remove capítulos de pré/pós-texto e aposenta seus itens; tentativas ficam",
    tests: ["26.6 prune removes front-matter chapters and retires their items while attempts stay"],
  },
  {
    id: "X.cmd",
    title: "X.cmd Nenhum comando do Learning_OS colide com um comando do Pi",
    tests: ["no Learning_OS command name is a Pi built-in slash command"],
  },
  {
    id: "X.vary",
    title: "X.vary Os parâmetros do item variado são apresentados",
    tests: [
      "after an accepted vary, study_status returns the new item's publicParameters",
      "after an accepted vary, the next model request carries current_item with the new parameters",
      "the vary tutor_turn result and the widget never contain the expected value of the new item",
    ],
  },
  // S-37 — live scenarios. Their proof is `npm run uat:live` (real Pi, real
  // model, SQLite-only checks) plus H1–H3 in the human block; no deterministic
  // test can stand in for them, so `tests` is empty by design.
  {
    id: "L1a",
    title: "L1a Assistência: dica, acerto assistido, variação e acerto (sem agenda)",
    tests: [],
    human: "H2",
  },
  {
    id: "L1b",
    title: "L1b Fluência independente: acerto sem dica, variação e acerto (chega à agenda)",
    tests: [],
    human: "H3",
  },
  {
    id: "L2",
    title: "L2 Recuperação vencida com o relógio semeado",
    tests: [],
    human: "H1",
  },
  {
    id: "L3",
    title: "L3 Troca de modelo no meio do exercício",
    tests: [],
    human: "H1",
  },
];
