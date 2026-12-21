# Learning_OS V3.8 — plano: polimento do site antes do teste com o tutor

**Data:** 2026-12-21. **Base:** develop em `f05365a` (V3.6, V3.7 visual, passe de método e passe de texto concluídos). **Pesquisa:** relatório "Polimento de interface do Learning OS" (entregue ao Gabriel em 21/12; notas em `research_notes/`, fora do repositório).

## 1. Pedido

Gabriel (21/12), depois de abrir o site em 1440×900:

> "ainda tem coisas simples mas que incomodam [...] itens desalinhados, itens com nome do sistema tipo do backup [...] na aba progresso, cada fonte é tipo uma lista [...] não tem nada visual, a aba concurso abrindo em um específico, e não pedindo pra selecionar qual entrar dos já configurados [...] assim como itens um em cima do outro [...] vamos deixar o site o mais polido possível"

**Por que agora:** o teste de ponta a ponta com o tutor (Moonshot) precisa de um site que não atrapalhe. Sem isso, um erro do app pode ser confundido com um erro de método.

## 2. O que a auditoria achou

As 11 áreas foram abertas uma a uma no navegador do Gabriel, em 1440×900. Em cada uma, um script procurou slugs, datas ISO, nomes de arquivo, bytes, termos internos, selects nativos e botões fora de padrão.

### Moldura (todas as áreas)

- **Botão "Contexto" duplicado:** o cabeçalho tem dois `#context-toggle`, com o mesmo id. Na tela aparece "Contexto / Contexto": o "/" é o botão da barra de comandos, visível entre os dois.
- **Subtítulo cortado:** o subtítulo da área termina em "…" ("Edital, objetos de conhecime…").
- **Coluna da direita sem conteúdo próprio:** ocupa ~25% da largura e só repete o subtítulo. Exceção: Estudar, onde mostra "Próximo passo".
- **Faixa de comandos crus no pé da área:** botões em minúsculas que repetem comandos de terminal.
  - Revisões: "recuperar", "rotina", "próximo".
  - Percursos: "próximo".
  - Biblioteca: "biblioteca", "cobertura".
  - Origem: os `view.actions` das views, pintados em `#area-actions` pelo roteador.
- **Rota desconhecida:** cai em Estudar sem aviso. Exemplo: `#/configuracoes` em vez de `#/config`.
- **Selects nativos:** sete, todos fora da direção editorial:
  - Disciplina (Biblioteca, Revisões, Percursos);
  - Idioma;
  - Modelo do tutor;
  - Trocar de concurso;
  - Perfil.

### Por área

| Área | Problema |
|---|---|
| Início | As ações do bloco Concurso quebram em alturas diferentes ("estudar o mais fraco" / "treinar o mais fraco" / "edital"). "Hoje · sem plano" fica num cartão vazio ao lado do convite para definir a rotina. |
| Estudar | "1 revisão esperando · ver revisões" encosta na borda esquerda, sem margem. "Escolher outro material" é uma lista com marcadores e botões colados ao texto. A conversa mostra o id do modelo: "o modelo escolhido (moonshotai/kimi-k3)". |
| Aprofundar | Botões ocupando a largura toda ("Conversa livre", "Investigar"). A palavra interna "fluente · liberado". |
| Biblioteca | O botão "…" fica sobre a capa. Títulos cortados ("An Introduction to Me…"). A área de soltar arquivos é só texto. |
| Caderno | "ligadas ao alvo": termo interno. O aviso de fonte fechada é o único conteúdo. |
| Concursos | Abre direto num concurso. O título aparece duas vezes (página e cartão). Seções em texto corrido: "15 questão(ões)". Trocar exige um select. |
| Idiomas | Select nativo. Código "en" num campo. Título em inglês ("Listening") ao lado de "Escuta". "0 cartão(ões) vencido(s)". O formulário de novo trecho fica sempre aberto. |
| Percursos | "detalhes técnicos" flutua fora do cartão. "Relações entre conceitos" fica vazia. |
| Progresso | **Onze abas.** "Tudo" usa `<details>` sem estilo (triângulos soltos). O Portfólio é uma lista de contadores zerados. Estudo é uma lista de texto por fonte: o título é o slug, os capítulos de front matter aparecem (CONTENTS, PREFACE, INDEX), e cada linha diz "reconhecer 0/0 · aplicar 0/0 · relacionar 0/0". Nada visual; não escala com mais fontes. |
| Revisões | "ATRASADA 11 DIAS" colado ao título do material. **Defeito:** em Lembretes, os controles viram texto corrido, porque `dedupeCalendarLine` reescreve o `textContent` do bloco. O switch e os botões somem: "learning-os.icsAtualizar sozinho…". |
| Configurações | Ver o detalhamento abaixo. |

**Detalhamento de Configurações:**
- **Linha da chave desalinhada:** rótulo, "configurada · …qpRl", campo, "Salvar", "trocar" e "remover" quebram em três linhas.
- **"adicionar chave" duas vezes**, além de citar "models.json".
- **Rotina:** sete cartões estreitos com "sem estudo ·" e pontos soltos.
- **Backups:** nomes de arquivo, "290816 bytes" e "pre-migration".
- **Página longa:** as seções todas em sequência, apesar do menu lateral.

## 3. O que a pesquisa recomenda

O relatório "Polimento de interface do Learning OS" traz as fontes. Resumo:

- **Progresso em três níveis:** coleção → material → capítulo.
  - Na visão geral, uma linha por material. Ela tem uma faixa de células, uma por capítulo, num único matiz que escurece por etapa; diz "7/12 em aplicar" e mostra o próximo passo.
  - "Para relembrar" aparece como um ponto sobre a célula, não como outra cor.
  - Os contadores ficam no detalhe.
  - Sem XP, sem sequência de dias como número principal, sem percentual único que misture as três etapas.
  - O custo fica num rodapé discreto.
- **Vários itens do mesmo tipo:** lista primeiro, com "Continuar: \<último\>" no topo.
  - Cada item tem endereço próprio e uma trilha "Concursos › nome".
  - Trocar vira atalho secundário.
  - Com nenhum item, o estado vazio tem uma frase e um botão.
- **Configurações:** menu lateral com uma seção por vez.
  - Cada seção é uma lista de linhas rótulo / valor / ação, com a ação alinhada à direita.
  - Chave: "Testar" e "Salvar"; a chave nunca volta a aparecer; "⋯" leva a Trocar e Remover.
  - Backups por dia, com o motivo em linguagem comum. O nome do arquivo fica num detalhe, e restaurar cria antes um backup "Antes de restaurar".
  - Rotina: uma linha por dia, com liga/desliga e horário.
- **Controles:**
  - Para poucas opções, chips ou radios no lugar do select nativo; para listas longas, uma lista própria com teclado.
  - Alvo mínimo de 24 px (44 px nas ações principais).
- **Checklist automatizável:** a varredura de texto procura slugs, ids, nomes de arquivo, bytes, "(ões)", texto colado, rótulos duplicados e botões em minúsculas. Roda em `node:test` com o DOM real da S-255. Geometria e axe ficam para uma etapa com Playwright, fora deste plano.

## 4. Specs

| Spec | O quê | Arquivos principais | Deps |
|---|---|---|---|
| S-256 | Moldura: um botão Contexto, sem "/" no cabeçalho, subtítulo inteiro, coluna da direita só com conteúdo próprio, página "não encontrada", faixa de ações sem comandos crus | `shell/header.js`, `shell/context.js`, `shell/router.js`, `app.css` | — |
| S-257 | Controles compartilhados: chips de escolha, lista de seleção, chip de estado, menu "⋯", formatadores (bytes, dia relativo, plural) | `ui.js`, `components.css` | — |
| S-258 | Progresso: visão geral visual por material, detalhe por capítulo, seis abas | `views/progresso.ts`, `areas/progresso.js`, `areas/progresso.css` | S-257 |
| S-259 | Concursos: índice → detalhe, trilha, títulos sem repetição | `views/concursos.ts`, `areas/concursos.js`, `areas/concursos.css` | S-257 |
| S-260 | Configurações 1: uma seção por vez, modelo, chaves | `areas/config.js`, `areas/config.css` | S-257 |
| S-261 | Configurações 2: rotina por linhas, backups legíveis, orçamento, lembretes | `areas/config.js`, `areas/config.css`, `views/config.ts` | S-260 |
| S-262 | Revisões: linha da revisão alinhada, Lembretes com controles de verdade | `areas/revisoes.js`, `areas/revisoes.css`, `views/revisoes.ts` | S-257 |
| S-263 | Biblioteca e Caderno | `areas/biblioteca.js`, `areas/biblioteca.css`, `areas/caderno.js`, `areas/caderno.css` | S-257 |
| S-264 | Estudar e Início | `areas/estudar.js/.css`, `areas/inicio.js/.css` | S-257 |
| S-265 | Aprofundar, Idiomas e Percursos | `areas/{aprofundar,idiomas,percursos}.js/.css` | S-257 |
| S-266 | Varredura de polimento em todas as áreas (texto) | `tests/web/polish-scan.test.ts` | S-255, S-256…S-265 |

**Ondas:**
- **Primeira:** S-256 e S-257 correm juntas.
- **Segunda:** S-258, S-259, S-260, S-262, S-263, S-264 e S-265 têm arquivos disjuntos e correm em paralelo com `--workers 5`.
- **Depois:** S-261 sai depois da S-260, e a S-266 fecha.

**Revisão:** todas as specs param em review (`auto-merge: false`). São telas, então o planejador confere cada uma no navegador antes de pedir o merge.

## 5. Fora deste plano

- Playwright, axe-core e comparação de imagens no CI. Exigem Chromium no sandbox e mexem em `docker/` e `.github/`, então ficam para um plano próprio.
- Modo escuro e telas de celular.
- Mudanças no método (ADR-022, ADR-023) ou no tutor.

## 6. Aceite humano (depois da S-266)

Gabriel abre o site em 1440×900 e confere, área por área:

1. Nenhum nome de arquivo, slug, id, "bytes" ou "(ões)" na tela.
2. Nenhum botão sozinho em minúsculas no pé da área.
3. Nenhum select nativo.
4. Progresso responde em cinco segundos "onde estou em cada material".
5. `#/concursos` pede para escolher.
6. Configurações mostra uma seção por vez e as linhas alinhadas.

Depois disso vem o teste com o tutor (H17), quando a conta Moonshot tiver saldo.
