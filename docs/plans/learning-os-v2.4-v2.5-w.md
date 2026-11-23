# Learning_OS — Plano de fechamento do ciclo: V2.4, V2.5 e trilha W

**Data:** 2026-11-22. **Base:** `develop` com a V2.3.1 na fila (S-87…S-93).
**Fonte:** plano pós-V2 (`docs/plans/learning-os-pos-v2.md`) §3, §4 e §19. Com este plano, tudo o que aquele documento previa entra na fila, exceto a faixa "Posterior" (voz, síntese incremental avançada, multissujeito).

**Pedido do Gabriel (2026-11-22):** planejar tudo até o fim do previsto e colocar na fila, para o projeto terminar onde foi planejado.

## 1. Decisões (Gabriel, 2026-11-22)

- **G1 — Google Agenda:** entra na V2.4. É um script sem modelo, com calendário separado e escopo mínimo, idempotente. A primeira conexão é sua, com um cliente OAuth criado por você.
- **G2 — Idiomas:** o primeiro pack é de inglês.
- **G3 — Lacunas de cobertura sem busca web:** compara catálogo × corpus e lista o que falta, sem chamada paga.
- **G4 — Trilha W:** entra neste ciclo, depois da V2.5.

**Decisões técnicas do planejador:**
- **Escrita em inglês.** Vocabulário e leitura têm verificador determinístico e preenchem slots. A escrita é avaliada por rubrica, com nota marcada como **formativa, não oficial**, e **nunca preenche slot**: o invariante 1 diz que só o harness credita, e um julgamento de modelo não é verificação.
- **Questões dos bancos.** O gabarito oficial fica separado e nunca entra no contexto do tutor. Questões geradas por IA ficam marcadas e num banco à parte.
- **UI web.** Servidor local `node:http`, sem framework, que só escuta em `127.0.0.1` e conversa com o Pi em modo RPC. Toda escrita passa pelo Pi e pelo harness. A web só lê estado e nunca grava estado pedagógico.

## 2. Faixas e ondas

```
V2.4  onda A  S-94 rotina ┃ S-95 plano de sincronização (puro) ┃ S-97 lacunas de cobertura ┃ S-98 pack inglês ┃ S-100 vídeo sob demanda
      onda B  S-96 Google Agenda (script, review) ┃ S-99 rubrica de escrita (formativa)
      onda C  S-101 UAT V2.4 + H9 (review)
V2.5  onda D  S-102 SessionMode ┃ S-103 banco de questões e editais ┃ S-106 investigação (PBL)
      onda E  S-104 simulado ┃ S-105 discursivas e redação ┃ S-107 separação da solução prevista ┃ S-108 portfólio
      onda F  S-109 UAT V2.5 + H10 (review)
W     onda G  S-110 servidor local + ponte RPC
      onda H  S-111 conversa e widget ┃ S-112 menu e áreas ┃ S-113 visualizador de PDF com fechamento ┃ S-114 mapa visual
      onda I  S-115 serviço de scanner (Windows) ┃ S-116 UAT W + H11 (review)
```

São 23 specs (S-94…S-116). Várias ondas rodam juntas, porque as dependências reais são poucas. A onda D não espera a V2.4 terminar, só as migrações e o `scenarios.ts` (§3). A trilha W começa depois da V2.5 (G4); por isso a S-110 depende da S-109.

## 3. Ordem forçada (migrações e cenários)

- **Migrações learner:**
  - 0012 = S-94 (depende de S-90, dona da 0011);
  - 0013 = S-102 (depende de S-94);
  - 0014 = S-106 (depende de S-102).
- **Migrações evidence:**
  - 0006 = S-100 (depende de S-87, dona da 0005);
  - 0007 = S-103 (depende de S-100).
- **`scripts/uat/scenarios.ts`:** S-93 → S-101 → S-109 → S-116, em cadeia.

## 4. Specs

| id | título | faixa | deps | merge |
|---|---|---|---|---|
| S-94 | Profile routine: days, time slots, breaks; a one-day exception; `/routine` | V2.4 | S-90 | auto |
| S-95 | Calendar sync plan (pure): idempotent create/update/delete per schedule entry | V2.4 | — | auto |
| S-96 | `npm run calendar:connect` / `calendar:sync`: Google Calendar mirror with minimum scope; tokens in the profile | V2.4 | S-94, S-95 | **review** |
| S-97 | Coverage gaps: catalog × corpus; `/coverage` | V2.4 | — | auto |
| S-98 | `language.en` pack: vocabulary and reading with deterministic verifiers; captions hidden while closed | V2.4 | — | auto |
| S-99 | Writing rubric (formative, never a slot): `/rubric`; helper-judged, budget-gated, marked not official | V2.4 | S-98 | auto |
| S-100 | `video_segment` evidence: link, interval, provenance; `/video`; nothing downloaded | V2.4 | S-87 | auto |
| S-101 | V2.4 scenarios 18.x in `uat:auto` + H9 | V2.4 | S-93, S-96, S-97, S-99, S-100 | **review** |
| S-102 | `SessionMode`: `study`, `diagnostic_training`, `exam_simulation` in harness policy | V2.5 | S-94 | auto |
| S-103 | Question banks and exam notices: official key stored apart; AI-generated questions marked and separate; `/bank import` | V2.5 | S-100 | auto |
| S-104 | `/exam`: timed simulation from a bank, no hint or diagnosis until submission, report afterwards | V2.5 | S-102, S-103 | auto |
| S-105 | Discursive answers and essays: notice rubric, formative grade unless the rubric is official | V2.5 | S-99, S-103 | auto |
| S-106 | Investigation (PBL): formulate → first solution recorded before any critique → critique → revision → 4-state evaluation | V2.5 | S-102 | auto |
| S-107 | The AI-predicted solution never reaches the evaluating turn (`learningOsHidden: expected_solution`) | V2.5 | S-106 | auto |
| S-108 | Portfolio and reasoning profile: counts of observed habits only, contestable; `/portfolio` | V2.5 | S-106 | auto |
| S-109 | V2.5 scenarios 19.x in `uat:auto` + H10 | V2.5 | S-101, S-104, S-105, S-107, S-108 | **review** |
| S-110 | Local web server: `127.0.0.1` only, session token, Pi RPC bridge over SSE + POST | W | S-109 | **review** |
| S-111 | Web conversation and widget: messages, input, slash commands, harness state | W | S-110 | auto |
| S-112 | Web menu and areas: disciplines, courses, library, progress (read-only views; actions through Pi commands) | W | S-111 | auto |
| S-113 | Web PDF and figure viewer that obeys the harness: served only while the source is visible; closure revokes | W | S-111 | auto |
| S-114 | Visual map: `/map` data rendered as SVG | W | S-112 | auto |
| S-115 | Scanner service (Windows, NAPS2 CLI): scan → the same `/scan` flow | W | S-111 | auto |
| S-116 | W scenarios 20.x in `uat:auto` (no route bypasses the harness) + H11 | W | S-109, S-113, S-114, S-115 | **review** |

## 5. Itens humanos

| Item | O que é |
|---|---|
| H9 | Conectar o Google Agenda uma vez; conferir que a sincronização não duplica nada; um dia de rotina |
| H10 | Um simulado real com um banco de questões seu; uma investigação PBL do começo ao fim |
| H11 | Estudar um dia pela UI web; conferir que o visualizador fecha junto com a fonte; scanner com a HP PSC 1510 |

## 6. Riscos conhecidos

- **S-96:** o escopo mínimo do Google, esperado `calendar.app.created`, precisa ser confirmado na documentação do Google. Sem cliente OAuth seu, a spec fica pronta, mas o H9 não roda.
- **S-110:** o modo RPC do Pi 1.5.2 precisa existir e ser documentado. Se não existir, a S-110 para como bloqueada e a trilha W é replanejada. O coder não improvisa.
- **S-115:** depende do NAPS2 instalado no Windows e da compatibilidade da HP PSC 1510. O teste automático usa um executável falso; a prova real é o H11.
