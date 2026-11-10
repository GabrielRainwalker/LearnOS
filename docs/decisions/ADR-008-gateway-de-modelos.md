# ADR-008 — Gateway de modelos, sem modelo pedagógico fixo

## Status

Accepted

## Context

O turno de estudo, a extração visual, a checagem de composição e o rascunho de item não têm o mesmo custo nem a mesma falha. Há vários provedores citados no desenho (Kimi, GLM, MiMo, Step, outros). Nenhum está escolhido. Benchmark genérico de líder de tabela não mede fonte fechada, hint que não entrega a resposta, conflito entre fontes nem o fixture Ponder.

Cravar um modelo na arquitetura pedagógica confundiria o protocolo com o fornecedor. Trocar de modelo passaria a parecer troca de Learning_OS.

## Decision

Nenhum modelo é parte da arquitetura pedagógica. O acesso é uma interface única, um gateway, com:

- tarefa: `tutor_turn`, `extract_vision`, `compose_check`, `item_draft`
- mensagens
- ferramentas
- orçamento

Provedores entram atrás dessa interface. Não há modelo default nesta fase. Não se escolhe provedor por reputação de benchmark genérico.

A mesma suíte descrita em [mastery-and-evaluation.md](../architecture/mastery-and-evaluation.md) é o que compara candidatos, quando a comparação existir. Os critérios já fixados no plano são: fidelidade à fonte; comportamento em conflito e em evidência insuficiente; aderência ao protocolo nas violações que o harness pegaria; diagnóstico contra rótulos de ouro; hint que não entrega a resposta; item de transferência sem vazar `hidden_cues`; uso de ferramenta; visão em página com figura; latência; custo.

Roteamento por tarefa, por exemplo visão num modelo e tutor em outro, só depois dessa medição. Na V1 não há segundo modelo auditando cada frase nem vetando maestria. Bakeoff de vários provedores está fora do caminho crítico. A camada de modelo do fixture Ponder só é exigida quando houver um modelo configurado. Harness e runtime com stub não dependem de provedor.

Custo do turno de estudo: uma chamada de tutor mais checagens locais. Ingestão em lote. Visão só em página marcada com figura ou extração incompleta.

## Why

[agent-and-model-architecture.md](../architecture/agent-and-model-architecture.md) já recusa escolher modelo nesta fase. O mapa coloca o gateway entre o runtime e os provedores, e o Learning_OS como dono da política do que o tutor pode dizer. [ADR-004](ADR-004-hermes-runtime-substituivel.md) impede que o runtime escolha o modelo pedagógico. [ADR-010](ADR-010-harness-e-julgamento.md) impede que outro modelo substitua o portão de maestria.

Não há, nos documentos de arquitetura, resultado de suíte que autorize um default.

## Alternatives Considered

- Fixar um provedor como o tutor do Learning_OS.
- Escolher pelo ranking público de benchmarks genéricos, antes da suíte deste sistema.
- Rotear visão e tutoria para modelos diferentes já na V1, sem medição.
- Colocar um segundo modelo no caminho ao vivo para vetar maestria ou auditar cada frase.
- Incluir o bakeoff no aceite da V1.

## Consequences

O núcleo da V1 pode ser aceito com stub, e mais tarde com um modelo configurado, sem reabrir o protocolo. Custo e latência ficam visíveis por tarefa, não escondidos num “modelo do produto”.

O custo é adiar a escolha. Até a suíte rodar, não há evidência local de que um provedor nomeado segura hint mínimo, conflito ou visão de página. A hipótese de separar modelo de visão e modelo de tutoria permanece hipótese operacional, não decisão de roteamento.

Chaves de provedor ficam fora do estado pedagógico.

## Rejected / Deferred Alternatives

Não se adota modelo default. Não se adota roteamento por tarefa antes da mesma suíte. Não se adota segundo modelo no veto de maestria da V1. A lista de provedores possíveis não é uma shortlist fechada nem uma preferência.

## Related Documents

- [agent-and-model-architecture.md](../architecture/agent-and-model-architecture.md)
- [mastery-and-evaluation.md](../architecture/mastery-and-evaluation.md)
- [learning-os-architecture.md](../architecture/learning-os-architecture.md)
- [learning-os-v1.md](../plans/learning-os-v1.md)
- [ADR-004](ADR-004-hermes-runtime-substituivel.md)
- [ADR-010](ADR-010-harness-e-julgamento.md)
- [ADR-011](ADR-011-acerto-sob-hint-nao-e-maestria.md)

## Validation / Risk

A suíte ainda não foi executada contra Kimi, GLM, MiMo, Step ou qualquer outro provedor. Enquanto isso, qualquer preferência de modelo seria reputação externa, que esta decisão recusa.

Quando um modelo estiver configurado, o fixture Ponder exige `TutorTurn` com diagnóstico de execução e hint que não entrega 43,36. Esse resultado não existe neste workspace. A ausência dele não escolhe provedor; adia a escolha.
