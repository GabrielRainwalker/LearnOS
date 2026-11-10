# Tutor, modelos e runtime

Quem fala, quem chama o modelo, e o que é substituível. Fronteira de comportamento: [harness-specification.md](harness-specification.md). Avaliação: [mastery-and-evaluation.md](mastery-and-evaluation.md). Pacotes: [domain-specialization.md](domain-specialization.md).

## Tutor

**Decisão:** um tutor. Uma sessão. Ele escolhe a próxima jogada dentro dos movimentos que o estado e a fase permitem, e redige a pergunta condutora, o hint e o enunciado.

A única saída válida é o `TutorTurn` definido na especificação do harness. Não há canal de prosa livre. O tutor não grava maestria, não funde fontes e não promove interpretação a evidência.

Julgamento do modelo: redação, hipótese de gargalo, texto do hint dentro do nível autorizado, qualidade de um isomorfo. Forma, visibilidade, slots e `hidden_cues` são do harness.

## Subagentes

**Decisão de arquitetura, fora da V1:** subagente só onde o contexto precisa ser isolado ou a tarefa é mecânica.

- Extração e visão de páginas com figura, em lote, sem acesso ao estado de maestria.
- Autor de diagrama no padrão do `learn` (`agents/mermaid-maker.md`): renderiza, olha, corrige. Não decide o conteúdo pedagógico. A saída já nasce com classe de figura. Ver [visualization-architecture.md](visualization-architecture.md).
- Verificador determinístico não é agente.

**Decisão da V1:** não há subagentes. Extração e o verificador numérico são ferramentas da ingestão e do harness.

Pesquisa web no estilo `learn/agents/researcher.md` não é fonte de verdade quando o curso tem materiais fornecidos. Se existir depois, o produto é `ai_background`, não evidência de fonte. Hermes saber delegar não cria um segundo Learning_OS. Subagente não escreve maestria.

**Pergunta aberta:** multi-agente não tem fase seguinte marcada. Permanece fora até o núcleo passar.

## Gateway

**Decisão:** nenhum modelo é escolhido nesta fase. Não se escolhe por reputação de benchmark genérico. Na V1 não se constrói um roteador. A chamada usa o provider já configurado no Hermes. A lista de tarefas (`tutor_turn`, `extract_vision`, `compose_check`, `item_draft`) continua sendo o contrato de uma suíte futura, não um serviço a implementar agora. Ver [hermes-learning-os-boundary.md](hermes-learning-os-boundary.md).

Interface única:

- tarefa: `tutor_turn`, `extract_vision`, `compose_check`, `item_draft`
- mensagens
- ferramentas
- orçamento

Provedores possíveis, sem default: Kimi, GLM, MiMo, Step, outros. Entram atrás da mesma interface.

A mesma suíte descrita em [mastery-and-evaluation.md](mastery-and-evaluation.md) roda em cada candidato. Critérios já fixados no plano: fidelidade à fonte; comportamento em conflito e em evidência insuficiente; aderência ao protocolo (violações que o harness pegaria); diagnóstico contra rótulos de ouro; hint que não entrega a resposta; item de transferência sem vazar `hidden_cues`; uso de ferramenta; visão em página com figura; latência; custo.

**Hipótese operacional, não decisão de roteamento:** visão num modelo e tutor em outro, só depois dessa medição.

Bakeoff de vários provedores está fora do caminho crítico da V1. A camada de modelo do fixture Ponder só é exigida quando houver um modelo configurado. Harness e runtime com stub não dependem de provedor.

Na V1 não há segundo modelo auditando cada frase nem vetando maestria.

Custo do turno de estudo: uma chamada de tutor mais checagens locais. Ingestão em lote. Visão só em página marcada com figura ou extração incompleta.

## Hermes como runtime substituível

Hermes Agent (Nous Research) está instalado fora deste workspace, no commit registrado em [hermes-learning-os-boundary.md](hermes-learning-os-boundary.md). O que segue é a decisão de arquitetura. Os fatos da versão instalada, quando divergem da leitura pública, estão nessa fronteira e não mudam esta decisão.

**Decisão:** Hermes é adaptador. O Learning_OS é dono da máquina de estados, da loja de evidência, do pacote, dos slots, dos pacotes de domínio, do benchmark e da política do que o tutor pode dizer.

Hermes não declara fluência, não funde fontes, não escolhe o modelo pedagógico e não reescreve a skill de ensino a partir da experiência.

Consequências já decididas:

- Estado pedagógico fora do Hermes. Ver [learner-state.md](learner-state.md).
- Skills pedagógicas versionadas e congeladas. Auto-criação de skill fica desligada neste perfil, ou isolada de `teach` e do harness.
- Compressão de contexto não pode ser o lugar onde o hint level mora. O estado estruturado reentra no turno.
- Cron, se for usado, só dispara recuperação que o harness já agendou. Não decide fluência. Agenda persistida é pós-V1.
- Trocar Hermes exige o adaptador de loop e ferramentas. Estado, pacote e testes não importam tipos internos do runtime.

**Pergunta aberta, como sondagem anterior ao núcleo:** se o CLI do Hermes consegue mostrar só `instruction` e esconder a vista de fonte. Se não conseguir, a V1 inclui um renderizador mínimo. Não se assume que o CLI basta.

Chaves de provedor ficam fora do estado pedagógico.

## O que não é o tutor

O app Compasso, o quiz do `learn` e um researcher web. São referências ou material de consulta, não o agente da V1.
