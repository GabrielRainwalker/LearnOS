# ADR-009 — Três classes de figura, com proveniência

## Status

Accepted

## Context

Figura de livro, desenho refeito a partir dela e diagrama pedido a um modelo não carregam a mesma autoridade. O `learn` gera Mermaid e SVG quando a ideia fica mais clara como desenho, e o log desse sistema assumia Obsidian. Se a saída gerada aparecer como figura da fonte, o pacote do aprendiz ganha uma evidência que a página não contém.

Isso se soma ao limite já adotado para visão: conceito que depende da figura, extraído só como texto, não está resolvido. Gerar um diagrama “equivalente” e seguir não restaura a fonte.

## Decision

Onde a figura aparece, a classe do asset é uma destas, gravada pelo Learning_OS e não pelo runtime:

- `original_source_figure`: bytes extraídos da fonte, com locator. É evidência visual. Não é uma legenda escrita pelo modelo.
- `reconstructed_figure`: deriva de uma figura original, liga a ela e lista o que mudou.
- `ai_generated_figure`: nasce de um brief, liga a esse brief e aos ids de claim. Não aparece como figura do livro.

Figura gerada não herda credencial visual de figura original. Na evidência, figura liga por `illustrates`. `supports` a partir só da figura não é permitido. Figura sozinha não satisfaz `common` para uma proposição textual. Se o conceito depende da figura e só o texto foi extraído, o status é `visual_unresolved`. Não se publica um diagrama equivalente e se segue como se a fonte estivesse completa.

Legenda é evidência textual separada.

A V1 é superfície textual. Classe e status de sustentação aparecem como texto curto junto do asset, quando houver asset. A V1 não inclui autor de diagrama nem ciclo de inspeção visual. Durante a tentativa fechada, figuras da vista de fonte e da vista de síntese ficam ocultas.

Quatro camadas não se misturam: representação interna (brief ou grafo), artefato (Mermaid, SVG, PNG, imagem extraída), renderização na UI, e asset original da fonte.

## Why

[visualization-architecture.md](../architecture/visualization-architecture.md) já separa as três classes e o que cada uma prova. [ADR-005](ADR-005-pacote-ancorado-em-evidencia.md) exige que a vista de fonte não ganhe bloco sem evidência verbatim; para figura, a evidência é o asset e o locator.

O ciclo renderizar, olhar e corrigir está descrito como decisão de arquitetura posterior à V1, adotada do `learn` só para artefato gerado, com a regra de não desenhar quando uma equação já carrega a ideia. O maker não decide o que ensinar. A saída pública é `ai_generated_figure` ou `reconstructed_figure`, nunca `original_source_figure`.

Não é requisito o vault Obsidian nem wikilink. O requisito de notação na V1 é que a matemática seja legível no tutor textual. O verificador da V1 compara grandezas numéricas; não certifica que um desenho é verdadeiro.

## Alternatives Considered

- Uma única classe “figura”, sem dizer se veio da página, se foi reconstituída ou se foi gerada.
- Tratar diagrama gerado como evidência visual da fonte quando a extração da página falhou.
- Permitir que figura, sozinha, sustente uma claim textual ou feche `common`.
- Exigir Obsidian, Mermaid ou SVG no aceite da V1.
- Deixar o runtime ou o maker gravar a classe do asset.

## Consequences

O leitor vê, no texto curto da V1, se está diante da página ou de um desenho do sistema. Reconstituição tem de apontar o original e o que mudou. Geração tem de apontar o brief e as claims.

O custo é recusar um atalho útil na aparência: completar uma extração ruim com um diagrama novo e continuar a lição. Extração de uma figura real é sondagem anterior ao núcleo. Se a confiança vier `failed`, a página real não entra no aceite e o corpus escrito à mão segue.

Subagente de diagrama só quando um pacote pedir representação espacial e não houver figura original suficiente. Isso não é a V1. Ver [ADR-007](ADR-007-um-tutor.md).

## Rejected / Deferred Alternatives

Não se adota selo único de figura. Não se herda credencial de `original_source_figure`. Não se inclui autor de diagrama, ciclo de inspeção, Mermaid ou SVG como produto da V1. Não se exige Obsidian.

PNG como artefato visto pelo ciclo de inspeção fica para quando esse ciclo existir. Não há esse ciclo na V1.

## Related Documents

- [visualization-architecture.md](../architecture/visualization-architecture.md)
- [source-ingestion-and-provenance.md](../architecture/source-ingestion-and-provenance.md)
- [agent-and-model-architecture.md](../architecture/agent-and-model-architecture.md)
- [ADR-005](ADR-005-pacote-ancorado-em-evidencia.md)
- [ADR-007](ADR-007-um-tutor.md)

## Validation / Risk

A sondagem de extração real é o teste da classe `original_source_figure`. Sem o resultado, não se sabe se uma página do material de cristalografia devolve a figura com confiança utilizável. A arquitetura já diz o que fazer se a confiança for `failed`: a página fica fora do aceite.

Não há inspeção visual executada sobre diagrama gerado. O verificador numérico da V1 não cobre esse vazio. Não se deve lê-lo como certificação de desenho.
