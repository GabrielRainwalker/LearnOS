# ADR-014 — Figuras de estímulo em questões

## Status

Accepted (2026-11-29, pedido do Gabriel: "as figuras serão necessárias em questões do livro que as têm e em questões da aba concursos")

## Context

Questões de prova (ENADE, concursos) e exercícios de livro muitas vezes só podem ser respondidos com a figura, a tabela, o circuito ou o código impresso junto do enunciado. No ENADE de 2026, que o Gabriel estudou com bancos montados à mão, isso aconteceu várias vezes. Quando a figura faltou, a questão ficou irrespondível. A q14 de 2023, que perdeu o código Haskell, foi um exemplo.

Duas regras já existentes parecem impedir isso:

- **Invariante 3.** Com a fonte fechada, a ferramenta de leitura é bloqueada e os blocos de fonte são retirados do contexto.
- **ADR-009.** Figuras da vista de fonte ficam ocultas durante a tentativa fechada.

Essas regras protegem a **recuperação**. O aprendiz não pode ler a resposta na fonte enquanto tenta lembrar. Uma figura que **faz parte do enunciado** não é a fonte sendo estudada: ela é o próprio item, como o texto da pergunta.

## Decision

1. **Nova noção: figura de estímulo.** É uma figura ligada a uma questão específica, que o aprendiz precisa ver para responder. Ela é parte do item e não da vista de fonte.
2. **Questões de banco (provas, concursos, listas).** As figuras declaradas no banco (`figures` no JSON, ou recortadas pelo construtor de banco) são de estímulo por construção. Durante um simulado ou uma prática do banco, o harness libera **somente as figuras ligadas à questão atual**. Todas as outras figuras, inclusive as de outras questões do mesmo banco, seguem a regra da fase.
3. **Classe (ADR-009).** A figura de uma prova é `original_source_figure`. A fonte é o PDF da prova e o locator é a página. Recorte não muda a classe. Se a imagem for redesenhada, ela é `reconstructed_figure` e liga à original.
4. **Figuras de livro em questões do tutor.** Uma figura do livro só vira estímulo com a fonte fechada quando o aprendiz a aprova como estímulo, por comando ou na interface. A aprovação vale para aquela figura e fica registrada. O tutor nunca decide sozinho mostrar uma figura da fonte durante a recuperação. Antes de aprovar, o aprendiz vê a figura com a fonte aberta. A aprovação afirma que a figura não entrega a resposta da questão.
5. **Gabarito e pistas (invariante 4).** A legenda de uma figura de estímulo é tratada como texto do enunciado. Ela nunca pode conter o valor esperado nem uma `hiddenCue`. O construtor de banco descarta legendas que repetem o gabarito.
6. **Modelo.** A figura de estímulo vai para o modelo do tutor somente quando o modelo aceita imagem. Mesmo assim, durante o simulado o tutor continua recebendo apenas `[resposta registrada]`. Ele não comenta a figura antes da entrega.

## Consequences

- A política ganha uma função pura: dada a fase, a questão atual e as ligações questão→figura, ela diz se uma figura é visível. `/figure`, a rota web de figuras e o hook `context` consultam essa função. Nenhum outro caminho libera figura.
- O fechamento da fonte (`/close`, revogação na web) continua apagando as cópias exportadas. Figuras de estímulo exportadas durante o simulado também são apagadas na entrega.
- Banco sem figura continua válido, e o aviso "ver prova original, p. X" continua sendo o fallback.
