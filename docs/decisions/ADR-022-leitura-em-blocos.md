# ADR-022 — Leitura em blocos: ler um trecho, fechar, responder sobre ele, seguir

## Status

Accepted (2026-12-14, pedido do Gabriel: "na aba estudo é para aparecer os blocos de leitura e quais páginas ler antes das perguntas")

## Context

O método do projeto (documento "Sistema Operacional Adaptativo de Aprendizagem", ciclo de leitura) diz:

> ler um bloco conceitual → entender com a fonte → fechar a fonte → reconstruir → conferir → corrigir → praticar → próximo bloco → integração do capítulo.

O bloco não tem tamanho fixo: é uma unidade de sentido, de meia página a dez páginas.

O que o código faz hoje (verificado em 2026-12-14):

1. **A unidade é o capítulo inteiro.** `/study <fonte> --chapter n` (`commands/study.ts`) liga o primeiro alvo do capítulo ainda não cumprido, na ordem reconhecer → aplicar → relacionar.
2. **Na fase Input**, a coluna da fonte (`renderSourceColumn`, `web/public/areas/estudar.js`) mostra **todas** as páginas do capítulo, uma imagem por página.
3. **Quais páginas ler** só aparece se o tutor escrever. O skill pede que ele use `source_outline`, mas isso é texto livre do modelo: não há estrutura, destaque nem garantia.
4. **As perguntas** saem do pool do capítulo inteiro, por categoria (`reading.generic`, `varyItem`). Uma pergunta pode ser sobre a página 230 logo depois de uma leitura que parou na 215.

Os dados para fazer melhor já existem:
- cada item gerado cita blocos da fonte (`citations_json`);
- os blocos têm id `p<página>-<n>`, então cada pergunta sabe de que páginas veio.

## Decision

1. **Bloco de leitura** é um intervalo contíguo de páginas do capítulo, com as perguntas que citam aquele intervalo. É calculado de forma determinística a partir das citações, sem modelo:
   - ordenar os itens ativos pela menor página citada;
   - agrupar em sequência enquanto o grupo cobrir no máximo 8 páginas e tiver no máximo 4 itens;
   - os blocos cobrem o capítulo sem buracos: cada bloco começa na página seguinte ao fim do anterior (o primeiro, no início do capítulo), e o último vai até o fim do capítulo;
   - um item `relacionar` cujas citações caem em dois ou mais blocos vai para o **fechamento do capítulo**, que vem depois do último bloco;
   - **título do bloco:** a primeira linha de texto do intervalo, se ela parecer um título de seção (`^\d+(\.\d+)+\s+\S`, por exemplo "10.3 Folga das atividades"); senão "Páginas X–Y".
2. **O ciclo por bloco** usa a máquina de fases que já existe, sem fase nova:
   - Input com a fonte visível mostra só as páginas do bloco;
   - a instrução canônica do pack é "Leia as páginas X a Y" (o tutor pode acrescentar o foco, em uma ordem só);
   - "Terminei de ler" fecha a fonte (o mesmo caminho do `/close`);
   - as perguntas do bloco vêm só do pool daquele bloco.
   Quando o bloco acaba (perguntas respondidas ou pool esgotado), o próximo `/study` do capítulo começa o bloco seguinte.
3. **Maestria não muda.** Os alvos continuam por capítulo e categoria (ADR-016). Os slots continuam preenchidos pelo harness, pelas regras de sempre (invariante 1). O bloco só restringe o que se lê e de onde vem a pergunta. Um acerto num bloco conta para o alvo da categoria como qualquer acerto conta hoje.
4. **Visibilidade não muda.** Continua decidida pela fase (invariante 3). O bloco só reduz o intervalo de páginas mostrado enquanto a fonte está visível. O botão "Ver o capítulo inteiro" amplia a visão só durante o Input.
5. **Onde mora:** o cálculo fica em `src/ingestion/reading-blocks.ts` (puro). O bloco corrente da sessão vai em `publicParameters.block` do alvo ligado, como `itemId` já vai. Não há tabela nova: os blocos são recalculados das citações a cada `/study`. Assim, gerar mais itens num capítulo reorganiza os blocos sem migração.

## Consequences

- A aba Estudar passa a mostrar "Bloco 2 de 4 · Leia as páginas 214 a 219", com só essas páginas, e a lista de blocos do capítulo na coluna lateral (canvas V3.7, prancha "Estudar · bloco de leitura").
- Um capítulo sem itens gerados não tem blocos. O fluxo atual continua: o tutor indica as páginas e a coluna mostra o capítulo.
- Itens antigos sem citação válida (não deveriam existir, ADR-016 §2) ficam no fechamento do capítulo.
- Specs: S-244 (núcleo e extensão) e S-245 (tela).
