# ADR-001 — Núcleo único e pacotes de domínio

## Status

Accepted

## Context

O material de origem descreve vários domínios: matemática, física, programação, e um esboço mais fraco para engenharia e línguas. O repositório `learn` organiza o ensino como uma skill geral mais subagentes (researcher, mermaid-maker, svg-maker). O Compasso, ao contrário, trata excesso de categoria como algo que não cabe na sessão e reduz o controlador ao que é operável.

Sem uma fronteira explícita, a implementação tende a um de dois extremos: um agente independente por matéria, cada um com estado e protocolo próprios, ou um tutor genérico sem formato de tentativa, verificador nem o que o hint não pode revelar.

## Decision

O Learning_OS tem um núcleo compartilhado e pacotes de domínio carregados pelo mesmo tutor.

O núcleo é dono do que não muda com a matéria: alvo com verbo, formato e retenção (`descartar` | `consultar` | `fluente`); bloco mínimo até dar para tentar; tentativa com a fonte fechada; diagnóstico nos quatro gargalos; uma ação por turno; gates de maestria.

Um pacote de domínio é política e ferramenta, não outro agente e não outro estado. Ele define o formato válido da tentativa, o verificador quando o domínio tem checagem determinística, os slots exigidos por aquele tipo de alvo, o que o hint e o enunciado de seleção não podem revelar (`hidden_cues`), e as representações que o alvo pede.

A V1 carrega somente o pacote de cristalografia quantitativa: dhkl cúbico, Lei de Bragg, θ e 2θ, com o fixture `ponder_bragg_2theta`. Os outros pacotes permanecem descritos na arquitetura e fora do caminho crítico.

## Why

A arquitetura já registra essa fronteira em [domain-specialization.md](../architecture/domain-specialization.md) e no mapa do sistema. O pacote acrescenta verificador e slots porque o Compasso trata uma conversa paralela por categoria como inexecutável na sessão. O tutor de um domínio não reimplementa alvo, tentativa fechada, uma ação e gates.

O custo conhecido é vazamento genérico se o pacote estiver ausente ou frouxo, por exemplo tratar código como redação. A mitigação, quando o pacote existe, é recusar a tentativa cujo formato o domínio não cumpriu.

O trecho de finanças em `Learning OS_test.docx` está marcado, nas fontes do desenho, como não prescrito. Não vira pacote. Línguas estão quase ausentes nos documentos de origem; a arquitetura as deixa como hipótese, sem protocolo inventado.

## Alternatives Considered

- Um agente independente por matéria, com estado e loop próprios.
- Um tutor genérico, sem política de domínio.
- Colocar programação, física, engenharia, línguas ou finanças no caminho crítico da V1.
- Fazer o pacote abrir uma quinta conversa, além do verificador e dos slots.

## Consequences

O mesmo harness, o mesmo estado e o mesmo contrato de turno servem a todos os pacotes. Testar o núcleo no caso de cristalografia não prova o capítulo inteiro de matemática, nem os outros domínios. O manual das primeiras semanas, no que pede explicar, fazer, variar e selecionar sem pista, continua especificação mais larga que o aceite da V1.

A complexidade fica no conteúdo do pacote, não numa malha de agentes. Um pacote frouxo deixa o tutor cair no comportamento genérico; por isso a V1 só carrega o pacote cujo verificador e cujo fixture já estão descritos.

## Rejected / Deferred Alternatives

Não se adota agente por disciplina. Não se adota tutor sem formato, verificador e `hidden_cues`. Não se inventa agora o pacote de línguas, nem se promove finanças a domínio. Programação, física e engenharia ficam fora do caminho crítico até o núcleo da V1 passar. A fase seguinte deles não está escolhida.

## Related Documents

- [learning-os-architecture.md](../architecture/learning-os-architecture.md)
- [domain-specialization.md](../architecture/domain-specialization.md)
- [harness-specification.md](../architecture/harness-specification.md)
- [learning-os-v1.md](../plans/learning-os-v1.md)
- [ADR-006](ADR-006-quatro-gargalos.md)
- [ADR-007](ADR-007-um-tutor.md)

## Validation / Risk

O risco a observar na V1 é o pacote de cristalografia estar frouxo: formato de tentativa que aceita prosa no lugar de fórmula e conta, ou hint que entrega dhkl, θ ou 2θ. Isso se vê no fixture e no verificador numérico, não num segundo domínio.

Pacote ausente só vira risco quando outro domínio for carregado. Não há evidência, neste workspace, de que o núcleo já tenha sido executado com mais de um pacote.
