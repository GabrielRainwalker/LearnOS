# ADR-003 — Estado pedagógico fora da memória conversacional

## Status

Accepted

## Context

O runtime previsto, Hermes, tem sessão, memória automática e compressão de contexto. A arquitetura nomeia o risco: a compressão pode apagar que houve hint, e a memória automática pode alterar a fase. O transcript também é o lugar onde um tutor escreve “marca como fluente”, como no trecho Ponder.

Se alvo, tentativa, hint, fase e slots moram só nessa memória, um reinício ou uma compactação reescreve o fato pedagógico. O aprendiz volta a uma tentativa que o sistema já não sabe se foi ajudada.

## Decision

O estado pedagógico do aprendiz vive fora do transcript, da compressão de contexto e da memória automática do runtime.

O que autoriza avançar é registro estruturado, gravado antes de qualquer compressão e reapresentado no turno seguinte. O transcript pode guardar o trace do turno (fase, ação emitida, visibilidade, hint proposto, diagnóstico proposto, slots tocados, recusas, ids de claims, modelo, tokens, latência). Ele não é tentativa, não é evidência de fonte e não é evidência de maestria.

Na V1, um reinício no meio da tentativa restaura tentativa, diagnóstico, hint level e slots. É o que o aceite já escreve. Fase e visibilidade da fonte pertencem ao harness; o mapa recusa que a memória automática as reescreva. O plano da V1 não lista esses dois campos na frase de reinício, e este ADR não acrescenta esse teste ao aceite.

A loja de evidência das fontes é outro armazenamento, também fora da conversa. Ela não é evidência de que o aprendiz sabe. Agenda, quando existir, também é registro estruturado; persistir agenda é pós-V1, e a V1 recusa criá-la sem fluência concedida pelo harness.

## Why

[learner-state.md](../architecture/learner-state.md) já fixa que maestria não existe só dentro da memória da conversa. O mapa do sistema repete a proibição de guardar maestria só na memória conversacional. [ADR-002](ADR-002-harness-escreve-maestria.md) diz quem escreve o slot. Este ADR diz onde o registro mora, para que a troca de runtime em [ADR-004](ADR-004-hermes-runtime-substituivel.md) não leve o estado junto com a sessão.

O aceite da V1 lista tentativa, diagnóstico, hint level e slots como o que sobrevive ao reinício. Isso é consequência direta do trecho em que o crédito de fluência aparece só como frase no fim do turno.

## Alternatives Considered

- Usar o transcript como fonte de verdade e reconstruir hint, fase e slots a partir dele.
- Deixar a memória automática ou a compressão do Hermes guardarem o progresso.
- Guardar maestria apenas numa skill ou num resumo que o runtime reescreve.
- Tratar a loja de evidência das fontes como se fosse o modelo do aprendiz.

## Consequences

Persistência, reinício e teste de harness passam a ter um objeto explícito, separado dos logs de sessão e dos resultados de benchmark. O corpus das fontes continua material de curso, sem pipeline de republicação.

O custo é um armazenamento a mais, e a disciplina de reentrar o estado no turno em vez de confiar no que a sessão ainda “lembra”. SQLite aparece como candidato porque já existe no ecossistema Hermes. Não é a decisão de motor. O contrato é relacional para alvo, tentativa, claim e agenda, e blobs por hash para PDF, imagem e texto extraído.

O documento de estado ainda nomeia `Evidence` dentro do capítulo do aprendiz para a evidência de fonte. O sentido operacional é o da loja de proveniência. Evidência de maestria é outro registro (`MasteryEvidence`). Este ADR não funde os dois nomes.

## Rejected / Deferred Alternatives

Não se adota transcript, compactação ou memória automática como fonte de verdade pedagógica. Não se escolhe aqui o motor relacional. Não se traz a agenda espaçada para o aceite da V1.

## Related Documents

- [learner-state.md](../architecture/learner-state.md)
- [learning-os-architecture.md](../architecture/learning-os-architecture.md)
- [source-ingestion-and-provenance.md](../architecture/source-ingestion-and-provenance.md)
- [ADR-002](ADR-002-harness-escreve-maestria.md)
- [ADR-004](ADR-004-hermes-runtime-substituivel.md)

## Validation / Risk

Falta executar, fora deste documento, um reinício no meio da tentativa e uma compactação de contexto com um stub que responde “marca como fluente”. O resultado exigido pelo plano da V1 é restauração de tentativa, diagnóstico, hint level e slots, com a fluência ainda vazia.

Não há medição, neste workspace, de quanto a compressão de um Hermes instalado de fato descarta. A decisão não depende dessa medição: o estado estruturado é gravado fora dela de qualquer modo.
