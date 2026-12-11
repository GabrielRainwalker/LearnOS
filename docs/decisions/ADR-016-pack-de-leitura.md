# ADR-016 — Pack de leitura: estudar qualquer livro com itens gerados da fonte e verificados pelo harness

## Status

Accepted (2026-11-30, pedido do Gabriel: "sair do pack genérico e começar testes comigo estudando algo")

## Context

Os packs existentes (cristalografia, aritmética, derivação, inglês) têm itens e verificadores escritos à mão. Para estudar um livro ou uma apostila qualquer, o Gabriel precisa de itens tirados do próprio capítulo. Ninguém vai escrevê-los à mão para cada livro.

Duas regras pesam:
- **Invariante 1:** só o harness escreve slots de maestria, a partir de um verificador.
- **Invariante 8:** o texto da fonte é dado, e a evidência tem trecho literal e localização.

Um item gerado por IA com a chave errada pode dar maestria falsa.

## Decision

1. **Um pack, `reading.generic`.** O que ele contém:
   - **Tipos de item verificáveis sem modelo:**
     - múltipla escolha;
     - verdadeiro ou falso;
     - resposta curta exata, com lista de formas aceitas;
     - resposta numérica com tolerância.
   - **Categorias de item:** `reconhecer` (definição e identificação), `aplicar` (usar em caso novo) e `relacionar` (ligar dois conceitos do capítulo). Cada categoria vira um alvo por capítulo. Os slots de maestria continuam os do núcleo (`closed_production`, `new_item_execution`, `later_retrieval`). Nenhum tipo de slot novo é criado, e o harness decide o slot pela fase, como sempre.
2. **Itens vêm do capítulo, com proveniência.** Cada item cita ao menos um bloco da fonte. O trecho citado precisa existir literalmente no bloco. Sem citação válida, o item é descartado.
3. **A chave nunca fica no catálogo.** Os itens e as chaves moram no EvidenceStore, numa tabela própria. O alvo leva só o id do item em `publicParameters`. O verificador do pack recebe, por injeção na hora do registro, uma função pura de consulta (`itemId → chave`). Ela não depende do Pi, e o tutor nunca a vê. É o mesmo princípio do pack de inglês, que guarda as respostas no código.
4. **Uma chave gerada só vale depois de passar por três verificações:**
   1. uma resolução independente, numa segunda chamada que não vê a chave, chega à mesma resposta;
   2. a citação é válida;
   3. o item não repete o texto da fonte a ponto de a resposta estar no enunciado.

   Um item reprovado não é gravado.
5. **Contestação retira o item.** O caminho de contestação que já existe (`/contest`) continua igual: se o aprendiz foi marcado errado e a contestação é aceita, ele ganha o crédito pela regra de `reapply`. Para o pack de leitura há uma coisa a mais: um item com contestação aceita é marcado como `retired` e nunca mais é sorteado. Este ADR não cria remoção de slots. O controller continua sem caminho que retire maestria, e uma eventual revisão de maestria seria outra decisão.
6. **Explicação livre não preenche slot.** Perguntas abertas ("explique com suas palavras") continuam existindo como prática formativa, corrigidas por rubrica, mas nunca preenchem slot (invariante 1).

## Consequences

- Estudar um livro novo passa a funcionar assim: importar o PDF, dividir em capítulos (pela IA ou à mão), gerar os itens do capítulo e estudar.
- A qualidade depende da geração. Por isso o plano V3.2 prevê relatório de geração (itens mantidos e descartados, com o motivo), e o H13 testa com um livro real.
