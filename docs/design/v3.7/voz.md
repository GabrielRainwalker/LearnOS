# Como o Learning_OS fala — guia de voz (V3.7)

Vale para todo texto que o Gabriel lê: avisos (`ctx.ui.notify`), telas do site, cartões, rótulos e mensagens de erro.
O terminal lê os mesmos avisos, então a regra vale lá também. A diferença é que o terminal mostra a linha de ação (ver "Ações") com o comando.

Referência visual: canvas "Learning_OS V3.7 — editorial calmo" (https://claude.ai/artifact/6tjx4o1qEeaW5xVmy985Vq), prancha "Tipografia e cores".

## Regras

1. **Nenhum comando no meio da frase.**
   - Errado: "Concurso não existe. Use /concurso list."
   - Certo: "Não encontrei esse concurso." + ação "Ver concursos".
   - Quem executa é o botão. O texto explica o que aconteceu e o que dá para fazer.
2. **Nenhum termo interno.**
   - Fora do texto: ids (`ponder-bragg-2theta`, `draft-3f2a`), nomes de campo (`targetId`, `hintLevel`, `sourceVisibility`), nomes de módulo (`helper`, `rubric`, `setting`, `phase`, `slot`, `catálogo` no sentido de tabela interna), diagnósticos em código (`sem_modelo`…), nomes de provedor em forma de id (`moonshotai/kimi-k3`).
   - Quando o detalhe técnico ajuda a resolver um problema, ele vai para "Detalhes técnicos" (ver abaixo), nunca para a frase principal.
3. **Datas como gente fala.** "hoje", "ontem", "quinta, 17 de dezembro". Nada de `2026-12-17`.
4. **Dinheiro com vírgula.** "US$ 3,40", como `formatUsd` (`src/core/budget.ts`).
5. **Frases curtas, voz ativa, sem jargão.** Primeira frase: o que aconteceu. Segunda (opcional): o que fazer.
6. **Erro não é culpa do aluno.** "Não consegui ler o PDF" em vez de "PDF inválido".
7. **Um botão principal por bloco.** O resto é link ou botão discreto.

## Ações e detalhes técnicos

Um aviso tem até três partes, separadas por quebra de linha:

```
Não encontrei esse concurso.
↳ Ver concursos: /concurso list
⋯ concurso pedido: enade-2025
```

- **Frase:** texto simples, sem comando.
- **Ação (`↳ `):** rótulo e comando. O site mostra um botão com o rótulo e roda o comando. O terminal mostra a linha como está.
- **Detalhe técnico (`⋯ `):** id, caminho, código de erro. O site mostra recolhido em "Detalhes técnicos". O terminal mostra a linha como está.

No código das extensões, use sempre os helpers de `extensions/learning-os/notice.ts` (`notice`, `action`, `technical`). Nunca escreva `↳` ou `⋯` à mão.

## Glossário: termo interno → palavra do site

| Interno | No site |
|---|---|
| target / alvo | objetivo, ou o nome do capítulo/conteúdo |
| slot `closed_production` | responder sem o livro |
| slot `new_item_execution` | aplicar em um caso novo |
| slot `later_retrieval` | lembrar em outro dia |
| slots em geral | etapas (`SLOT_LABELS` de `web/public/areas/estudar.js` passa a usar as três frases acima, S-241) |
| prefixo "Learning_OS: " nos avisos | sai. O aviso já aparece como aviso do Learning_OS |
| sem_modelo / sem_acesso / sem_execucao / sem_selecao | `DIAGNOSIS_LABELS` de `web/views/material-history.ts` |
| helper (visão, capítulos, rubrica, síntese…) | o que ele faz: "a leitura do PDF", "a separação em capítulos", "a correção automática", "o resumo" |
| hint H0…H3 | dica (primeira, segunda…) |
| source hidden / visible | livro fechado / livro aberto |
| draft | rascunho |
| bank | banco de questões |
| edital draft | rascunho do edital |
| phase | etapa da sessão (entender, praticar, revisar) |
| budget | limite de gasto |
| session suspended | sessão pausada |

## Onde comando ainda aparece

- Na paleta (Ctrl K), que é o lugar dos comandos.
- Na ajuda de uso do terminal ("Uso: …"), sempre dentro de `technical(...)`.
- Nas linhas de ação (`action(...)`).
