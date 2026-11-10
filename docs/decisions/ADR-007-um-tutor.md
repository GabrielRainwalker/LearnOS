# ADR-007 — Um tutor; subagentes só fora da sessão de estudo da V1

## Status

Accepted

## Context

O `learn` delega a researcher, mermaid-maker e svg-maker. Hermes, na descrição pública usada pela arquitetura, também sabe delegar. O mapa longo do relatório tem muitos papéis de IA.

Há duas pressões opostas. Uma é pôr vários agentes na sessão de estudo: um diagnostica, outro escreve o hint, outro busca na web, outro desenha. A outra é um único tutor genérico que também extrai PDF, julga figura e grava maestria. As duas misturam tarefas cujo contexto deveria estar isolado com o julgamento pedagógico do turno.

## Decision

A sessão de estudo tem um tutor. Uma sessão. A única saída válida é o `TutorTurn` definido no harness. O tutor escolhe a próxima jogada dentro do que a fase autoriza e redige a pergunta, o hint e o enunciado. Não grava maestria, não funde fontes e não promove interpretação a evidência.

Na V1 não há subagentes. Extração e o verificador numérico são ferramentas da ingestão e do harness, não agentes.

Fora da V1, subagente só entra onde o contexto precisa ser isolado ou a tarefa é mecânica: extração e visão de páginas com figura, em lote, sem acesso ao estado de maestria; autor de diagrama no padrão de renderizar, olhar e corrigir, sem decidir o conteúdo pedagógico. Verificador determinístico não é agente. Subagente não escreve maestria.

Pesquisa web no estilo `learn/agents/researcher.md` não é fonte de verdade quando o curso tem materiais fornecidos. Se existir depois, o produto é `ai_background`.

## Why

[agent-and-model-architecture.md](../architecture/agent-and-model-architecture.md) já tem as duas frases: um tutor; subagente só para extração, visão e diagrama, e nenhum deles na V1. O plano da V1 repete: tutor textual, um agente, sem subagentes.

O `learn` mostra o desenho rejeitado para o protocolo de fonte fechada: o researcher apura fato na web, e o quiz devolve o gabarito na hora. A arquitetura usa esse repositório como contraste operacional, não como especificação.

Hermes saber delegar não cria um segundo Learning_OS. [ADR-004](ADR-004-hermes-runtime-substituivel.md) mantém o runtime substituível. [ADR-001](ADR-001-nucleo-e-pacotes-de-dominio.md) impede que cada matéria vire outro agente.

## Alternatives Considered

- Um agente por papel pedagógico (diagnosticador, examinador, crítico, gerador de item) dentro do turno da V1.
- Researcher web como autoridade do curso com materiais fornecidos.
- Trazer extração, visão ou autor de diagrama para o caminho crítico da V1.
- Deixar o tutor da V1 chamar subagentes porque o runtime oferece delegação.
- Fundir o verificador numérico num agente que “julga se o aluno entendeu”.

## Consequences

O turno de estudo da V1 é uma chamada de tutor mais checagens locais. Não há orquestração para depurar no aceite. Extração de figura real continua sendo a sondagem anterior ao núcleo, como ferramenta de ingestão, não como agente da sessão.

O custo é que visão e diagrama ficam de fora da V1 mesmo quando a página tem figura. Se a extração falha, o bloco fica `visual_unresolved` ou `extract_incomplete`. Não se abre um subagente no meio do turno para “completar” a fonte.

Multi-agente como fase seguinte não está marcado. Permanece fora até o núcleo passar. Este ADR não escolhe essa fase.

## Rejected / Deferred Alternatives

Não se adota, na V1, subagente de extração, visão, diagrama ou pesquisa. Não se adota researcher como evidência de fonte. Não se marca a fase em que o autor de diagrama entra. Quando entrar, a saída já nasce com classe de figura, e nunca como `original_source_figure` se foi gerada ou reconstituída. Ver [ADR-009](ADR-009-classes-de-figura.md).

## Related Documents

- [agent-and-model-architecture.md](../architecture/agent-and-model-architecture.md)
- [learning-os-architecture.md](../architecture/learning-os-architecture.md)
- [harness-specification.md](../architecture/harness-specification.md)
- [learning-os-v1.md](../plans/learning-os-v1.md)
- [ADR-001](ADR-001-nucleo-e-pacotes-de-dominio.md)
- [ADR-004](ADR-004-hermes-runtime-substituivel.md)
- [ADR-009](ADR-009-classes-de-figura.md)

## Validation / Risk

Não há experimento pendente para decidir se a V1 tem um ou vários tutores: o aceite já é um tutor, sem subagentes. O risco prático é a implementação plugar delegação do runtime porque ela existe. O contrato recusa isso no caminho crítico.

A sondagem de extrair uma figura real testa a ingestão, não um subagente de visão. O ciclo renderizar-e-olhar do diagrama é pós-V1 e não tem resultado neste workspace.
