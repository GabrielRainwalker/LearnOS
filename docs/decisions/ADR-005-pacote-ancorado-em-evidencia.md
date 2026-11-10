# ADR-005 — Pacote do aprendiz ancorado em evidência

## Status

Accepted

## Context

O relatório de desenho, na síntese já adotada, diz que na compreensão a IA não substitui a leitura importante. O Compasso proíbe resumir o PDF e conversar com o documento no lugar da leitura. O `learn` manda verificar fato incerto com um researcher web e ensina a partir dessa apuração.

Num curso com materiais fornecidos, um resumo livre na voz do modelo apaga locator, conflito, figura que não entrou na extração e a diferença entre o que a página diz e o que o modelo acrescentou. O aprendiz passa a estudar um texto novo.

## Decision

A ingestão produz a loja de evidência e duas vistas. Não produz um textbook na voz do modelo.

A vista de fonte leva trechos, equações, figuras originais e exemplos no verbatim, na ordem da fonte primária, com locator, modalidade, confiança de extração e classe da figura. É o que o aprendiz lê no lugar de saltar entre PDFs. Bloco sem evidência verbatim não entra nessa vista.

A vista de síntese leva índice, comparação, status de sustentação, conflitos, variantes compatíveis e textos `ai_interpretation`, cada bloco com rótulo de síntese. Não é fonte. Não é obrigatória para estudar o bloco. Não entra na vista de fonte.

`Evidence` (verbatim no locator) e `Claim` (texto normalizado) são registros diferentes, ligados por `ClaimEvidence` com âncora contida no verbatim. Elo sem âncora é inválido. `ai_interpretation`, `ai_background` e `ai_generated_practice` não promovem o status de sustentação e não ocupam o lugar da fonte.

Durante a tentativa fechada as duas vistas ficam ocultas, porque a síntese também vaza. Fechar a fonte é esconder essas vistas, ação do harness e da UI.

A V1 guarda as duas vistas nos dados. A leitura do bloco é a vista de fonte. A síntese aparece como faixa curta, identificada como síntese. UI rica das duas vistas fica fora do caminho crítico.

## Why

[source-ingestion-and-provenance.md](../architecture/source-ingestion-and-provenance.md) já define o pipeline fora do turno: registrar, extrair evidência verbatim, normalizar claim, ancorar, rotular sustentação, quarentenar interpretação, compor as duas vistas. O mapa chama isso de pacote do aprendiz e recusa “textbook na voz do modelo”.

Três checagens permanecem separadas: fidelidade da extração ao locator, status de sustentação entre fontes, e suspeita de erro da fonte. A terceira não reescreve o verbatim.

Este ADR não reabre a álgebra de `common`. Essa álgebra já está no documento de proveniência, inclusive a regra da V1: `common` automático só para equação em que o verificador reporta a mesma expressão e a independência está registrada; prosa alinhada só pelo modelo fica `corroboration_unchecked`. Também já está lá que “as fontes sustentam X” não é o status “X é verdadeiro no mundo”. Concordância de fontes não é, por si, verdade no mundo.

## Alternatives Considered

- Um resumo livre, ou um `knowledge.md` que funde a voz da fonte e a voz do modelo.
- Conversar com o PDF no lugar da leitura.
- Tratar researcher web como autoridade do curso quando os materiais foram fornecidos.
- Ensinar pela claim normalizada e omitir o verbatim.
- Deixar a vista de síntese visível durante a tentativa fechada.

## Consequences

O aprendiz consegue ler o bloco sem abrir os PDFs, e ainda assim a autoridade continua sendo a loja de evidência. Exportar uma vista em markdown é aceitável quando cada bloco declara qual vista é.

O custo é o pipeline em lote, com locator, confiança de extração e âncora, em vez de uma chamada que “resume o texto”. Normalização de notação pode criar acordo falso ou conflito falso; por isso a V1 só automatiza `common` em equação verificada. Figura sozinha não sustenta claim textual. Conceito que depende de figura, com extração só de texto, fica `visual_unresolved` ou `extract_incomplete`, e não se ensina como se o texto bastasse.

Texto extraído é dado. O harness não deixa esse conteúdo alterar fase, maestria ou política. Esse limite já está na arquitetura; não é uma extensão deste ADR.

## Rejected / Deferred Alternatives

Não se adota resumo livre como pacote de estudo. Não se adota researcher web como evidência de fonte; se existir depois, o produto é `ai_background`.

Não se decide aqui se `presumed_independent` é valor de `lineage` ou julgamento à parte. O documento de proveniência mantém as duas formulações de propósito. Não se decide se, depois da V1, acordo de prosa pode virar `common` sem humano. Na V1, não pode.

Não se decide se um alvo que não é “comparar” exige autoridade designada antes da sessão. O padrão da V1, enquanto isso segue aberto, é conflito visível, sem fusão e sem apagar o outro texto.

## Related Documents

- [source-ingestion-and-provenance.md](../architecture/source-ingestion-and-provenance.md)
- [learning-os-architecture.md](../architecture/learning-os-architecture.md)
- [visualization-architecture.md](../architecture/visualization-architecture.md)
- [harness-specification.md](../architecture/harness-specification.md)
- [ADR-009](ADR-009-classes-de-figura.md)
- [ADR-010](ADR-010-harness-e-julgamento.md)

## Validation / Risk

A sondagem já prevista no plano da V1, extrair uma equação e uma figura de uma página real, é o teste desta decisão no material de verdade. Se a confiança vier `failed`, o aceite segue no corpus escrito à mão e a página real não entra.

Falta observar, nessa sondagem, extração que perde a equação ou a figura e um tutor que ainda ensina o resto como se o bloco estivesse completo. O status `visual_unresolved` / `extract_incomplete` existe para esse caso. Não há, neste workspace, resultado dessa sondagem.

Âncora no verbatim não impede, sozinha, uma claim normalizada com outro sentido. Por isso a V1 não trata acordo de prosa julgado pelo modelo como `common`.
