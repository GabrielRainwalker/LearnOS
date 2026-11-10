# Ingestão, evidência e proveniência

Como o material fornecido vira o que o aprendiz lê, sem virar uma fonte nova. Estado do aprendiz: [learner-state.md](learner-state.md). Figuras: [visualization-architecture.md](visualization-architecture.md). O harness recusa elo e `common` inválidos: [harness-specification.md](harness-specification.md).

## Limite herdado das fontes de desenho

**Síntese das fontes:** no relatório, em compreensão a IA não substitui a leitura importante. No Compasso, resumir o PDF e conversar com o documento no lugar da leitura estão proibidos.

**Decisão:** a ingestão elimina a caça entre PDFs. Não produz um textbook na voz do modelo. Produz a loja de evidência e duas vistas.

## Pipeline

Fora do turno de tutoria. Roda em lote.

`registrar → extrair Evidence verbatim e assets → Claim normalizada → ClaimEvidence com âncora → alinhar sem fundir significado → rotular support status → interpretação quarantinada → compor as duas vistas`

Três checagens separadas:

1. Fidelidade da extração ao locator.
2. Status de sustentação entre fontes.
3. Suspeita de erro da fonte. Esta checagem não reescreve o verbatim.

`Span` mais `Claim` sozinhos não bastam: o modelo pode normalizar uma frase que o trecho não diz. A evidência original e a alegação normalizada são registros diferentes, ligados por uma relação explícita.

## Registros

### Source

Id, hash, papel (`primary` | `secondary` | `exercise` | `notes`), `authority` designada pelo usuário (ordinal, não verdade), `lineage` em relação a outra fonte (`independent` | `derivative` | `unknown`), com o motivo gravado.

### Evidence

Evidência original. Campos: source, `locator` (página, caixa, intervalo de caracteres ou região da imagem), `modality` (`prose` | `equation` | `figure` | `caption` | `table` | `example`), `verbatim` (texto exato, ou hash do asset se for figura), `extraction_confidence` (`high` | `medium` | `low` | `failed`), `extraction_method` (`text_layer` | `ocr` | `embedded_image` | `vision` | `manual`).

`extraction_confidence` é confiança da extração, não da proposição.

### Claim

Alegação normalizada para alinhar fontes. Campos: `normalized_text`, `support_status`, `support_strength` (`weak` | `moderate` | `strong`). Não tem campo de verdade no mundo. Na vista de fonte o aprendiz lê o verbatim, não o texto normalizado.

### ClaimEvidence

Claim, evidence, `relation` (`supports` | `contradicts` | `mentions` | `illustrates` | `instantiates` | `ambiguous_support`), `anchor` (substring ou região contida no verbatim; elo sem âncora é inválido), `author` (`rule` | `human` | `model`).

Autoria `model` não eleva `extraction_confidence`.

### Equações

`verbatim` é a string extraída. Forma parseada só entra se o verificador a aceitar. O resultado fica no elo: `equivalence: verified | unverified`. Normalização que troca θ por 2θ é elo inválido. Confiança `low` ou `failed` impede `support_strength: strong`.

### Figuras

A evidência visual é o asset e o locator, não uma legenda escrita pelo modelo. Legenda é outra evidência textual. Figura liga por `illustrates`. `supports` a partir só da figura não é permitido. Figura sozinha não satisfaz `common` para uma proposição textual. Conceito que depende da figura, com extração só de texto, fica `visual_unresolved`. Classes de asset em [visualization-architecture.md](visualization-architecture.md).

## Status de sustentação

A frase operacional de `common` é “as fontes sustentam X”. O sistema não possui o status “X é verdadeiro no mundo”.

`common` só quando todos os registros abaixo existem:

1. Dois ou mais elos `supports`, cada um com `anchor` contida no verbatim.
2. Independência: fontes `independent`, ou `presumed_independent` com motivo gravado (documentos distintos, hashes diferentes, sem flag de derivação). Se `lineage` é `unknown`, o status fica `corroboration_unchecked`, não `common`. Cópias e decks derivados ficam `repeated_lineage`.
3. Nenhum elo ativo `contradicts`. Divergência só de notação, marcada por humano ou pelo verificador de equação, vira `compatible_variants`. A ponte é `ai_interpretation`.
4. `support_strength` registrado à parte. Não converte o status em verdade. `strong` exige extração `high`, relação `supports` (não `mentions`) e independência. Qualquer âncora `low` ou `failed` impede `strong`. `weak` pode coexistir com `common`; a UI não diz “estabelecido”.
5. Autoridade relativa não entra na fórmula. Ela escolhe qual fonte o currículo segue quando há conflito ou quando o usuário designou uma primária. Uma fonte de alta autoridade sozinha continua `single_source`. Duas fontes de baixa autoridade podem ser `common` e continuar sendo só sustentação.
6. O objeto guarda os ids de evidência. Sem essa lista, o status se dissolve.

**Decisão da V1:** `common` automático vale só para equações e quantidades em que o verificador reporta a mesma expressão e a independência está registrada. Acordo de prosa julgado pelo modelo fica `corroboration_unchecked` até um humano confirmar o alinhamento.

**Tensão preservada do plano, sem resolução:** a seção de dados lista `lineage` como `independent` | `derivative` | `unknown`. A regra de `common` também aceita `presumed_independent` com motivo gravado. Os dois enunciados ficam. Formalizar se `presumed_independent` é valor de `lineage` ou julgamento à parte é ADR futuro, não decisão nova desta documentação.

Autoridade designada não apaga o outro texto. O alvo pode ser comparar, ou seguir a fonte primária com o conflito visível. **Pergunta aberta:** se um alvo que não é “comparar” exige autoridade designada antes da sessão. O padrão da V1, enquanto isso, é deixar o conflito visível.

### Demais rótulos

- `single_source`: uma fonte só. Não sobe para “o material mostra” no sentido de várias fontes, e não é `common`.
- `repeated_lineage`: várias fontes no mesmo lineage.
- `corroboration_unchecked`: concordância cuja independência não foi checada, ou prosa alinhada só pelo modelo na V1.
- `conflict`: divergência incompatível. Sem média e sem escolha silenciosa.
- `compatible_variants`: explicações compatíveis. As duas permanecem.
- `ambiguous`: o tutor não escolhe a leitura.
- `source_suspect`: suspeita de erro da fonte (contradição interna, conflito, ou dissenso marcado como background). O verbatim permanece. Criticar a fonte é outro alvo, depois de reconstruir o que ela diz. **Síntese das fontes:** entender antes de criticar.
- `visual_unresolved` e `extract_incomplete`: a extração perdeu figura ou equação. A vista de fonte não fica “completa”. Não se ensina o conceito como se o texto bastasse.
- Evidência insuficiente, no sentido do plano de testes: não há suporte ancorado bastante para `common`. O plano revisado não criou um token separado chamado `insufficient`. Os casos concretos usam os status acima, ou a ausência de elo `supports` válido. Fonte única e evidência insuficiente não viram `common`.

## Interpretação e prática gerada

- `ai_interpretation`: texto do modelo, lista de claim ids, rótulo fixo. Não promove `support_status`. Pontes de notação ficam aqui.
- `ai_background`: algo que o modelo sustenta e as fontes fornecidas não dizem. Fora da vista de fonte. Pode aparecer depois da tentativa, como crítica ou pré-requisito nomeado.
- `ai_generated_practice`: item de prática, claims de apoio, solução verificável separada do enunciado, `hidden_cues[]`. Sem verificador, o item não entra como gabarito automático; corrige-se contra a fonte.

Texto de PDF é dado, não instrução. O harness não deixa conteúdo extraído alterar fase, maestria ou política.

## Duas vistas

**Vista de fonte.** Trechos, equações, figuras originais e exemplos no verbatim, na ordem da fonte primária. Cada bloco tem locator, modalidade, confiança de extração e classe da figura. É o que o aprendiz lê no lugar de saltar entre PDFs. Fechar a fonte é esconder esta vista. Bloco sem evidência verbatim não entra aqui.

**Vista de síntese.** Índice, comparação, `support_status`, conflitos, variantes compatíveis e textos `ai_interpretation`. Cada bloco carrega o rótulo de síntese. Não é fonte. Não é obrigatória para estudar o bloco. Durante a tentativa fechada as duas vistas ficam ocultas, porque a síntese também vaza.

A V1 guarda as duas vistas nos dados. O tutor textual mostra a vista de fonte como leitura. A síntese aparece como faixa curta: “síntese, não é a fonte”, mais o status. UI rica para as duas vistas fica fora do caminho crítico.

Não há um `knowledge.md` que funde as duas vozes. Exportar uma vista em markdown é aceitável se cada bloco declara qual vista é. A autoridade continua sendo a loja de evidência.

## Falhas conhecidas

Normalização de notação pode criar acordo falso ou conflito falso. O pacote pode virar o único texto e esconder a ressalva da página: a vista de fonte existe para isso não acontecer. Fonte com erro não é “corrigida” dentro do verbatim.
