# Learning_OS V3.6 — plano: acabamento, design e trabalho em paralelo

**Data:** 2026-12-14. **Base:** V3.5 no develop (S-209…S-218). **Decisões:** ADR-021.

## 1. Pedido

Gabriel (14/12): "analise melhorias no projeto e no UI, inclusive no design, criando specs para os workers, de forma paralela se possível".

## 2. O que a análise achou

### Site

O site foi aberto em 1440×900, com as 11 áreas lidas uma a uma.

| Onde | Problema |
|---|---|
| Moldura | Cabeçalho com 213 px de altura: modelo, estado, avisos de provedor, conexão e tema empilhados. Uma faixa laranja vazia no topo (o banner de versão da S-217, visível sem texto). A coluna da direita tem 300 px com uma frase só. Avisos antigos continuam na conversa ("o modelo escolhido (moonshotai/kimi-k3) ainda não está disponível"). O console mostra como erro os 409 e 423, que são estados normais. |
| Início | Em "Continuar de onde parou" aparece o alvo de exemplo da aritmética ("Determine o total de fósforos"). "Esta semana" mostra só travessões. Não há rotina e nenhum convite para criar uma. |
| Exemplos | Os catálogos de demonstração (Cristalografia/Ponder, Aritmética, Inglês, Espanhol) aparecem em Percursos, Revisões, Aprofundar e nos filtros. Uma disciplina aparece pelo id: "an-introduction-to-mechanics". |
| Revisões | Ids crus ("callister-4-5-cap1-reconhecer"), data ISO ("2026-12-10T20:01:05.923Z"), botões "retomar" e "recuperar" sem explicação, linha do calendário repetida. |
| Percursos | Página com 3.093 px: lista de todos os alvos com ids crus. |
| Aprofundar | Nomes internos de vaga ("faltam os slots closed_production, new_item_execution"). Alvos de "LIST OF EXAMPLES" aparecem como assuntos. |
| Configurações | Página com 3.602 px e 82 botões, sem navegação interna. **Defeito:** todo modelo aparece "sem preço", porque o catálogo enviado ao navegador não leva o `cost` do models.json. |
| Concursos | Dois seletores de "Concurso" na mesma tela. Seletor nativo "Perfil: default". "começar simulado" não tem o estilo de ação principal. A aba Provas mistura simulado, perfis, bancos e importação. |
| Idiomas | Campo "Transcrição (caminho)" pede que o aprendiz digite o caminho de um arquivo. |
| Caderno | Mostra só "o caderno fecha junto com a fonte", sem explicar nem oferecer nada. |
| Progresso | Já coberto pela S-219: códigos "sem_modelo" e "US$ 1.25". |

### Projeto

- **Arquivos-gargalo:** `web/public/app.js` (2.957 linhas), `web/server.ts` (2.869), `web/views/index.ts` (2.030, um `switch` com 36 casos) e `web/command-map.ts`. Quase toda spec de tela mexe neles. Por isso as specs se serializam ou entram em conflito, como aconteceu entre S-199/S-200, S-210/S-212 e S-215/S-217. **Sem dividir esses arquivos, não há paralelismo real.**
- **Sessão parada fecha tudo.** O treino diagnóstico ficou aberto por dias e manteve a fonte fechada no sistema inteiro: sem capa, sem caderno, "treino em andamento" no topo.
- **Uma sessão do Pi para todos os materiais.** A S-211 usou o plano B, mas o Pi 1.5.2 tem `new_session` no RPC (docs/rpc-commands.md). Hoje o tutor ainda vê a conversa do outro livro.
- **Capítulos de sumário já criados** (LIST OF EXAMPLES etc.) ficaram com perguntas e alvos.
- **CI:** o teste de relógio do simulado (S-141) é instável no Windows. O job do Windows continua não obrigatório. A versão no `package.json` ainda é `2.1.0-dev`.

## 3. Estratégia de paralelismo

O agendador roda até 3 workers (`--workers N`) e nunca põe na mesma onda duas specs que listam o mesmo arquivo (`planWaves`). Por isso:

1. **Onda A** divide os arquivos-gargalo, sem mudar comportamento.
2. **Onda B** traz as specs de área, cada uma presa aos arquivos da sua área: o seu `areas/<área>.js`, o `areas/<área>.css`, a `views/<área>.ts`, as rotas `routes/<área>.ts`, o mapa `command-map/<área>.ts` e o teste próprio. Assim elas rodam juntas.
3. **Onda C** fecha a versão com o UAT.

| Onda | Specs | Paralelo |
|---|---|---|
| A | S-220 (cliente), S-221 (servidor, views e mapa), S-219 (Progresso), S-231 (sessão parada), S-234 (CI, versão e sobra da S-204) | 5 juntas, arquivos disjuntos |
| B | S-222 moldura · S-224 Início · S-225 Revisões · S-226 Percursos · S-227 Aprofundar · S-228 Configurações · S-229 Concursos · S-230 Idiomas e Caderno · S-232 sessão do Pi por material · S-233 limpar capítulos de sumário | 10 sem arquivo em comum; com `--workers 5`, 2 ondas |
| C | S-235 UAT V3.6 e H17 | sozinha |

Para rodar mais rápido: `npm run queue -- run --workers 5`. Cada worker é um contêiner Docker, então 5 pedem uns 10 GB de RAM livres. Se a máquina sofrer, volte para 3.

Conferido por script em 14/12: dentro de cada onda, nenhuma spec lista um arquivo de outra. Os únicos arquivos compartilhados ficam entre a onda A e as specs da onda B que dependem dela. O número S-223 não foi usado.

## 4. Regras de design (para todas as specs de área)

As regras moram em `docs/design/v3.6/regras.md` (S-222). O ajudante de teste `tests/web/helpers/design-rules.ts` (S-220) as confere em cada área:

1. Nenhum id cru, código interno, data ISO ou "US$ 1.25" no texto da tela.
2. No máximo uma ação principal (botão cheio) por cartão.
3. Nenhum `<select>` nativo fora do `ui.js`.
4. Página com mais de dois cartões longos ganha subnavegação fixa (abas ou âncoras).
5. Estado vazio sempre com uma frase do porquê e uma ação.
6. Exemplos de demonstração fora das listas do aprendiz (`web/views/learner-filter.ts`, S-221).
