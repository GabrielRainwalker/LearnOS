# Learning_OS — Plano pós-V2: o plano pós-V1 trazido para o Pi

## 0. Como ler

**Fonte.** `LEARN_OS/Learning_OS_Plano_Pos_V1_Revisao_1_1_Visualizacao_de_Figuras.pdf` (28/10/2026, rev. 1.1), escrito para a V1 em Hermes (Python, página HTML local). A V2 é um pacote Pi em TypeScript, TUI primeiro (ADR-012).

**O que este documento faz.**

- Mapeia cada item do plano pós-V1 para o lugar onde ele mora na V2.
- Renumera as faixas: V1.1…V1.5 viram V2.1…V2.5, mais uma trilha W de UI web.
- Deixa um backlog de specs S-24+ (só títulos; nenhuma entra na fila ainda).

**Marcas herdadas do plano original.**

- **DECIDIDO**: decisão fechada no plano pós-V1.
- **PROPOSTO**: proposta ainda sem aceite.
- **ABERTO**: pergunta sem resposta; neste documento fica como pergunta ao Gabriel (seção 6).

**Marcas novas.**

- **V2: já existe**: a V2 já implementa o item.
- **V2: muda**: a V2 contradiz o plano antigo; a coluna "Por quê" diz qual ADR manda.

**Pré-condição absoluta.** Nada daqui entra na fila antes da regularização (auditoria 2026-11-11: PRs #13/#14/#15, specs S-13…S-20, S-12, UAT humana). Esse bloco é a **V2.0**.

**Regra de ouro mantida do plano original.** Código implementado ≠ testado com mocks ≠ validado manualmente ≠ validado com modelo real ≠ planejado. Cada faixa abaixo diz em qual desses degraus um item precisa chegar para ser dado como entregue.

---

## 1. Onde cada coisa mora na V2

Legenda da coluna "Camada" usada em todas as tabelas.

| Sigla | Camada | O que mora ali |
|---|---|---|
| **N** | Núcleo `src/core` | Regra do harness, invariante, máquina de estados, política |
| **P** | Pack de domínio `src/packs` | Verificador, slots, cues, templates |
| **I** | Ingestão e loja de evidência | `src/ingestion`, `src/state/evidence-store.ts` |
| **E** | Extensão Pi / TUI | `extensions/learning-os`: comandos, hooks `tool_call`/`context`/`input`, widget |
| **S** | Skills | `skills/*`: julgamento do tutor; nunca regra |
| **W** | UI web futura | SDK do Pi em modo RPC, reutilizando `src/` (ADR-012 §5) |
| **X** | Integração externa sem modelo | Scanner, calendário, busca web, player de vídeo |
| **—** | Retirado ou substituído na V2 | |

Regra de dependência (AGENTS.md): `src/**` não importa `extensions/` nem pacote do Pi. Tudo que for marcado N, P ou I fica testável sem runtime; E e W só chamam o que já existe em `src/`.

---

## 2. O que a V2 muda em relação ao plano pós-V1

Marca **V2: muda**.

| Plano pós-V1 | V2 | Por quê |
|---|---|---|
| "Reaproveitar o Hermes e o renderizador" (§17) | Hermes retirado; runtime é o Pi | ADR-012 |
| "Interface responsiva, sem depender de terminal" (§3.1) | TUI do Pi até a trilha W; UI web depois, via SDK, reutilizando `src/` | ADR-012 §5; decisão do Gabriel "só TUI por enquanto" |
| Worktree `Learning_OS_V1` + tag `learning-os-v1-offline` (§1) | V1 vive na tag `v1-baseline-clean`; nada de worktree | ADR-012 §3 |
| Visualizador de PDF dentro da interface (§22.2) | No TUI: figura/página aberta no visualizador do sistema por comando, só com a fonte visível; o visualizador embutido fica na trilha W | o TUI não renderiza imagem |
| Fechamento revoga "URLs, cache, endpoints" (§23.2) | Na V2 o fechamento já revoga ferramentas (`tool_call`) e apaga a fonte do contexto do modelo (`context`); na trilha W isso vira gate dos endpoints pelo mesmo estado do harness | invariante 3; ADR-012 §4 |
| Novo `/goal` do Codex (§21) | Specs `docs/specs/S-xx.md` na fila do scheduler; nada de goal persistente | CLAUDE.md / ADR-013 |
| "Modelo escolhe esforço" (§10.2) | Gateway por tarefa (ADR-008): a extensão fixa modelo/`thinking` por fase; verificador local antes de qualquer chamada | ADR-008 |

---

## 3. Mapeamento seção por seção do plano pós-V1

Colunas: Item (§ do plano) | Marca | Camada | Como fica na V2 | Faixa. "V2: já existe" na coluna Faixa indica que não há trabalho novo além de manter o teste verde.

### §3 Interface

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| 3.1 menu, áreas, retorno ao início | DECIDIDO | E (TUI) + W | No TUI: comandos `/study`, `/next`, `/resume`, `/profile`, `/library`, `/review`, `/map`, `/progress`, `/note`; widget com fase, dica em vigor, slots. "Voltar ao início" = `/next` ou `/stop`, sem burlar fechamento (o hook `input` continua ativo). Menu lateral e modo claro/escuro = W | V2.1 (TUI) / W |
| 3.1 perfis sem reiniciar | DECIDIDO | E + estado | Um diretório por perfil sob `LEARNING_OS_DATA_DIR/profiles/<nome>/`, cada um com seu `learner.db`/`evidence.db`; `/profile <nome>` troca; nunca mistura | V2.1 |
| 3.2 área por disciplina | DECIDIDO | P (catálogo) + estado | Campo `discipline` no catálogo (disciplina → área → tópico → alvo); objetivos por disciplina no LearnerStore; `/study` lista por disciplina; `/next` escolhe o próximo alvo elegível (deps `done` ou retenção satisfeita) | V2.1 |
| 3.2 LaTeX, Mermaid, SVG, vídeo | PROPOSTO | W (render) + I (classes ADR-009) | TUI mostra texto e referência; artefatos gerados seguem ADR-009 (`ai_generated_figure` com brief) e o ciclo renderizar-e-olhar de `visualization-architecture.md` | W / V2.3 |
| "gráfico convincente e errado" | DECIDIDO | P | O verificador do pack calcula; o modelo só propõe especificação (já é a regra: ADR-010) | V2: já existe |

### §4 Biblioteca

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| 4.1 importação quase automática | DECIDIDO | I + helper | Ingestão de PDF para `SourceCorpus` (blocos verbatim com locator de página, hash, edição). Classificação (conceitos, exercícios, pré-requisitos) é helper de extração permitido pelo ADR-007, com saída marcada com incerteza e nunca aprovada automaticamente (importar ≠ aprovar) | V2.1 (texto e figuras) / V2.2 (classificação) |
| 4.2 figuras originais | DECIDIDO | I + E | Tabela de assets na evidence store com as três classes do ADR-009 e coordenadas/página; `/figure <id>` abre o arquivo no visualizador do SO só com a fonte visível; o fechamento recusa o comando e remove exportações temporárias | V2.1 |
| 4.3 lacunas de cobertura | DECIDIDO | I + X | Comparar objetivos e pré-requisitos do catálogo com o corpus; sugestão de obras via busca web (helper, sem compra nem download) | V2.4 |

### §5 Percursos

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| 5.1 estudo por fonte | DECIDIDO | N | É o ciclo Ponder da V2 (ler → fechar → tentar → dica → variar → agenda) | V2: já existe |
| 5.2 síntese multifonte | DECIDIDO | I + S | Claims e `ClaimEvidence` com status `common`, `single_source`, `conflict`, `compatible_variants`, `ambiguous`, `source_suspect` já existem na evidence store. A síntese é material derivado gerado pelo tutor, aprovado por humano, nunca `common` sem proveniência (ADR-005) | V2.3 |
| 5.3 preparação para provas | DECIDIDO | N (modo) + P | Um `SessionMode` na política do harness: `study` (atual), `diagnostic_training` (pode interromper, registra ajuda), `exam_simulation` (cronometrado, sem dica, sem diagnóstico até a entrega). Não é segundo harness | V2.5 |
| 5.4 livro inteiro vs objetivo | PROPOSTO | estado + E | Percurso = lista ordenada de alvos por disciplina; `/next` respeita o percurso escolhido | V2.1 |

### §6 Exercícios

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| 6.1 três níveis, quantidade adaptativa | DECIDIDO | N | Nível 1 = `closed_production`, nível 2 = `new_item_execution` (`vary`), nível 3 = `select_model`/transferência: já são os slots. Quantidade: o tutor propõe `vary`/`advance`; o harness para quando `requiredSlots` estão cheios ("parar ao cumprir o objetivo") | V2: já existe; critério de parada explícito em V2.2 |
| 6.1 "por que escolheu esse modelo?" sem revelar | DECIDIDO | S + N | Já coberto por `sem_selecao` + hidden cues (S-15/S-19) | V2: já existe |
| 6.2 reconstrução de deduções | DECIDIDO | P | Precisa de um verificador de passos (`derivation`) no pack; abrir a demonstração completa = `reveal`, que registra exposição | V2.3 |

### §7 Diagnóstico e bloqueio

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| 7.1 memória de erros recorrentes | DECIDIDO | estado + S | O diagnóstico já é gravado por tentativa. Adicionar `skills` transversais por alvo no catálogo e uma consulta `recurring(diagnosis, skill)` no LearnerStore. Inferência de padrão é hipótese revisável, nunca rótulo | V2.2 |
| 7.2 bloqueio pedagógico com exploração livre | PROPOSTO (critérios ABERTOS) | N + catálogo | Grafo de pré-requisitos no catálogo; o harness recusa `advance`/`begin` em alvo dependente de lacuna confirmada, mas permite qualquer outro estudo. Critérios de severidade e recorrência: ABERTO | V2.2 |
| 7.3 ciclo de remediação | PROPOSTO | N + S | Microlição = alvo derivado (`derivePractice`) com linhagem; reteste = nova execução fechada; monitoramento invisível = alvo antigo embutido em `vary` sem anunciar, com registro transparente depois | V2.2 |
| 7.4 contestação | DECIDIDO | N + E | S-08/S-18 cobrem verificação; estender a diagnóstico e bloqueio (contestação aceita reavalia bloqueios sem apagar histórico) | V2.2 |

### §8 Síntese

O pipeline do plano (8.1) mapeia assim:

| Etapa do plano | Camada | Na V2 |
|---|---|---|
| Fontes versionadas | I | Já existe (corpus com hash e edição) |
| Extração e alinhamento | helper de extração | Helper permitido pelo ADR-007; saída com incerteza |
| Geração | S | O tutor, por skill; nunca regra |
| Crítica e verificação | P + I | Verificador do pack + status de sustentação |
| Aprovação | E | Comando de host `/approve-synthesis` |

8.3 síntese incremental = nova versão de material derivado; nunca sobrescreve a versão usada em tentativas passadas. Faixa: V2.3.

### §9 PBL e portfólio

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| Investigação (PBL) | DECIDIDO | N + estado | Nova máquina de estados `investigation`: formular → primeira solução registrada → crítica → revisão → avaliação com 4 estados (sustentada, promissora, refutada, inconclusiva). A primeira solução é gravada antes de qualquer crítica (mesmo princípio da tentativa fechada) | V2.5 |
| Portfólio | DECIDIDO | estado | Registros na evidence store | V2.5 |
| "Perfil de raciocínio" | DECIDIDO | estado | Só contagens de hábitos observados, contestáveis | V2.5 |
| Separação crítica: solução prevista pela IA nunca entra no contexto da instância que avalia | DECIDIDO | E (hook `context`) | Generalizar o hook `context` (hoje `details.learningOsSource`) para `details.learningOsHidden: { kind }` | V2.2 (generalização do hook); V2.5 (uso) |

### §10 Tutor, modelos, custos

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| 10.1 conversa guiada + exploração livre separada | ABERTO (qual é o padrão) | E | Exploração livre = sessão Pi sem exercício ativo (o hook `input` não transforma); nunca dentro de uma tentativa fechada | V2.3 |
| 10.2 adaptador de modelos / esforço | PROPOSTO | E (ADR-008) | `/model` já existe; a extensão fixa `thinking`/modelo por fase e usa verificador local primeiro | V2.3 |
| 10.3 orçamento | DECIDIDO | E + estado | Limite por chamada, sessão e período lido do perfil; `turn_end` acumula custo do Pi; estourou → o harness recusa novas chamadas e o widget avisa; log auditável | V2.3 |

### §11 Manuscrito, vídeo, voz

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| 11.1 digitalização | PROPOSTO | E + helper de visão + X | Primeiro: `/scan <arquivo>` anexa imagem ou foto à tentativa; helper de visão (permitido, ADR-007) transcreve; o aprendiz confirma ou corrige a transcrição antes do verificador. Depois: serviço local NAPS2/WIA (Windows). Compatibilidade da HP PSC 1510 é teste real, ABERTO | V2.3 (arquivo) / W (scanner) |
| 11.2 vídeo sob demanda | DECIDIDO | I + X | Evidência de classe `video_segment` (link + intervalo + procedência); o TUI imprime o link; sem download | V2.4 |
| 11.3 voz | FUTURO | — | Posterior; tipos de entrega extensíveis desde já (`AttemptInput.kind`) | Posterior |

### §12 Idiomas

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| Idiomas | DECIDIDO | P | Pack `language-<xx>` com slots por habilidade (reading, writing, vocabulary, listening). Verificação por rubrica mantida pelo harness e julgada pelo modelo, com nota explicitamente não oficial. Legenda oculta durante teste = mesma regra de fonte fechada | V2.4 |

### §13 Concursos

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| Concursos | DECIDIDO | I + N + P | I: edital e banco de questões com fonte, banca, ano e gabarito separado. N: `SessionMode`. P: `discursiva`/`redacao` com rubrica do edital. Questões geradas pela IA ficam marcadas e separadas; nota sem rubrica oficial = formativa | V2.5 |

### §14 Rotina e agenda

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| 14.1 rotina padrão | DECIDIDO | estado | Configuração do perfil (dias, faixas, pausas); exceção vale só no dia | V2.4 |
| 14.2 Google Agenda, opção B | DECIDIDO | X | Script espelho sem modelo (`scripts/calendar-sync.ts`), calendário separado, idempotente por id de `ScheduleEntry`; OAuth com escopo mínimo, gate humano para conectar; o LearnerStore é a autoridade | V2.4 |
| 14.3 revisões | DECIDIDO | N | `ScheduleEntry` + `/retrieve` já existem (S-07/S-17); reavaliação embutida = 7.3 | V2: já existe / V2.2 |
| 14.4 objetivos e descoberta de fontes | PROPOSTO | X | Igual ao 4.3 | V2.4 |

### §15 Mapas de conceitos

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| Mapas | DECIDIDO | catálogo + E (texto) + W (visual) | Relações `prerequisite`, `deepening`, `application` entre alvos no catálogo; `/map` em árvore textual; relações entre disciplinas opcionais; a IA sugere, o humano valida antes de virar pré-requisito | V2.2 (dados) / W (visual) |

### §16 Caderno, dados, recuperação

| Item | Marca | Camada | Como fica na V2 | Faixa |
|---|---|---|---|---|
| 16.1 caderno | DECIDIDO | E | `/note` grava Markdown em `profiles/<nome>/notes/`; opcional | V2.1 |
| 16.2 estrutura | PROPOSTO | estado | Já é `LEARNING_OS_DATA_DIR`; adicionar `sources/`, `figures/`, `scans/`, `synthesis/`, `investigations/`, `backups/` por perfil | V2.1 |
| 16.3 backups e migração | DECIDIDO | E + estado | `/backup` com cópias rotativas + checksum + relatório; migração SQLite só após backup automático e pré-checagem (`db.ts`); restauração testada em teste automatizado | V2.1 |

### §17 Arquitetura

Camadas do plano ↔ camadas da V2.

| Camada do plano | Camada da V2 |
|---|---|
| UI local | E (TUI) / W |
| Harness | N |
| Domínios | P |
| Biblioteca e síntese | I |
| IA e provedores | Pi `models.json` + S |
| Integrações | X |
| Persistência | `src/state` |

Separações críticas do plano:

- 1ª e 3ª: já são os invariantes 1, 8 e 9 de AGENTS.md. V2: já existe.
- 2ª: vira a generalização do hook `context` (V2.2).
- "Sessão online falha fechada": o harness recusa a ação quando o modelo não responde, com o estado intacto. Já é assim, porque o estado vive em SQLite (invariante 6).
- "Inconclusivo permitido": estado de avaliação do PBL (§9, V2.5).

### §19 Matriz de aceite → testes por faixa

Cada teste diz qual camada o prova. **Núcleo** = `node:test` sem modelo. **Runtime** = Pi + modelo stub. **UAT** = validação humana. Pela regra de ouro, um item só passa de "implementado" para "validado" quando o degrau seguinte também está verde.

**V2.0 — Regularização**

| Teste | Prova |
|---|---|
| Os quatro testes de runtime hoje pulados rodam e passam no CI (S-13) | Runtime |
| Estado de taint, sitting, fase e item sobrevive a restart (S-14) | Núcleo |
| Nenhuma dica contém valor esperado ou hidden cue antes de `reveal` (S-15) | Núcleo |
| Só produção real conta como tentativa; `reveal` exige duas tentativas reais (S-16) | Núcleo |
| `/resume` reanexa o exercício e `/retrieve` encontra o que está agendado (S-17) | Núcleo + Runtime |
| Fonte removida do contexto, ferramenta vetada, tentativa capturada, `/resume` (S-20) | Runtime |
| UAT humana do ciclo completo (auditoria §6.3) | UAT |

**V2.1 — Base de uso diário**

| Teste | Prova |
|---|---|
| Dois perfis não compartilham `learner.db` nem `evidence.db` | Núcleo |
| `/profile` troca sem reiniciar e sem misturar estado | Runtime |
| Backup gera checksum; restauração verificada reproduz o banco | Núcleo |
| Migração só roda depois de backup automático e pré-checagem | Núcleo |
| `/next` escolhe só alvo elegível e respeita o percurso | Núcleo |
| Ingestão de PDF devolve blocos verbatim com locator de página e hash | Núcleo |
| Asset de figura só existe com uma das três classes do ADR-009 | Núcleo |
| `/figure` recusa com a fonte fechada e limpa exportação temporária | Runtime |
| `/note` grava em `profiles/<nome>/notes/` | Runtime |
| Uso real de um dia de estudo com PDF próprio | UAT |

**V2.2 — Adaptativo e auditável**

| Teste | Prova |
|---|---|
| `recurring(diagnosis, skill)` devolve o padrão sem criar rótulo | Núcleo |
| Alvo dependente de lacuna confirmada é recusado; qualquer outro estudo segue livre | Núcleo |
| Microlição derivada guarda linhagem; reteste é execução fechada nova | Núcleo |
| Contestação aceita reavalia bloqueio sem apagar histórico | Núcleo |
| Critério de parada: `advance` só com `requiredSlots` cheios ou retenção `consultar` | Núcleo |
| Hook `context` remove qualquer bloco com `details.learningOsHidden` | Runtime |
| `/map` imprime a árvore a partir das relações do catálogo | Runtime |
| Classificação importada fica pendente até aprovação humana | Núcleo |

**V2.3 — Tutor com orçamento e canais**

| Teste | Prova |
|---|---|
| Modelo e `thinking` fixados por fase; verificador local roda antes da chamada | Runtime |
| Estouro de orçamento recusa nova chamada, avisa no widget e deixa log | Runtime |
| Síntese nunca vira `common` sem proveniência; aprovação por `/approve-synthesis` | Núcleo |
| Nova versão de síntese não sobrescreve a usada em tentativa passada | Núcleo |
| Verificador `derivation` aceita e recusa passos; `reveal` registra exposição | Núcleo |
| `/scan` só chega ao verificador depois da confirmação da transcrição | Runtime |
| Exploração livre nunca ocorre dentro de tentativa fechada | Runtime |
| Modelo real em um caso de síntese e um de manuscrito | UAT |

**V2.4 — Rotina e conteúdo externo**

| Teste | Prova |
|---|---|
| Exceção de rotina vale só no dia | Núcleo |
| Sincronização de calendário idempotente por id de `ScheduleEntry` | Núcleo |
| Conexão do calendário exige gate humano e escopo mínimo | UAT |
| Lacuna de cobertura compara catálogo com corpus | Núcleo |
| Pack de idiomas: legenda oculta durante o teste; nota marcada como não oficial | Núcleo |
| `video_segment` guarda link, intervalo e procedência; nada é baixado | Núcleo |

**V2.5 — Avaliação e investigação**

| Teste | Prova |
|---|---|
| `exam_simulation` não dá dica nem diagnóstico até a entrega | Núcleo |
| `diagnostic_training` registra a ajuda recebida | Núcleo |
| Questão gerada pela IA fica marcada e separada do banco oficial | Núcleo |
| Nota sem rubrica oficial sai como formativa | Núcleo |
| PBL grava a primeira solução antes de qualquer crítica | Núcleo |
| Solução prevista pela IA nunca aparece no contexto da instância avaliadora | Runtime |
| Avaliação aceita os quatro estados, inclusive inconclusiva | Núcleo |
| Rubrica de terceiros e síntese aprovadas conforme o critério do Gabriel | UAT |

**Trilha W**

| Teste | Prova |
|---|---|
| Nenhuma rota da UI web burla o harness | Runtime |
| Visualizador de PDF obedece ao estado de fechamento do harness | Runtime |
| Serviço de scanner entrega arquivo à mesma tentativa do `/scan` | UAT |

---

## 4. Faixas renumeradas

| Faixa | Nome | Entregas | Critério dominante | Depende de |
|---|---|---|---|---|
| V2.0 | Regularização (auditoria) | S-13…S-20, S-12, UAT; critérios de promoção da auditoria §7 | — | — |
| V2.1 | Base de uso diário no TUI | Perfis, backup e migração segura, caderno, disciplinas + percurso + `/next`, ingestão de PDF (texto com locator), figuras originais com classes ADR-009 e `/figure` com fechamento | Usabilidade e preservação integral da V2 | V2.0 |
| V2.2 | Adaptativo e auditável | Skills transversais + erros recorrentes, pré-requisitos + bloqueio pedagógico com exploração livre, remediação (microlição derivada, reteste, monitoramento), contestação de diagnóstico e bloqueio, critério de parada, mapa (dados), hook `context` generalizado | Fonte verificável + decisões auditáveis | V2.1 |
| V2.3 | Tutor com orçamento e canais | Roteamento modelo/esforço por fase, limites de custo, síntese multifonte com aprovação, reconstrução de deduções, manuscrito por imagem + confirmação | Verificação + orçamento + separação de evidências | V2.2 |
| V2.4 | Rotina e conteúdo externo | Rotina do perfil, Google Agenda espelho, lacunas e descoberta de fontes, pack de idiomas, vídeo sob demanda | Permissões, calendário sem duplicatas | V2.2 (idiomas), V2.3 (busca) |
| V2.5 | Avaliação e investigação | Editais, banco de questões, `SessionMode` treino/simulado, discursivas e redação, PBL + portfólio | Rubricas confiáveis, contestação, escopo controlado | V2.3 |
| W | UI web (trilha paralela, pode começar após V2.1) | SDK do Pi em RPC, menu/áreas, visualizador de PDF com fechamento por estado do harness, mapa visual, serviço de scanner | Mesmas regras do TUI; nenhuma rota burla o harness | V2.1 |
| Posterior | Voz, síntese incremental avançada, multissujeito | — | Benefício demonstrado, custo, segurança | — |

Quando a trilha W entra, em paralelo ou depois, é a pergunta 1 da seção 6.

---

## 5. Backlog de specs da V2.1

Só títulos, para não perder o desenho. Status `draft`: **não entram na fila ainda** e não estão em `docs/specs/QUEUE.md`. A numeração continua a da fila (último id usado: S-23).

| id | title | goal (1 frase) | camada | status | deps |
|---|---|---|---|---|---|
| S-24 | Profiles | One data directory per learner profile; `/profile` switches without restart | E + state | draft | S-23, S-32 |
| S-25 | Backup, restore and migration pre-check | `/backup`, `/restore --verify` and an automatic backup before any migration | E + state | draft | S-24 |
| S-26 | Disciplines, goals and course order in the catalog | `/next` picks the next eligible target of the chosen course | P + state + E | draft | S-24 |
| S-27 | PDF ingestion into a SourceCorpus with page locators | Verbatim blocks with page locator, hash and edition from a PDF | I | draft | S-24 |
| S-28 | Figure assets with ADR-009 classes in the evidence store | Every figure asset carries exactly one of the three classes, with provenance | I | draft | S-27 |
| S-29 | `/figure` in the TUI | Opens the original asset only while the source is visible; closure refuses and cleans up; runtime test | E | draft | S-28, S-20 |
| S-30 | Notebook | `/note` writes Markdown under the profile directory | E | draft | S-24 |
| S-31 | Explicit stop criterion | `advance` only when `requiredSlots` are filled or retention is `consultar`; the widget shows "objetivo cumprido" | N + E | draft | S-23, S-32 |

Decisão ABERTA dentro da S-27: o extrator de PDF vive fora de `src/`. `scripts/ingest/` pode ter dependência; `src/` não (AGENTS.md: sem dependências de runtime). Alternativa: exigir `pdftotext` instalado. É a pergunta 5 da seção 6.

Observações para quando as specs forem escritas:

- S-24 depende de S-23 (e, por ela, da regularização inteira), para só ser pega pela fila depois da regularização.
- S-29 toca `extensions/`, não os caminhos que exigem merge humano; ainda assim precisa de teste de runtime, por isso depende de S-20.
- S-31 mexe em `src/core/controller.ts`, que a cadeia S-14…S-23 também edita; por isso depende de S-23.
- Nenhuma delas está no formato completo de `docs/specs/README.md` (com testes de aceite nomeados). Isso é o próximo passo, depois da decisão do Gabriel.

---

## 6. Perguntas abertas para o Gabriel (ABERTO)

1. A trilha W (UI web) começa depois da V2.1, em paralelo, ou só depois da V2.5?
2. Quais os critérios de severidade e recorrência do bloqueio pedagógico (7.2) antes de ativar o bloqueio automático?
3. Importação: indexação rápida + análise profunda sob demanda (recomendado) ou varredura completa?
4. Modo de conversa padrão (10.1): tutor guiado, exploração livre separada, ou ambos?
5. Extrator de PDF: permitir dependência em `scripts/ingest/` (fora de `src/`), ou exigir `pdftotext` instalado?
6. Ordem de entrada: V2.1 inteira primeiro (recomendado) ou intercalar com W?
7. Quais os critérios de aprovação humana para sínteses, PBLs e rubricas de terceiros?

---

## 7. Próximos passos

1. Gabriel responde a seção 6.
2. Claude Code escreve S-24…S-31 em formato completo (testes de aceite nomeados) e as adiciona a `QUEUE.md` com deps em S-23, para a fila só pegá-las depois da regularização.
3. ADRs novos: proveniência visual na V2 (estende o ADR-009 ao `/figure` e ao fechamento), `SessionMode`, bloqueio pedagógico, política de dados e backup.
4. UAT da V2.0 (auditoria §6.3) antes de qualquer spec da V2.1 entrar na fila.

Fonte: plano pós-V1 rev. 1.1 (28/10/2026); auditoria 2026-11-11; ADR-012.
