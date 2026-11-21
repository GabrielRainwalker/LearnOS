# Learning_OS — Plano da V2.3: tutor com orçamento e modelos medidos

**Data:** 2026-11-20. **Base:** `develop` @ `17739ba` (V2.2 completa: S-67…S-75 `done`, CI verde após reexecução, ver §1).
**Fonte do escopo:** plano pós-V2 §3 (faixa V2.3: §5.2, §6.2, §8, §10, §11.1) e §19 (matriz V2.3). Também entram a decisão D2 da V2.2 (classificação adiada para cá) e as duas correções da auditoria abaixo.

## 1. Auditoria da V2.2 (o que entrou e se está de acordo)

**Entregue.** As 9 specs foram mergeadas (#88–#96) com os 4 checks obrigatórios verdes nos heads.

**CI do `develop`.** No commit `17739ba`, o job `runtime (pi)` falhou. A causa foi o registry do npm: o `npm install` do Pi 1.5.2 adicionou só 1 pacote, e o teste não achou `dist/index.js`. O PR #96 tinha passado com o mesmo código. Reexecutei o job e ele passou. Não é defeito do código.

**De acordo com as specs e com D1:**
- `openGaps` só abre lacuna com `sem_modelo`/`sem_acesso`, com ≥2 tentativas qualificantes em ≥2 sessões, e respeita o evento `closed`.
- `blockingGaps` bloqueia só dependentes, nunca o próprio alvo.
- O reteste credita só o alvo derivado.
- A contestação aceita fecha a lacuna sem apagar nada; `gap_events` é só de acréscimo.
- `source_outline` nunca devolve texto e fecha junto com a fonte.

**Dois desvios (V2.2.1, onda 0 deste plano):**

1. **Regra de dependências violada.** `src/core/remediation.ts` importa `derivePractice` de `src/ingestion` em tempo de execução, e `DomainPack` de `src/packs`. AGENTS.md proíbe: `src/core` não importa nada fora de `src/core`. Já havia um precedente só de tipo, `controller.ts` → `DomainPack`. Nenhum teste pega isso hoje.
   - **Correção (S-76):**
     - a interface `DomainPack` passa para `src/core/pack.ts`, e `src/packs/pack.ts` a reexporta;
     - `planRemediation` vai para `src/ingestion/remediation.ts` e recebe a função `vary` em vez do pack;
     - um teste estático falha se qualquer arquivo de `src/core` importar de fora, inclusive só tipo.
2. **Reabertura imediata de lacuna.** Depois de um reteste aprovado, um único erro novo reabre a lacuna. A contagem histórica já tem as 2 tentativas, e basta uma nova depois do `closed`. Isso segue a spec S-72 que eu escrevi, mas pedagogicamente é duro: um deslize volta a bloquear. A decisão E1 exige, depois de um `closed`, de novo 2 tentativas qualificantes em 2 sessões, contando só as posteriores ao fechamento (S-77).

**Pendências humanas:**
- H5: dia de estudo com PDF próprio, da V2.1.
- H6: ciclo adaptativo com erros reais, da V2.2.
- O release v2.2.0 espera o H6, ou o seu aceite explícito como foi na v2.1.0.

## 2. Objetivo da V2.3

1. **Custo controlado antes de qualquer chamada nova.** Limite por sessão e por mês, lido do perfil. O harness recusa a chamada que estoura, avisa no widget e registra (§10.3).
2. **Modelo escolhido por medição, não por reputação** (ADR-008). Primeiro uma bancada que roda os cenários live em vários modelos e compara pelos critérios do ADR-008. Depois disso, o roteamento por fase, que você configura a partir do relatório (§10.2).
3. **Classificação de PDFs importados** (D2 da V2.2): um helper de extração (ADR-007) propõe alvos, habilidades e pré-requisitos. Tudo fica pendente até você aprovar, e só então vira catálogo do perfil.
4. **Exploração livre separada** (§10.1): conversa sem exercício ativo, nunca dentro de uma tentativa fechada.
5. **Reconstrução de deduções** (§6.2): verificador de passos no pack. `reveal` da demonstração registra exposição.

**Fica para a V2.3.1** (decisão E3): síntese multifonte com `/approve-synthesis` (§5.2, §8) e manuscrito por imagem com `/scan` (§11.1). As duas dependem do roteamento medido, porque visão e síntese usam outro modelo, e dos critérios de aprovação humana (pergunta 7 do plano pós-V2).

## 3. Ondas

```
onda 0  S-76 regra de dependências ┃ S-77 reabertura de lacuna ┃ S-78 livro de custos ┃ S-79 pack de deduções ┃ S-81 bancada (review)
onda 1  S-80 orçamento e recusa    ┃ S-82 /explore   (S-82 edita os mesmos arquivos da extensão que S-78/S-80/S-83: o S-53 serializa)
onda 2  S-83 roteamento por fase   ┃ S-84 classificação proposta (helper de extração)
onda 3  S-85 /library review: aprovar proposta → catálogo do perfil
onda 4  S-86 cenários UAT da V2.3 (review)  →  H7 (bancada real + um dia com orçamento)  →  release v2.3.0
```

São 11 specs, com 5 de largura na onda 0. Caminho crítico: S-78 → S-80 → S-84 → S-85 → S-86.

## 4. Specs (corte)

| id | título | camada | arquivos principais | mig. | deps | merge |
|---|---|---|---|---|---|---|
| S-76 | `src/core` imports nothing outside itself: `DomainPack` moves to core; remediation planning moves to ingestion; a static test pins the rule | N | `src/core/pack.ts` (new), `src/packs/pack.ts`, `src/core/remediation.ts` → `src/ingestion/remediation.ts`, `tests/core/dependency-rule.test.ts` | — | — | auto |
| S-77 | A closed gap reopens only on fresh evidence (E1) | N | `src/core/gaps.ts`, `tests/core/gaps.test.ts` | — | — | auto |
| S-78 | Cost ledger: every model call's usage and cost recorded per profile, session and day (from Pi's assistant usage) | estado + E | `src/state/migrations/learner/0008-model-usage.sql`, `learner-store.ts`, `extensions/.../usage.ts` | learner 0008 | — | auto |
| S-79 | `derivation` verifier: ordered steps checked by the pack; `reveal` of the full derivation records exposure | P | `src/packs/derivation/*` (new pack family), catalog entries | — | — | auto |
| S-80 | Budget: per-session and per-month limits from the profile; a call that would exceed is refused before it starts; widget and audit log | N + E | `src/core/budget.ts` (new), `extensions/.../budget-gate.ts`, `profile.json` | learner 0009 (`budget_events`) | S-78 | auto |
| S-81 | `uat:bakeoff`: runs L1–L3 live for N models under one run-wide budget; report with ADR-008 criteria (leaks refused, `mastery_in_prose`, invalid turns, latency, cost) | UAT | `scripts/uat/bakeoff.ts`, `tests/uat/bakeoff.test.ts` | — | — | **review** |
| S-82 | `/explore`: free conversation with no exercise; refused during a closed attempt; never writes slots or attempts | E + N | `commands/adaptive/explore.ts`, `hooks.ts` | — | — | auto |
| S-83 | Per-phase routing: profile `routing.json` maps phase → `{ model, thinking }`; applied on phase change; `/model` still overrides; no default route | E | `extensions/.../routing.ts`, `src/core/routing.ts` (pure) | — | S-80, S-81 | auto |
| S-84 | Import classification as proposals: an extraction helper reads an imported corpus and proposes targets, skills and deps with uncertainty; stored as `pending`; budget-gated | I + E | `src/ingestion/classify.ts`, evidence migration, `extensions/.../classify-helper.ts` | evidence 0004 (`proposals`) | S-80 | auto |
| S-85 | `/library review`: approve, edit or reject each proposal; approved ones are written to `<perfil>/catalog/` and validated by `loadCatalogSet` | E | `commands/sources/review.ts` | — | S-84 | auto |
| S-86 | V2.3 scenarios in `uat:auto` (13.x–15.x) and human item H7 | UAT | `scripts/uat/scenarios.ts`, `tests/uat/*` | — | S-77, S-79, S-82, S-83, S-85 | **review** |

**Reserva de migrações:** learner 0008 = S-78, 0009 = S-80; evidence 0004 = S-84.

**Sobreposições previstas:**
- S-80 e S-82 podem tocar `hooks.ts`; o S-53 serializa.
- S-83 e S-80 tocam o widget, mas estão encadeadas.

**Antes de escrever S-80/S-82/S-83:** confirmar no Pi 1.5.2 as APIs de troca de modelo e de thinking pela extensão, e o evento certo para recusar uma chamada antes de ela começar. Hoje só `run-live.ts` usa `setModel`, e pela sessão do SDK, não pela extensão.

## 5. Decisões (Gabriel, 2026-11-20)

- **E1 — Reabertura de lacuna:** depois de um `closed`, a lacuna só reabre com 2 tentativas qualificantes **posteriores ao fechamento**, em 2 sessões distintas (S-77).
- **E2 — Orçamento padrão:** US$ 0,50 por sessão e US$ 10 por mês, editáveis no `profile.json`. Uma chamada que estouraria o limite é recusada antes de começar (S-80).
- **E3 — Escopo:** síntese multifonte e `/scan` ficam para a V2.3.1.
- **E4 — Conversa:** tutor guiado como padrão; exploração livre só com `/explore`, nunca durante uma tentativa fechada (S-82).

## 6. Fora da fila

| Item | Quem |
|---|---|
| H5 e H6 | Gabriel |
| Release v2.2.0 (PR `develop → main`) | Claude, com o aceite do Gabriel |
| Tag `learning-os-v2.2.0` | Gabriel |
| Rodar `uat:bakeoff` com Kimi K3 + GLM + DeepSeek, depois da S-81 | Gabriel, com as chaves no terminal |

## 7. Estado (2026-11-20)

- As specs S-76…S-86 estão escritas e na fila. Fora das cadeias de deps, as sobreposições são todas da S-82 (`hooks.ts`, `widget.ts`, `commands/adaptive/index.ts` e o teste de ordem dos comandos), com S-78, S-80 e S-83. O S-53 serializa.
- Três specs mandam o coder conferir no `.d.ts` do Pi 1.5.2 os pontos de API: o `turn_end` e o usage (S-78), o `input` que interrompe a chamada (S-80), e a troca de modelo e de thinking (S-83). Se a S-83 não achar API de extensão para trocar o modelo, ela para como bloqueada, em vez de improvisar.
