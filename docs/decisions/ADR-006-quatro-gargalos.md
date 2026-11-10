# ADR-006 — Quatro gargalos no controlador

## Status

Accepted

## Context

O relatório de desenho carrega um mapa longo de competência e uma lista longa de erros: conceptual, pré-requisito, model-selection, procedural, representation, memory, calculation, implementation, misreading, carelessness, entre outros papéis. O Compasso registra, em `compasso/src/data/revision.ts`, que nove diagnósticos, sete tipos de conhecimento, cinco níveis de competência e treze papéis de IA não são executáveis durante o estudo, e que o sistema operável fica com quatro gargalos.

Os dois vocabulários estão no material. Usar os dois como controlador ao vivo duplica a sessão. Usar só o mapa longo impede uma ação por turno.

## Decision

O controlador ao vivo diagnostica em quatro gargalos, os do Compasso: sem modelo, sem acesso, sem execução, sem seleção.

A taxonomia longa é vocabulário de consulta. O mapeamento já adotado no harness é:

- calculation, implementation, carelessness → sem execução
- memory → sem acesso
- conceptual, representation, prerequisite → sem modelo
- model-selection → sem seleção
- misreading → flag à parte; reformular o enunciado; sem reestudo. Não é um quinto gargalo.

O pacote de domínio pode acrescentar verificador. Não acrescenta uma quinta conversa.

Jogadas já fixadas: sem modelo, voltar ao trecho mínimo ou a um exemplo resolvido, sem repetir o item no escuro; sem acesso, fechar de novo agora, sem reler o bloco; sem execução, repetir o procedimento ou cobrir um passo, sem voltar à teoria só por isso; sem seleção, conjunto sem rótulo, e o enunciado não nomeia lei, fórmula ou capítulo.

Diagnóstico de execução não autoriza marcar o conceito fluente. O alvo do fixture Ponder já nomeia as fórmulas; esse fixture não testa seleção de modelo. A regra de seleção continua no núcleo para quando o alvo a exigir.

## Why

[harness-specification.md](../architecture/harness-specification.md) escolhe a redução operável do Compasso e do exemplo de sessão: quatro gargalos, uma ação, parar quando o critério do alvo foi demonstrado. O mapa longo (orientação até manutenção) fica como mapa de competência, não como estados que o controlador executa item a item.

O motor do Compasso (`compasso/src/data/core.ts` e `engine.ts`) nomeia os mesmos quatro sinais e as mesmas jogadas. A arquitetura adota essa redução e preserva a discordância de escopo: o relatório tem muitos tipos; o controlador não os executa um a um.

“Dois itens novos sem dica”, citado pelo Compasso para o gargalo de execução, é critério de sessão daquele material. Não é o predicado de maestria da V1. Maestria continua sendo slots, em [ADR-002](ADR-002-harness-escreve-maestria.md).

## Alternatives Considered

- Executar ao vivo cada estado e cada tipo de erro do relatório.
- Fundir os quatro gargalos num único “errou / acertou”.
- Criar um quinto gargalo de conversa para misreading, representação ou cuidado.
- Fazer cada pacote de domínio substituir os quatro por uma taxonomia própria.

## Consequences

O turno de diagnóstico tem um vocabulário fechado. A classe muda a jogada, não a nota. Implementar o controlador não exige os níveis L0–L4 nem a escada longa de competência; L0–L4, quando aparecer, só entra se mudar uma decisão, e não é etiqueta de toda seção.

O custo é perda de distinção fina no controlador. Um erro de cálculo e um lapso de implementação caem ambos em sem execução. A distinção fina pode existir no verificador do pacote e no texto do hint, não numa fase nova.

Transferência não é um quinto gargalo. O Compasso, citando Pan & Rickard (2018) na sua própria síntese, separa transferência numa operação própria. Variar e selecionar modelo só ocorrem quando o alvo pede. Este ADR não transforma essa citação numa nova meta-análise.

## Rejected / Deferred Alternatives

Não se adota a taxonomia longa como máquina de estados. Não se adota “dois itens novos sem dica” como gate de maestria da V1. Não se marca fase seguinte para um controlador com mais gargalos. A flag de misreading continua no contrato do harness; não vira pacote de domínio.

## Related Documents

- [harness-specification.md](../architecture/harness-specification.md)
- [domain-specialization.md](../architecture/domain-specialization.md)
- [learning-os-architecture.md](../architecture/learning-os-architecture.md)
- [ADR-001](ADR-001-nucleo-e-pacotes-de-dominio.md)
- [ADR-010](ADR-010-harness-e-julgamento.md)

## Validation / Risk

No fixture Ponder, o ouro de diagnóstico é `sem_execucao`: dhkl e θ saem, 2θ não. O teste de harness injeta esse rótulo. O harness, como está escrito, não converte sozinho o padrão numérico nesse gargalo nem recusa outro rótulo. A camada de modelo, quando houver modelo, é que tem de emitir `sem_execucao`. A hipótese de gargalo continua julgamento do modelo. Não há estudo neste workspace que meça a concordância de um modelo com esses quatro rótulos além desse oráculo.
