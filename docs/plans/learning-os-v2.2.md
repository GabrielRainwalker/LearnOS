# Learning_OS — Plano da V2.2: adaptativo e auditável

**Data:** 2026-11-19. **Base:** `learning-os-v2.1.0` (`main` @ `b067bff`; `develop` tem a mesma árvore).
**Fonte do escopo:** `docs/plans/learning-os-pos-v2.md` §3 (faixa V2.2) e §19 (matriz V2.2).
**Fora da V2.2:**
- a trilha W;
- orçamento e roteamento de modelo (V2.3);
- tudo o que exige uma chamada paga nova sem limite de custo (decisão D2 abaixo).

## 1. Objetivo

O harness passa a aprender com os erros do aprendiz sem decidir por conta própria:

- reconhece um erro que se repete numa mesma habilidade e o mostra como hipótese, nunca como rótulo;
- quando a lacuna se confirma, recusa começar um alvo que depende dela, deixando todo o resto livre;
- oferece uma microlição derivada e um reteste fechado para fechar a lacuna;
- deixa contestar o diagnóstico e o bloqueio sem apagar histórico;
- mostra o mapa de pré-requisitos;
- o tutor passa a saber quais trechos da fonte pertencem ao alvo (lacuna da V2.1).

**Critério dominante** (plano pós-V2 §4): fonte verificável e decisões auditáveis. Toda decisão do harness (bloquear, desbloquear, oferecer remediação) gera um registro com o motivo e as tentativas que a sustentam.

## 2. Paralelismo

A V2.1 deixou a base pronta:

- comandos por trilha (`commands/{data,sources,course}/`);
- migrações em arquivos;
- despacho ciente de conflito (S-53);
- recuperação de spec já mergeada (S-66).

A V2.2 cria a trilha `commands/adaptive/` na S-67 e reserva os números de migração. Workers: 4 nas ondas com 4 specs prontas, 3 nas demais.

**Gargalo novo previsto:** `src/core/policy.ts` e `src/core/controller.ts`. O bloqueio (S-72), a remediação (S-73) e a contestação (S-74) mexem no começo de um alvo. Por isso ficam numa cadeia de deps, não em paralelo.

## 3. Ondas

```
onda 0  S-67 fonte do alvo p/ tutor ┃ S-68 hook context generalizado ┃ S-69 habilidades e relações no catálogo
onda 1  S-70 erros recorrentes      ┃ S-71 /map   (ambas registram em commands/adaptive/index.ts: o S-53 serializa)
onda 2  S-72 lacuna confirmada + bloqueio com exploração livre
onda 3  S-73 microlição + reteste   ┃ S-74 contestação de diagnóstico e bloqueio   (ambas editam gaps-sync.ts: o S-53 serializa)
onda 4  S-75 cenários UAT da V2.2 (review)  →  UAT humana H6  →  release v2.2.0
```

São 9 specs, com 5 no caminho crítico (S-69 → S-70 → S-72 → S-73 → S-75).

## 4. Specs

| id | título | camada | arquivos principais | mig. | deps |
|---|---|---|---|---|---|
| S-67 | Target sources reach the tutor: `study_status.sources` and a `source_outline` tool (ids, locators, page), blocked while hidden; creates the `commands/adaptive/` lane | E | `tools/source-outline.ts` (new), `tools/study-status.ts`, `commands/adaptive/index.ts` (new) | — | — |
| S-68 | `context` hook drops every block with `details.learningOsHidden: { kind }` (`source`, `figure`, `expected_solution`); `learningOsSource` stays as an alias | E | `hooks.ts`, the tools that tag details | — | — |
| S-69 | Transversal skills and typed relations in the catalog: `skills[]` per target; `relations[]` with `prerequisite` (= today's `deps`), `deepening`, `application` | P | `src/packs/catalog.ts`, `src/core/types.ts`, the two `catalog.json` | — | — |
| S-70 | `recurring(diagnosis, skill)`: the pattern across unaided closed attempts in distinct sittings, as a revisable hypothesis; shown in `study_status` and in `/progress` | N + estado + E | `src/core/recurrence.ts` (new, pure), `learner-store.ts`, `commands/adaptive/progress.ts` | — (skills come from the stored `target_json`) | S-69 |
| S-71 | `/map`: text tree of a course or discipline from catalog relations, with ✓ met / ⚠ gap marks | E | `commands/adaptive/map.ts`, `src/core/map.ts` (new, pure) | — | S-69 |
| S-72 | Confirmed gap and pedagogical block: per D1, a target whose prerequisite has a confirmed gap is refused by `/study`/`/next` with the reason; every other study stays free; every block and unblock is logged | N + estado + E | `src/core/gaps.ts` (new), `policy.ts`, `learner-store.ts`, `commands/study.ts`, `commands/course/next.ts` | learner 0006 (`gap_events`) | S-70 |
| S-73 | Remediation: a microlesson as a derived target (`derivePractice`) with lineage to the gap; the retest is a new closed execution; passing it closes the gap | N + I + E | `src/core/remediation.ts` (new), `derived-practice.ts`, `commands/adaptive/remediate.ts` | learner 0007 (`remediations`) | S-72 |
| S-74 | Contest a diagnosis or a block: `/contest --diagnosis` already exists; an upheld contest re-evaluates the gap and the block without deleting attempts or events | N + E | `src/core/contest.ts`, `gaps.ts`, `commands/contest.ts` | — | S-72 |
| S-75 | V2.2 scenarios in `uat:auto` (10.x–12.x) and human item H6 | UAT | `scripts/uat/scenarios.ts`, `tests/uat/*` | — | S-71, S-73, S-74 |

**Reserva de migrações:** learner 0006 = S-72, 0007 = S-73. Nenhuma do evidence.

**Merge humano:** só a S-75, porque mexe em `scripts/`. As demais não tocam infra.

## 5. Fora da fila

| Item | Quem |
|---|---|
| H5 da V2.1: um dia de estudo com PDF próprio (`LEARN_OS/Learning_OS_v2_1_UAT_Checklist.md`), não executado antes do release v2.1.0 | Gabriel |
| Tag `learning-os-v2.1.0` em `b067bff` | Gabriel |
| Run live com Kimi K3 | Gabriel |

## 6. Decisões (Gabriel, 2026-11-19)

- **D1 — Lacuna confirmada.** Mesmo diagnóstico na mesma habilidade em 2 tentativas fechadas sem ajuda (dica `none`/`H0`, item não marcado), em 2 sessões de estudo distintas.
  - Só `sem_modelo` e `sem_acesso` confirmam lacuna; `sem_execucao` e `sem_selecao` ficam como hipótese.
  - Uma contestação aceita retira a tentativa da contagem.
  - A lacuna fecha com o reteste aprovado (S-73) ou quando a contagem cai abaixo do limiar por contestação (S-74).
  - Todo evento de abrir ou fechar lacuna é registrado em `gap_events`, com as tentativas que o sustentam.
- **D2 — Classificação automática de PDFs:** adiada para a V2.3.
- **D3 — Monitoramento invisível:** adiado.

## 7. Estado (2026-11-19)

- As specs S-67…S-75 estão escritas e na fila, todas `pending`. Fora das cadeias de deps, só sobram duas sobreposições de arquivo: S-70/S-71 (`commands/adaptive/index.ts`) e S-73/S-74 (`gaps-sync.ts`). O S-53 serializa as duas.
- O paralelismo real da V2.2 fica na onda 0 (3 specs). O resto é uma cadeia, porque bloqueio, remediação e contestação mexem no mesmo estado.
