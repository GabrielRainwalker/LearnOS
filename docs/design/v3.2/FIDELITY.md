# Fidelidade V3.2 — o que cada área renderiza

Uma linha por tela de `docs/design/v3.2/`. A coluna **Área** diz qual módulo de
`web/public/areas/` pinta a tela; **Diferença proposital** registra o que muda em
relação ao desenho, sempre com o motivo.

| Tela do desenho | Área na tela real | Diferença proposital |
|---|---|---|
| Estrutura geral (menu, 3 colunas) | `shell.js` + `app.js` | O menu mostra as onze áreas da V3.2; a coluna de contexto ganhou o bloco "o que é esta área" para nunca ficar vazia. |
| Início | `areas/inicio.js` | O guia de primeiro uso é derivado do estado real (modelo, rotina, material) em vez de fixo no desenho. |
| Primeiro uso | `areas/inicio.js` | Os quatro passos usam os mesmos componentes de formulário; "Pular por enquanto" e "Dispensar guia" são botões quiet. |
| Estudar · capítulo | `areas/estudar.js` + `app.js` | A conversa continua sendo a coluna principal; as abas Capítulos/Revisar/Investigar usam `.tabs`, e a pergunta em aberto usa `.radio-card`-like `.study-option` para caber no painel. |
| Estudar · investigar | `areas/estudar.js` | As quatro avaliações aparecem como lista, não como cartões clicáveis, porque a avaliação é conduzida pelo tutor no chat. |
| Fim de atividade | `areas/estudar.js` | Os números vêm do harness (slots, revisão, erros); o desenho mostrava valores de exemplo. |
| Biblioteca | `areas/biblioteca.js` | O editor de capítulos mantém a classe `library-chapter-editor` e os campos agora usam `.field`/`.input`. |
| Caderno | `areas/caderno.js` | A busca e os filtros usam `.field`; a lista de notas usa `.list-row` e as fórmulas continuam no KaTeX (S-143). |
| Progresso | `areas/progresso.js` | As sub-abas são links (hash) dentro de `.tabs`; as barras usam `.progress-bar` em vez do desenho estático. |
| Revisões | `areas/revisoes.js` | O interruptor "Incluir revisões de concursos" usa `.switch`, com o estado no hash (`?concursos=1`). |
| Percursos | `areas/percursos.js` | O filtro de disciplina é o select compartilhado (S-146); o mapa continua em SVG com os tokens. |
| Configurações | `areas/config.js` | "Dois computadores" e "Aparência" preservam os textos e comandos da V3.2; todo campo tem rótulo acima e dica abaixo. |
| Concursos | `areas/concursos.js` | O seletor, as abas e os cartões usam `.field`, `.tabs` e `.card`; o simulado entra em modo foco, como na S-134. |
| Concursos · estudar | `areas/concursos.js` | As duas formas de procurar fonte usam `.radio-card`, com a opção de busca desabilitada e o motivo visível. |
| Idiomas | `areas/idiomas.js` | O idioma é um `.field` com select; a sessão e o vocabulário usam `.list-row`. |
| Português | `areas/idiomas.js` | A redação usa `.textarea`; o texto fechado e as perguntas seguem a S-159. |
| Aprofundar | `areas/aprofundar.js` | As fontes e a síntese usam `.card`, `.chip` e `.notice`; os locais de cada afirmação continuam obrigatórios. |
