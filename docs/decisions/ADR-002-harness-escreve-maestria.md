# ADR-002 — Só o harness escreve maestria

## Status

Accepted

## Context

No trecho `p_pdf_plan/ponder_test.txt`, o tutor encerra com “Marca como fluente e agenda a recuperação” depois de um acerto obtido sob hint. O `learn` revela o gabarito do quiz na primeira resposta. Os dois comportamentos tratam produção bem-sucedida, ou produção assistida, como se fosse domínio.

O Learning_OS precisa de um único escritor de maestria. Se o tutor, o transcript, a memória do runtime ou um segundo modelo puderem gravar fluência, o estado deixa de ser auditável e o caso Ponder se repete.

## Decision

Só o harness escreve evidência de maestria.

Maestria é o conjunto dos slots exigidos pelo alvo, todos preenchidos por tentativas unaided. Não há pontuação. O objeto que o tutor emite não tem campo `fluent`, `mastery` nem `is_true`. Prosa do tipo “marca como fluente” no transcript não altera slots.

Uma resposta certa preenche no máximo o slot daquela tentativa, e só quando a tentativa é unaided e está no formato do alvo. Tentativa com `hint_level` maior que `H0`, solução em `reveal`, ou o mesmo item que acabou de ser corrigido, não preenchem slot unaided novo.

`H0` (“pense de novo”) não é hint de conteúdo. A regra que recusa slot unaided começa acima de `H0`. O caso em que um hint de conteúdo produz um número certo e ainda assim não concede maestria está em [ADR-011](ADR-011-acerto-sob-hint-nao-e-maestria.md).

Na V1 o veto de fluência é o slot vazio. Um segundo modelo não veta maestria. Se os slots do alvo estão preenchidos, o harness não abre mais item daquele alvo, salvo pedido explícito do aprendiz. O harness recusa criar agenda quando a fluência não foi concedida. Persistir agenda é pós-V1.

## Why

[harness-specification.md](../architecture/harness-specification.md) e [mastery-and-evaluation.md](../architecture/mastery-and-evaluation.md) já separam proposta do tutor e escrita de estado. O tutor propõe a jogada. O harness transiciona, registra e recusa.

O Compasso distingue produção com a fonte fechada de fluência, e reserva recuperação espaçada ao que precisa ficar fluente. O relatório de desenho, na leitura já consolidada do mapa, separa desempenho com IA de conhecimento sem IA. O Learning_OS fica com a versão operável dessa separação: slot unaided, não escore.

O trecho Ponder é a evidência comportamental de que um tutor sem esse portão credita fluência cedo demais. A leitura numérica e o oráculo estão no documento de maestria; este ADR não os recalcula.

## Alternatives Considered

- O tutor grava fluência em prosa ou num campo do turno.
- Uma pontuação passa de um limiar e vira maestria.
- Qualquer resposta certa fecha o alvo.
- Acerto sob hint preenche o mesmo slot que uma tentativa unaided.
- Na V1, um segundo modelo audita cada frase e veta maestria.

## Consequences

O harness precisa conhecer hint vigente, visibilidade da fonte, resultado do verificador do domínio e o formato do alvo antes de escrever um slot. O tutor pode narrar um julgamento; essa narração não é o registro.

O custo é que parte do que “parece domínio” fica de fora de propósito: acerto assistido, aviso prévio de uma armadilha, alvo que já nomeia a fórmula e portanto não testou seleção. O aprendiz pode ter o número certo e o alvo continuar aberto.

A agenda espaçada e o parâmetro de três recuperações em sessões diferentes, citado pelo Compasso, não entram no aceite da V1. O controlador ainda tem a transição para `Schedule`; a V1 não persiste esse registro sem slots unaided preenchidos, e o fixture Ponder exige que nenhuma agenda seja criada.

## Rejected / Deferred Alternatives

Não se adota pontuação de maestria, quiz que mostra o gabarito na primeira falha, nem veto por um segundo modelo na V1. Não se trata o parâmetro de três recuperações como lei. Se ele continua o default depois da V1 permanece pergunta aberta, registrada no plano da V1, e não é decidida aqui.

## Related Documents

- [harness-specification.md](../architecture/harness-specification.md)
- [mastery-and-evaluation.md](../architecture/mastery-and-evaluation.md)
- [learner-state.md](../architecture/learner-state.md)
- [ADR-003](ADR-003-estado-fora-da-memoria-conversacional.md)
- [ADR-010](ADR-010-harness-e-julgamento.md)
- [ADR-011](ADR-011-acerto-sob-hint-nao-e-maestria.md)

## Validation / Risk

A regra em si é contrato do harness e pode ser testada sem LLM: injetar acerto sob hint, prosa de fluência e o número certo do fixture, e exigir slots vazios e agenda ausente.

O que continua dependente de modelo, quando houver modelo configurado, é o tutor emitir o hint sem entregar o resultado. Se o modelo falhar, a falha é regressão de prompt ou de modelo; ela não pode escrever o slot. Não há, neste workspace, execução automatizada desse teste.
