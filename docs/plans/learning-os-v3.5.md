# Learning_OS V3.5 — plano: cada material no seu lugar

**Data:** 2026-12-11. **Base:** V3.4 fechada (S-197…S-203, mais S-205…S-208). **Decisões:** ADR-020.

## 1. O pedido (Gabriel, 11/12)

"A aba Biblioteca tá uma bagunça; se eu colocar outro livro deve virar uma zona, assim como a aba Estudar. Estudar um livro é um histórico, outro livro é outro, concurso outro. A única coisa em conjunto são os erros recorrentes do tipo básico; os específicos ficam no dado material, o histórico e o erro."

O que vimos no navegador:
- A Biblioteca é uma lista única com todos os capítulos de todos os livros abertos.
- O livro de Mecânica aparece com o título "fonte" e mostra 23 capítulos, incluindo CONTENTS e INDEX.
- A aba Estudar é só a conversa, sem dizer de qual material é.

## 2. O que já existe por baixo

- Cada alvo de capítulo carrega o livro (`Target.sourceIds`, `chapterTargetId(sourceId, ord, …)`).
- Tentativas, diagnósticos, vagas e lacunas ficam por alvo, na LearnerStore.
- Os padrões recorrentes (S-70) são calculados por habilidade transversal (S-69).

A mudança é de organização das telas e das views. Nenhuma regra pedagógica muda.

## 3. Estrutura

| Área | Como fica |
|---|---|
| Biblioteca | Estante: um cartão por material, com título, tipo, progresso, último estudo e uma miniatura da 1ª página. O cartão abre `#/biblioteca/<sourceId>`, com as abas Capítulos, Perguntas, Figuras e Histórico, mais o menu ⋯. Sumário, índice, prefácio etc. ficam em "outras seções", recolhidas. |
| Página do material › Histórico | Sessões, tentativas, diagnósticos e lacunas **deste** material, com data, capítulo e resultado. |
| Estudar | Começa com "continuar de onde parou": um cartão por material em andamento. Escolher um abre a sessão daquele material, e a coluna lateral mostra o histórico dele. Trocar de material troca de conversa. |
| Concursos | Já é separado por concurso: o histórico de simulados e treinos fica no concurso. Nada muda. |
| Progresso › Padrões que se repetem | O único lugar que cruza materiais. Mostra os diagnósticos recorrentes por habilidade transversal e em quais materiais apareceram. Na página de um material, só aparecem os padrões que o tocam. |

## 4. Specs

| Spec | O quê |
|---|---|
| S-209 | Estante e página do material: a view `materials`, a rota `#/biblioteca/<id>`, as abas, "outras seções" e o título de reserva (nome do arquivo) quando o PDF não tem título. |
| S-210 | Histórico do material: a view `material.history`, que lê a LearnerStore pelos alvos do material, nunca mostra chave nem texto da fonte fechada e é paginada. |
| S-211 | Estudar por material: os cartões "continuar", uma sessão de conversa por material e a coluna com o histórico do material. |
| S-212 | Padrões que se repetem: a seção em Progresso, que cruza materiais, e o filtro na página do material. |
| S-213 | UAT V3.5: a seção 25 do `uat:auto` e o H16, com dois livros e um concurso em uso no mesmo dia, sem misturar. |

**Ordem:** S-209 → S-210 → S-211. A S-212 pode andar em paralelo à S-210. A S-213 vem por último.

Todas param em review, para eu conferir no navegador.
