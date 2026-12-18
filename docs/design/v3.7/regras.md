# Regras de design — Learning_OS V3.7

Estas regras valem para todas as telas do site e vêm do plano V3.6 §4, do canvas
"Learning_OS V3.7 — editorial calmo" (principalmente da prancha
"Tipografia e cores", em `docs/design/v3.7/Tipografia.dc.html`) e do guia de voz
em `docs/design/v3.7/voz.md`, aqui incorporado por referência.

O teste `tests/web/helpers/design-rules.ts` (`assertDesignRules`) confere a parte
mecânica destas regras em cada área.

## 1. Tipografia

- **Newsreader** (serifada) para títulos, perguntas e o texto do tutor.
- **Instrument Sans** (sem serifa) para a interface: menus, botões, rótulos e
  números.
- Título de página: Newsreader 34 px, peso 500, `letter-spacing: -0.015em`,
  como "Biblioteca" em `Tipografia.dc.html`.
- Leitura do tutor: Newsreader 19 px, altura de linha 1,6, como "Quando a folga
  é zero, qualquer atraso na atividade atrasa o projeto inteiro." em
  `Tipografia.dc.html`.
- Rótulos em caixa alta: sans 12 px, peso 600, `letter-spacing: .1em`, na cor
  `--label`, como "CONTINUAR DE ONDE PAROU" em `Tipografia.dc.html`.
- Números em tabelas e relógios usam `font-variant-numeric: tabular-nums`, como
  os horários da lista "Depois" em `Main.dc.html`.

## 2. Cores e superfície

- Só a paleta aprovada em `Tipografia.dc.html`: papel `#F7F3EA`, folha `#FFFDF8`,
  tinta `#1D2024`, texto secundário `#5E6168`, acento `#2A4A73`, atenção
  `#8A4B0F` sobre `#F5E7D0`, certo `#2F6B4F` e filete `#E0D8C8` (e os tokens
  equivalentes do tema escuro).
- Filetes separam; caixas só para o que pede ação agora.
  - Exemplo do canvas: em `Livro.dc.html`, as linhas de capítulos são separadas
    por filetes de 1 px, sem cartão em volta de cada uma.
  - Exemplo do canvas: em `Main.dc.html`, o cartão "Primeiro passo · 19:00" é o
    único bloco com caixa porque pede a ação "Começar a revisão" agora.
- Nada de fundo, borda ou cor fora dos tokens; espaçamento, cartões e botões
  usam os componentes de `web/public/components.css` (S-253).

## 3. Ação e hierarquia

- **Um botão principal por bloco.** O resto é link ou botão discreto.
  - Exemplo do canvas: em `Main.dc.html`, o bloco "Primeiro passo" tem um único
    botão cheio, "Começar a revisão"; "Deixar para amanhã" é um link discreto.
  - Exemplo do canvas: em `Estudar.dc.html`, o rodapé tem o botão principal
    "Enviar resposta" e os discretos "Pedir uma dica" e "Não sei responder".
- Cartão (`.card`) só para o que pede ação agora; listas longas usam filetes.
- Página com mais de dois cartões longos ganha subnavegação fixa (abas ou
  âncoras), como as seções de `Config.dc.html`.
- Estado vazio sempre traz uma frase do porquê e uma ação. Exemplo: a lista de
  revisões vazia de `Revisoes` deve dizer quando vence a próxima revisão e
  oferecer "ver calendário" (S-225).

## 4. Texto na tela

- Nenhum id cru, código interno, data ISO ou dinheiro com ponto decimal no texto
  visível. Exemplo errado: "ponder-bragg-2theta · 2026-12-10T20:01:05.923Z".
  Exemplo certo do canvas: "ENADE 2026 · Engenharia de Computação" e "US$ 3,40".
- Datas como gente fala: "hoje", "ontem", "quinta, 17 de dezembro", como "terça
  fica livre" em `Main.dc.html`.
- Dinheiro com vírgula: "US$ 3,40". Números de tabela podem ficar alinhados,
  mas o texto do aprendiz usa a vírgula.
- Sem `<select>` nativo fora de `ui.js`; o filtro de disciplina e o seletor de
  perfil usam o combobox compartilhado de `components.css`.
- Exemplos de demonstração ficam fora das listas do aprendiz
  (`web/views/learner-filter.ts`), salvo quando "Mostrar exemplos" está ligado.

## 5. Voz

Vale o guia completo em `docs/design/v3.7/voz.md`. Em resumo:

- Nenhum comando no meio da frase: quem executa é o botão; o texto explica o que
  aconteceu e o que dá para fazer. Exemplo do canvas: "As atividades sem folga
  são A, C e E." em `Estudar.dc.html`, sem `/study` na frase.
- Nenhum termo interno (ids, nomes de campo, diagnósticos em código, nomes de
  provedor em forma de id). O detalhe técnico vai para "detalhes técnicos".
- Erro não é culpa do aluno. Exemplo do canvas: "Não consegui ler o PDF", não
  "PDF inválido".
- Um botão principal por bloco; o resto é link ou botão discreto.

## 6. Moldura

- Menu `#menu` com 220 px: o wordmark "Learning_OS" em Newsreader no topo, os
  grupos **Estudo**, **Materiais** e **Metas** com rótulo em caixa alta,
  Configurações embaixo e, sob ele, a linha discreta "Tutor: Kimi K3" com o
  estado em palavras quando não está pronto e o ponto de conexão com tooltip.
- Sem barra de cabeçalho global. Cada área abre com seu cabeçalho de página:
  título em Newsreader de 34 px, uma linha de contexto e o botão "Buscar ou pedir
  algo · Ctrl K" à direita, que abre a paleta de comandos existente.
- A coluna lateral (`#context-column`, 300 px) só aparece quando tem algo para a
  área; sem conteúdo ela se esconde e a coluna principal cresce. Um toggle no
  cabeçalho mostra de novo e a escolha fica lembrada por área no `localStorage`.
- Exemplo do canvas: em `Main.dc.html`, o cabeçalho é uma linha só ("Boa noite,
  Gabriel · segunda, 14 de dezembro" + busca), e a coluna da direita traz
  "Concurso", "Continuar de onde parou" e "Esta semana", não uma frase solta.
