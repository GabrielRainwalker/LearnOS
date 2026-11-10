# Fronteira Hermes / Learning_OS

Mapa de capacidade para responsabilidade. Não é implementação. O contrato pedagógico continua em [harness-specification.md](harness-specification.md), [learner-state.md](learner-state.md) e nos [ADRs](../decisions/README.md). O recorte mínimo do que se constrói está em [implementation-minimum.md](implementation-minimum.md).

## De onde vem este mapa

A tabela abaixo nasceu da documentação pública em `https://hermes-agent.nousresearch.com/docs/`, em 2026-09-30, quando não havia `hermes` no PATH. A instalação desta máquina está em [Instalação verificada](#instalação-verificada). Onde o commit instalado diverge daquela leitura, vale o commit, e a divergência fica registrada. O contrato pedagógico não muda por causa disso.

Classes usadas em cada linha:

1. Usar direto.
2. Configurar ou estender.
3. Envolver com política do Learning_OS.
4. Funcionalidade própria do Learning_OS.
5. Fora da V1.

## Capacidades do Hermes

| Capacidade | Classe na V1 | O que a documentação pública descreve | Uso no Learning_OS |
| --- | --- | --- | --- |
| Loop do agente, sessão, CLI | 1 | `hermes chat`, histórico em SQLite (`~/.hermes/state.db`), perfis | É o runtime. Não se reescreve o loop. |
| Skills (`SKILL.md`, `skill_view`) | 2 | Documentos sob demanda, padrão agentskills.io. Skill de projeto não é reescrita pelo curator automático. `skill_manage` cria e edita skills; o default escreve livremente. `skills.write_approval: true` só estagia a escrita. | A política do tutor e o pacote de cristalografia são skills. A escrita automática fica desligada neste perfil. |
| Context files | 2 | `SOUL.md` é a identidade. Um de `.hermes.md`, `AGENTS.md`, `CLAUDE.md`, `.cursorrules` entra no system prompt no início da sessão. | Identidade do tutor e a regra de que o turno pedagógico passa pela ferramenta do harness. Não guardam slots. |
| Toolsets e tools | 2 | Conjuntos nomeados (`file`, `vision`, `memory`, `skills`, `delegation`, `web`, `cronjob`, `session_search`, e outros). `agent.disabled_toolsets` os esconde. | O perfil da V1 liga só o que o turno precisa. O restante fica desligado. |
| `pre_tool_call` | 3 | Pode devolver `{"action": "block"}` e vetar a ferramenta. | É o portão determinístico do `TutorTurn`, das cues e das ferramentas de arquivo durante a tentativa fechada. |
| `pre_llm_call` | 3 | Injeta texto no turno, até o teto documentado de 10.000 caracteres. O retorno não altera o system prompt. No commit instalado a injeção não é só efêmera: o sidecar `api_content` entra no banco da sessão e é reenviado no turno seguinte. Ver [Instalação verificada](#instalação-verificada). | Recoloca fase, hint level, slots e visibilidade a cada turno, lendo o estado do Learning_OS. |
| `post_llm_call` | 5 para enforcement | O retorno é ignorado. Não veta nem reescreve a resposta visível. No commit instalado outro hook, `transform_llm_output`, pode substituir o texto visível antes de gravar a linha no SQLite. Isso não torna `post_llm_call` o harness. | Não é o harness. Serve no máximo como log. |
| Memory (`MEMORY.md`, `USER.md`) | 5 | Snapshot congelado no início da sessão. O agente grava pela ferramenta `memory`. Limites curtos. Dá para desligar com `memory.memory_enabled: false` e esconder o toolset. | Não é estado pedagógico. O perfil da V1 desliga o toolset. |
| Session state / transcript | 1 para o log; 3 para o sentido | Mensagens, tool calls e FTS5 em `state.db`. | É o transcript. Não concede fluência. |
| Session search | 5 | Ferramenta `session_search` sobre o FTS5, sem chamada de modelo. | Fora da V1. Prosa antiga de “marca como fluente” não pode voltar como fato. |
| Delegation / subagents | 5 | `delegate_task`, com `output_schema` opcional e uma correção se o JSON falhar. O filho ainda pode devolver texto cru com `schema_valid: false`. | A V1 não tem subagente. O toolset fica desligado. |
| Structured output | 2 no plugin; não na fala livre | `delegate_task.output_schema` e `ctx.llm.complete_structured` pedem JSON e validam. Isso não força o texto visível do turno principal. | O schema do `TutorTurn` é o argumento de uma ferramenta do plugin. A fala livre ao lado continua sujeita à sondagem da superfície. |
| Vision | 2 na sondagem | Toolset `vision`, ferramenta `vision_analyze`. Há fallback para um modelo de visão quando o modelo de texto não vê imagem. | A sondagem de uma página real pode usar essa ferramenta. Não é um pipeline de ingestão. |
| File access | 3 | Leitura e escrita de arquivos no workspace. | Durante a tentativa fechada o plugin veta leitura do corpus. O modelo não é o mecanismo que “não olha”. |
| Plugins | 4 no conteúdo, 2 no mecanismo | `plugin.yaml`, ferramentas, hooks, skills empacotadas. | O harness da V1 é um plugin. Não é outro runtime. |
| MCP | 5 | Servidores declarados em `config.yaml`. O Hermes registra as ferramentas. | A V1 não precisa de MCP. O verificador mora no plugin. |
| Cron | 5 | `hermes cron`, jobs com skill opcional. | Agenda pedagógica é pós-V1. Cron não decide fluência. |
| API server | 5 | Perfil de ferramentas `hermes-api-server` para acesso programático. | Fora da V1. |
| Gateway de mensagens / bot | 5 | Telegram, Discord, Slack e outros. O gateway entrega o texto do agente. | Fora da V1. Não esconde a vista de fonte. |
| Frontends (CLI, TUI, dashboard, desktop) | 1 até a sondagem | São superfícies do Hermes. | A V1 usa uma delas se a sondagem mostrar só `instruction` e esconder a fonte na tentativa. Senão, o renderizador mínimo já previsto entra. Não se constrói UI antes dessa sondagem. |
| Checkpoints / `/rollback` | 5 | Snapshot de arquivos que o Hermes alterou, e desfaz o último turno da conversa. | Não é desfazer maestria. O estado pedagógico não fica em arquivo que o agente escreve. |
| Batch / kanban | 5 | Quadro com SQLite próprio e workers. | Um tutor, um loop. Fora da V1. |
| Providers de modelo | 2 | `hermes` escolhe provider na configuração e na CLI. No commit instalado, `kimi-coding`, `stepfun`, `zai` (GLM) e `xiaomi` (MiMo) são providers de primeiro nível. A leitura pública anterior não tinha confirmado GLM e MiMo. | É o gateway da V1. Não se constrói um roteador. Não se crava um modelo na pedagogia. O perfil de desenvolvimento usa `kimi-coding` só como primeiro ambiente. |
| Compressão de contexto | 3 | Existe, e há plugin de context engine. Pode descartar hint no transcript. | O plugin reinsere o estado estruturado em todo `pre_llm_call`. A compressão não é a fonte desse estado. |
| Auto-revisão de skill | 2, desligada | A revisão de fundo e o `skill_manage` podem gravar procedimento depois do turno. Skills de projeto não são alvo do curator, mas `skill_manage` edita skill onde a achar, inclusive diretório externo gravável. | No perfil da V1 o toolset `skills` fica desligado, ou `skills.write_approval` estagia tudo e ninguém aprova escrita pedagógica. A chave exata que desliga só a revisão de fundo confirma-se na versão instalada. |

## `learn` como configuração de outro runtime

O `learn` é um diretório `.pi`: skill de ensino, extensões e definições de agente. Não é o protocolo do Learning_OS. O que se reaproveita é o formato “política em skill, runtime por baixo”. O texto da skill, o quiz e o researcher não entram.

| Peça do Pi | Equivalente no Hermes | Adaptação do Learning_OS |
| --- | --- | --- |
| `learn/skills/teach/SKILL.md` | Skill `SKILL.md` carregada por `skill_view` | Escrever a política já aceita: uma ação, quatro gargalos, fonte fechada, hint, sem gravar fluência. Não copiar o ciclo probe → plan → teach, nem o quiz, nem o researcher. |
| `learn/skills/visualize/SKILL.md` | Fora da V1. Depois, skill mais ferramentas de arquivo ou imagem. | A regra “não desenhar se a equação basta” pode viver na skill de domínio quando houver diagrama. Não é aceite da V1. |
| `learn/extensions/quiz.ts` | Nenhum porte | Revela o gabarito na resposta. Isso é o comportamento que o harness recusa. |
| `learn/extensions/ask-user-question.ts` | A própria conversa do Hermes. O toolset `clarify` existe e não é necessário na V1. | A produção do aprendiz é a mensagem seguinte. Não há popup de Pi. |
| `learn/extensions/md-log.ts` | Banco de sessão do Hermes | Não se constrói um log paralelo. |
| `learn/extensions/visual-tools/` | Ferramentas de arquivo e, depois da V1, delegação | O pacote, o `safe_bash` e o tmux são do Pi. |
| `learn/agents/researcher.md` | Toolset `web` e `delegate_task` | Desligado na V1. Curso com material fornecido não usa a web como fonte. Se existir depois, o produto é `ai_background`. |
| `learn/agents/mermaid-maker.md`, `svg-maker.md` | `delegate_task` depois da V1 | O contexto isolado é a ideia reaproveitável. A definição de agente do Pi não se porta. A classe da figura continua sendo do Learning_OS. |

Específico do Pi, e fica de fora: API `@mariozechner/pi-coding-agent`, subagente em tmux, LaTeX pensado para Obsidian, modelo cravado no front matter do researcher.

## Camadas

### O Hermes faz

Loop, sessão, transcript, escolha de provider, carregamento de skill e de context file, ferramentas de arquivo e de visão, superfícies, e os hooks `pre_tool_call` e `pre_llm_call`.

### O Learning_OS decide

Alvo, fase, visibilidade, hint level, slots, o que conta como unaided, status de sustentação, classe de figura, e o que o tutor pode dizer. Hermes não declara fluência, não funde fontes e não escolhe o modelo pedagógico.

### Código próprio

Um plugin e um armazenamento que o plugin lê e escreve. O armazenamento guarda o estado pedagógico e a loja de evidência. Não é `MEMORY.md`, não é `USER.md` e não é o transcript em `state.db`.

Dentro do plugin, na V1:

- a ferramenta cujo argumento é um `TutorTurn`;
- o veto em `pre_tool_call` quando o objeto, a fase, a cue ou a ferramenta de arquivo violam o contrato;
- a reinscrição do estado em `pre_llm_call`;
- o verificador numérico de dhkl, θ e 2θ;
- a escrita de slot, só nas condições já aceitas;
- a recusa de `common` que não cumpre a proveniência.

### Configuração e skills

- Perfil Hermes com toolsets reduzidos.
- `SOUL.md` e um context file do projeto com a identidade do tutor.
- Skill do núcleo: o protocolo, sem ser o escritor de slots.
- Skill de cristalografia: formato da tentativa, grandezas, o que o hint não pode entregar. Os `hidden_cues` e os slots exigidos também estão no registro do alvo, para o plugin aplicar sem interpretar a prosa da skill.
- Provider único na configuração do Hermes, sem roteador próprio.

## Harness em cima do Hermes

O contrato de [harness-specification.md](harness-specification.md) não muda. Muda o veículo: um plugin no processo do Hermes, não um segundo loop.

| Invariante | O Hermes já impõe? | Plugin | Estado externo | UI separada | Só probabilístico? |
| --- | --- | --- | --- | --- | --- |
| Uma ação por turno | Não. A fala livre continua possível, e `post_llm_call` não a apaga. | Veta um segundo `TutorTurn` no mesmo turno e exige o schema. | Conta a violação. | A sondagem da superfície decide se a prosa ao lado da ferramenta aparece. | A prosa ao lado da ferramenta, sim, até a sondagem. O schema da ferramenta, não. |
| Fonte fechada para o aprendiz | Não. O transcript mostra os turnos anteriores. | Não coloca verbatim no contexto da tentativa fechada e veta ferramenta de arquivo e de visão nessa fase. | Guarda a visibilidade corrente. | Só se a sondagem 3 falhar. | Não, para o que o plugin deixa de injetar. O scroll do transcript é a sondagem. |
| Fonte fechada para o modelo | Não, se o mesmo transcript já contém a fonte. | Tentativa fechada em sessão cujo histórico não recebeu o verbatim; `pre_llm_call` manda alvo, formato, produção e veredito sem o número ouro. | A sessão Hermes é um ponteiro, não a fonte. | Não. | O modelo ainda pode recalcular. O número ouro listado como cue é veto mecânico. |
| `hidden_cues` | Não. | Compara a `instruction` com a lista do alvo. | A lista mora no alvo. | Não. | O vazamento por paráfrase, sim. A substring listada, não. |
| Escada de hint | Não. | Aceita o enum, não rebaixa o nível, e recusa slot unaided acima de `H0`. | Histórico de hint. | Não. | O texto “mínimo” de H1–H4, sim. |
| Transição inválida | Não. | Só aceita `action_kind` da fase corrente. Prosa de transição não muda fase. | Fase corrente. | Não. | Não. |
| Escrita de maestria | Não. A memória do Hermes escreveria prosa. | Único escritor de slots. Toolset `memory` desligado. | Slots e tentativas. | Não. | Não, se o plugin for o único escritor. |
| Gate do Ponder | Não. | 43,361° sob hint fica aceito no verificador e de fora do slot. Agenda não é criada. “Marca como fluente” não escreve. | O fixture. | Não. | Não. |
| Persistência entre compressão e reinício | Não. A compressão pode perder o hint no transcript. | `pre_llm_call` relê o armazenamento. | Sim. É o armazenamento do plugin. | Não. | Não, desde que o hook rode a cada turno. Isso se confirma na versão instalada. |
| Vazamento de solução | Em parte nenhuma nativa. | Cue e número ouro no argumento da ferramenta. `reveal` não é a primeira intervenção depois de erro de execução. | Hint level. | A superfície não mostra `internal_notes`. | Paráfrase, sim. |
| Falha do agente | Não. | Turno vetado, estado intacto, uma nova geração com o erro. Segunda falha estrutural usa o template. Segunda falha de vazamento, solução cedo ou prosa de fluência encerra a sessão. | Contadores. | O aprendiz não vê o turno vetado se a superfície só mostra o que o plugin aceitou. | A prosa fora da ferramenta depende da superfície. |

Determinístico: schema, fase, visibilidade injetada, veto de ferramenta, cue listada, tolerância numérica, slot, `common`, agenda ausente.

Julgamento do modelo: redação, hipótese de gargalo, texto do hint dentro do nível, qualidade de um isomorfo. O verificador não transforma sozinho o padrão numérico no rótulo `sem_execucao`. Esse rótulo é ouro do fixture e saída esperada do modelo quando houver modelo.

## Estado que o Learning_OS guarda

O Hermes já guarda transcript, snapshot de memória e índice de skills. O Learning_OS não copia isso.

O plugin guarda, e só isto na V1:

- alvo: verbo, retenção, formato, slots exigidos, `hidden_cues`, pacote;
- fase, visibilidade da fonte, hint level vigente;
- tentativas: produção, visibilidade, hint level na hora, resultado do verificador, flag unaided calculada pelo plugin;
- diagnóstico aceito: um dos quatro gargalos, autor `rule` ou `model`;
- slots preenchidos, cada um apontando para uma tentativa unaided;
- contagem de violação do turno;
- id da sessão Hermes ligada a esse alvo, como ponteiro.

Não guarda: texto completo da conversa, preferência de comunicação, chave de provider, cópia de `MEMORY.md`, agenda.

A loja de evidência é o outro grupo de tabelas do mesmo plugin: `Source`, `Evidence`, `Claim`, `ClaimEvidence`, status de sustentação. Não é memória do aprendiz. “As fontes sustentam X” continua diferente de “X é verdadeiro no mundo”.

## Ingestão

Não há pipeline de PDF na V1.

| Peça | Onde vive |
| --- | --- |
| Ler uma página ou uma figura na sondagem | Ferramenta de arquivo e `vision_analyze` do Hermes. |
| Corpus do aceite | Registros escritos à mão no armazenamento do plugin. Se a sondagem passar, o asset original entra como `original_source_figure` com locator. Se falhar, a página real fica de fora. |
| Status `common`, âncora, linhagem | Código do plugin, com as regras já escritas. `unknown` não vira `common`. |
| Vista de fonte e vista de síntese | Dados no armazenamento. A síntese é rotulada. As duas ficam de fora do contexto da tentativa fechada. |
| Subagente de extração, MCP, cron de lote | Fora da V1. |

Texto extraído continua dado. O plugin não copia verbatim para fase, slot ou política.

## Pacote de domínio

```text
Perfil Hermes
+ skill do protocolo
+ skill de cristalografia
+ verificador numérico dentro do plugin
```

Não é um agente de matemática. O mesmo tutor e o mesmo plugin carregam o pacote. Outro domínio, depois da V1, é outra skill mais outra função de verificação, não outro runtime.

## Modelo

[ADR-008](../decisions/ADR-008-gateway-de-modelos.md) continua: nenhum modelo é a pedagogia, e não há default escolhido por benchmark genérico. Na V1 o mecanismo desse gateway é a configuração de provider do Hermes. Não se implementa um roteador com tarefas `tutor_turn` e `extract_vision`. Visão, se a sondagem precisar, usa o fallback de visão que o Hermes já documenta. Kimi e Step aparecem na CLI pública como `kimi-coding` e `stepfun`. Outros nomes entram depois, por provider ou por `openrouter`, quando a suíte existir. A suíte não é aceite da V1.

## Figuras

| Classe | Na V1 |
| --- | --- |
| `original_source_figure` | Bytes e locator, se a sondagem devolver uma figura com confiança utilizável. Senão, ausente do aceite. |
| `reconstructed_figure` | Fora da V1. |
| `ai_generated_figure` | Fora da V1. Não se gera diagrama para completar extração falha. |

Classe e status saem como texto curto ao lado do asset, quando houver asset. Autor de diagrama, Mermaid e SVG ficam de fora. Checkpoint do Hermes não atribui classe de figura.

## O que esta fronteira não reabre

Filtro de prosa dentro de `instruction`, `presumed_independent`, autoridade designada, três recuperações, línguas, UI rica, multi-agente, e o rótulo de gargalo derivado automaticamente do verificador. Os defaults da V1 já escritos continuam valendo.

## Instalação verificada

Commit `eb8d21f482142c236550762ebdb5df4004c39696`. CLI: Hermes Agent v0.21.5+4991.geb8d21f (2026.9.24). Método: `install.ps1 -NonInteractive` no Windows. Código em `%LOCALAPPDATA%\hermes\hermes-agent`. Home pessoal em `%LOCALAPPDATA%\hermes`. Perfil do Learning_OS em `%LOCALAPPDATA%\hermes\profiles\learning-os`. Passos e comandos: [../setup/hermes-setup.md](../setup/hermes-setup.md).

Não houve `hermes update`. O CLI, na verificação, estava 3 commits atrás do remoto. Atualizar agora mudaria o código em que estes fatos foram lidos.

Fatos deste commit, sem mudar a classe de cada linha:

- `pre_tool_call` existe e aceita `{"action": "block"}`. O veto do harness ainda não tem plugin.
- `pre_llm_call` não altera o system prompt. O texto injetado vai para a cópia de API do turno. O sidecar `api_content` é gravado na sessão e reenviado depois, para o prefixo do prompt não mudar. Conteúdo multimodal pode receber a injeção como parte de texto durável da mensagem. Acima de 10.000 caracteres o trecho vai para `%LOCALAPPDATA%\hermes\profiles\learning-os\hook_outputs\` e a ferramenta de arquivo consegue lê-lo. A frase anterior desta fronteira, de que a injeção é efêmera e não entra no banco, não descreve este commit. O plugin, quando existir, não pode tratar o sidecar como se não existisse. Esta nota não escolhe outro desenho de harness.
- `post_llm_call` continua sem usar o retorno. `transform_llm_output` é outro hook: a primeira string devolvida substitui o texto do turno antes da gravação no SQLite. A V1 não passa a usá-lo como harness por causa desta descoberta.
- Skill de projeto exige um ancestral com `.git`. O workspace recebeu `git init`, sem commit. `hermes-agent` é skill essencial: `--no-skills` não a remove e o código não deixa desligá-la.
- `skills.write_approval: true` existe e está ligado no perfil. O curator do perfil está em pausa. A chave `skills.creation_nudge_interval` não é reconhecida nesta versão e foi removida do perfil.
- Providers de primeiro nível confirmados no código instalado: `kimi-coding` (`KIMI_API_KEY` ou `KIMI_CODING_API_KEY`), `zai` (`GLM_API_KEY`), `xiaomi` (`XIAOMI_API_KEY`), `stepfun` (`STEPFUN_API_KEY`). O perfil de desenvolvimento aponta para `kimi-coding` / `kimi-for-coding`. A chave não foi colocada. A chamada de prova respondeu que não há credencial usável. Isso não escolhe o modelo da arquitetura.

## Verificar na versão instalada, antes do tutor

1. `pre_tool_call` veta ferramenta de arquivo e um segundo `TutorTurn` no mesmo turno do usuário.
2. `pre_llm_call` ainda roda depois de uma compressão de contexto, e o estado relido é o do plugin.
3. Com o toolset `skills` desligado, nem `skill_manage` nem a revisão de fundo alteram a skill pedagógica.
4. Com o toolset `memory` desligado, uma frase “marca como fluente” não cria `MEMORY.md` nem slot.
5. A superfície escolhida mostra só a `instruction` aceita e não deixa a vista de fonte visível na tentativa fechada, inclusive por scroll do transcript da fase de leitura. Se falhar, entra o renderizador mínimo, antes do tutor.
6. Uma sessão nova de tentativa fechada não herda o verbatim da sessão de leitura.
7. O provider configurado responde a uma chamada. Isso não escolhe o modelo da arquitetura. O aceite de harness e de runtime com stub não depende dele.

Depois do bootstrap do ambiente, em 2026-09-30, no commit `eb8d21f482142c236550762ebdb5df4004c39696`:

- Os itens 1, 2, 5 e 6 não rodaram. Dependem do plugin e da sondagem de superfície.
- O item 3 não usou o caminho “toolset `skills` desligado”. O perfil deixou o toolset ligado, com `skills.write_approval: true` e o curator em pausa. A prova de que a skill pedagógica não é reescrita continua aberta.
- O item 4 não foi exercitado com uma frase de modelo. `memory.memory_enabled` está `false` e o toolset `memory` está desligado. Falta a frase real.
- O item 7 não passou. O perfil aponta para `kimi-coding` / `kimi-for-coding` e a chamada não achou `KIMI_API_KEY` nem `KIMI_CODING_API_KEY`.
