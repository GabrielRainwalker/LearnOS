# ADR-024 — Migração da interface para React, uma área por vez, começando por Revisões

## Status

Accepted (2026-12-29, Gabriel). A execução espera o portão de entrada do plano V4.0.

## Context

- `web/public` tem cerca de 26 mil linhas de JS à mão, com versões próprias de lista, menu, diálogo e chips. Teclado, foco e acessibilidade de cada uma são mantidos por nós.
- O Gabriel quer chegar a React + Tailwind + shadcn/Base UI aos poucos. Sugeriu começar talvez por Estudar.
- A pesquisa de 29/12 recomendou não migrar agora e medir antes.
- Sobreposição e espaçamento não se resolvem trocando de stack. Quem pega isso é o check `browser (chromium)` (S-274, S-275).

## Decision

1. Migrar por área, nunca numa reescrita total. O servidor, a extensão do Pi e o `src/` ficam como estão.
2. A primeira área é **Revisões** (piloto) e a segunda é **Estudar**. Se o primeiro passo falhar, dá para saber se o problema é a fundação ou a tela, sem atrapalhar o estudo.
3. Nada de migração entra na fila antes do portão de entrada: S-272 a S-278 mergeadas, `browser (chromium)` obrigatório, e cerca de uma semana de estudo real com o tutor funcionando.
4. Ordem completa, riscos, regras e critério do piloto: `docs/plans/learning-os-v4.0.md`.

## Consequences

- Por algum tempo convivem duas formas de escrever tela. O PR que migra uma área apaga o código antigo dela.
- Passa a existir uma etapa de build em `web/`, que o atalho precisa esconder.
- Se dois critérios do piloto falharem, o PR é revertido e esta decisão é revista antes de Estudar.
