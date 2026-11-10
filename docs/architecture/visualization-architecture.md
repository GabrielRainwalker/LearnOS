# Visualização

Classes de figura, artefato e render. Proveniência geral: [source-ingestion-and-provenance.md](source-ingestion-and-provenance.md). Quem pode gerar diagrama: [agent-and-model-architecture.md](agent-and-model-architecture.md).

## Quatro camadas

Não se misturam:

1. Representação interna: brief ou grafo.
2. Artefato: Mermaid, SVG, PNG, imagem extraída.
3. Renderização na UI.
4. Asset original da fonte.

Quem grava a classe do asset é o Learning_OS, não o runtime.

## Classes

Obrigatórias onde a figura aparece:

- `original_source_figure`: bytes extraídos da fonte, com locator. É evidência visual. Não é uma legenda escrita pelo modelo.
- `reconstructed_figure`: deriva de uma figura original, liga a ela e lista o que mudou.
- `ai_generated_figure`: nasce de um brief, liga a esse brief e aos claim ids. Não aparece como figura do livro.

Figura gerada não herda credencial visual de figura original.

Na evidência, figura liga por `illustrates`. `supports` a partir só da figura não é permitido. Figura sozinha não satisfaz `common` para uma proposição textual. Se o conceito depende da figura e só o texto foi extraído, o status é `visual_unresolved`. Não se gera um diagrama “equivalente” e se segue como se a fonte estivesse completa.

Legenda é evidência textual separada.

## O que a V1 mostra

Superfície textual. Classe da figura e status de sustentação aparecem como texto curto junto do asset, quando houver asset. UI rica de diagramas fica fora do caminho crítico.

A V1 não inclui o autor de diagrama nem o ciclo de inspeção visual. Extração de uma figura real é sondagem anterior ao núcleo: se a confiança vier `failed`, a página real não entra no aceite e o corpus escrito à mão segue. Ver [../plans/learning-os-v1.md](../plans/learning-os-v1.md).

## Mermaid, SVG e o ciclo de inspeção

**Decisão de arquitetura, pós-V1:** adotar do `learn` o ciclo renderizar e olhar, só para artefato gerado, e a regra de não desenhar quando uma equação já carrega a ideia.

O maker não decide o que ensinar. Recebe um brief mínimo. Renderiza. Olha o artefato. Corrige até o desenho dizer o que o brief diz. Erro de seta ou de rótulo é falha mesmo que a sintaxe seja válida. A saída publica a classe `ai_generated_figure` ou `reconstructed_figure`, nunca `original_source_figure`.

Mermaid para relação e fluxo. SVG quando a posição e a geometria importam. PNG é o artefato visto, quando o ciclo de inspeção existir, para o que se verificou ser o que se mostra.

Não é requisito o vault Obsidian nem wikilink. O `learn` pede LaTeX porque o log era Obsidian. Aqui o requisito é capacidade de renderizar notação, não aquele aplicativo.

Subagente de diagrama só quando um pacote de domínio pedir representação espacial e não houver figura original suficiente. Isso não é a V1.

## Renderização

A UI mostra o asset com a classe visível. Durante a tentativa fechada, vista de fonte e vista de síntese ficam ocultas, figuras inclusas. Uma figura de síntese ou um diagrama gerado no meio da tentativa vaza o modelo, do mesmo modo que um resumo.

Notação matemática da V1 precisa ser legível no tutor textual. O verificador da V1 compara grandezas numéricas; não certifica que um desenho é verdadeiro.
