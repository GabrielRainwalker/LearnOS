# ADR-013 — Pipeline: CI obrigatório, recuperação em três categorias, retomada persistente

## Status

Accepted (2026-11-11)

## Context

Observado na operação de S-01…S-11:

- **CI ausente tratada como aprovação.** O `ship.sh merge` aceitava "no checks". O run do PR #11 (S-05) ficou `queued` desde 20:49Z, sem nenhum check-run; o merge só aconteceu por exceção humana consciente, compensada com testes locais.
- **Falhas de publicação reiniciavam o coder.** Qualquer erro no publish/merge voltava ao laço do coder (`continue`), reescrevendo código que já tinha passado no gate e no reviewer.
- **Sem retomada.** `prepareWorker` apagava o clone a cada execução; interrupção = trabalho perdido. Spec interrompida ficava `running` para sempre e saía da fila.
- **PR fechado não era recuperado.** `gh pr view <branch>` achava o PR fechado antigo e só editava o corpo; o S-05 precisou de uma branch `-r2` manual.
- **Perda de trabalho no S-10.** O trabalho do coder nunca era commitado antes do rebase; `git rebase` com árvore suja sempre falhava, o integrator era chamado em toda publicação, usou `git stash` e não restaurou — só o lockfile chegou ao `develop`.
- **Brecha de credencial.** O shipper executava o `ship.sh` do próprio clone do worker: um coder que editasse esse arquivo teria seu código rodando com `GH_TOKEN`.
- **Sem proteção de branch.** Repositório privado no plano Free: a API de branch protection responde 403. Nada no GitHub impede push em `main`.

## Decision

1. **CI obrigatório.** `.github/required-checks.txt` lista os checks que precisam de `success` no commit exato do PR. Ausente, enfileirado, cancelado ou arquivo vazio = pendente; nunca aprovado. Run travado: cancelar + re-run (até 2×); nenhum run criado: commit vazio de retrigger (até 2×); depois disso, **humano** (`ci_absent`). O merge é `PUT /pulls/{n}/merge` com `sha` fixado: se o head mudou, o GitHub recusa.
2. **Máquina de estados persistente por spec** (`.opencode/state/specs/S-xx.json`): `coding → gated → reviewed → published → merged`. Depois do gate, o scheduler faz **commit local de checkpoint** (sem credencial). Retomada reabre o clone existente e continua da fase salva; `running` e `paused` são retomados automaticamente.
3. **Só gate/reviewer devolvem ao coder.** Publicação, CI e merge têm recuperação própria e nunca reescrevem a implementação.
4. **Três categorias** (`scripts/pipeline/policy.ts`, testado em `tests/pipeline/policy.test.ts`):
   - *Automática* — PR fechado → novo PR; branch atrás sem conflito → rebase + gate; interrupção → retomada; rede/API transitória → backoff; CI travado → re-run; branch remota velha de tentativa anterior → arquivada em `archive/*` e substituída. Esgotada → `paused` (a próxima execução retoma).
   - *Assistida* — conflito, commits remotos inesperados, testes que passavam e falham após integração ou no CI → `integrator`/`tester` (sem credencial) → gate → reviewer de novo. Esgotada → `blocked`.
   - *Humana* — possível vazamento de credencial, risco de perder commits (stash deixado, caminhos da spec que somem após integração), mudança de permissão/infra (`.github/`, `opencode.json`, `docker/`, `scripts/`, `.claude/`, `AGENTS.md`, `CLAUDE.md`…), CI ausente, operação destrutiva (testes apagados, menos casos de teste, deleção em massa). Infra/permissão com PR aberto → `review` (PR fica aberto, merge manual); o resto → `blocked`. Motivo em `.opencode/state/logs/S-xx-blocked.txt` (`CATEGORY/CODE/PHASE/PR/REASON/NEXT`).
5. **Shipper confiável.** O contêiner com `GH_TOKEN` executa `ship.ts` de um snapshot de `origin/develop` montado read-only (`.workers/.trusted`), nunca o código da branch em publicação. `ship.ts` recusa qualquer branch fora de `feature/s-NN[-rN]`, base diferente de `develop`, e qualquer chamada a `main`.
6. **Um merge por vez** (mutex no scheduler) para que a verificação "não está atrás do develop" e o merge não intercalem entre specs.

## Consequences

- Specs que mexem em CI/infra (ex.: S-12, S-13, o PR #13) param em `review` por desenho.
- `main` continua sem proteção técnica enquanto o repositório for privado no plano Free; a garantia é processual (ship.ts nunca toca `main`). Proteção real exige GitHub Pro/Team ou repositório público.
- Token do shipper (fine-grained, só este repositório): Contents, Pull requests, Actions e Workflows em leitura+escrita; Checks em leitura é opcional — sem ele, o `ship.ts` lê os jobs do Actions (mesmos nomes). Se não conseguir ler nenhum dos dois, para com `token_cannot_read_ci` (humano). Workflows: escrita é necessária para publicar specs que mudam `.github/workflows/` (que de todo modo param em `review`).
- O orçamento de tentativas é por execução para a categoria automática e acumulado para assistida (o humano zera com `npm run queue -- clean S-xx`).

## Adendo R1 (2026-11-11) — auditoria independente e simulador do pipeline

Correções da auditoria (`LEARN_OS/Learning_OS_v2_Auditoria_2026-11-11.md`, achados A-02, A-08, A-09, A-13, A-14) e o que o simulador encontrou:

7. **A definição do gate é protegida (A-02).** Mudar `scripts`/`engines`/`type` do `package.json`, qualquer `tsconfig*.json`, `tests/core/ponder.test.ts` ou `tests/fixtures/**` conta como mudança de infraestrutura: o PR abre, mas o merge espera um humano (`review`). Dependências (`devDependencies` etc.) não contam.
8. **Contrato de entrega da spec (A-08).** Depois do gate, o scheduler confere a entrega contra a spec: arquivos `(new…)` existem, algum arquivo listado mudou, todo `it("…")` de *Acceptance tests* está declarado em `tests/` e não falhou. Divergência volta ao coder como feedback, antes do reviewer. `npm run queue -- audit [--run-tests]` aplica o mesmo critério à fila inteira (S-10 e S-12 aparecem como não conformes).
9. **Humano zera o orçamento (A-09).** Spec parada que o humano devolve a `pending` retoma da fase salva com `coderRuns`, `assisted` e `ciRetriggers` zerados.
10. **Falha do gate que não é do coder (A-13).** Lockfile do `develop` fora de sincronia (spec sem dependências) → humano `lockfile_out_of_sync`; outra falha de instalação → humano `install_failed`; rede/registro, Docker → automática; disco cheio → humano. Nesses casos o coder não é chamado de novo: o estado guarda `gatePending` e a retomada roda só o gate, depois de rebasear o trabalho inacabado no `develop` mais recente (para o conserto do humano valer).
11. **Status da fila num clone próprio (A-14).** Com `GH_TOKEN`, o scheduler lê e grava `docs/specs/QUEUE.md` em `.workers/.status` (clone limpo de `origin/develop`); rascunhos no checkout do humano nunca são publicados.
12. **Guarda de repositório.** Com `LEARNOS_EXPECTED_REPO=dono/nome`, o scheduler recusa rodar e o `ship.ts` recusa push/API se `origin` apontar para outro repositório (`unexpected_repository`, humano).
13. **Shipper mínimo.** O contêiner com credencial monta `.workers/.trusted-bin`: só `ship.ts`, `pipeline/policy.ts`, `required-checks.txt` (copiados do snapshot confiável) e um `package.json` próprio. Um `package.json` quebrado no `develop` derrubava todo publish e todo push de status.
14. **Interrupção mata o cliente `docker run` antes do `docker rm -f`.** Sem isso, um contêiner ainda nascendo sobrevivia ao scheduler interrompido e a próxima execução recusava rodar.

15. **Contêiner de agente morto não é rodada do agente (auditoria 2026-11-14, B-04).** Saída 137/143, mensagem de falta de memória ou saída não-zero em menos de 3 s significa que o modelo nem rodou: o scheduler tenta de novo duas vezes com backoff e, se continuar, para como `automatic`/`infra_agent_killed` (`paused`) sem cobrar a rodada do coder, do integrator ou do tester. Na S-16 isso esgotou o orçamento do coder e exigiu reset humano.
16. **Título do squash = título do PR (B-05).** O merge passa `commit_title: "<título do PR> (#n)"`; sem isso o GitHub usa a mensagem do único commit (`wip(S-xx): gated after coder run 1`).

**Gate:** `npm ci --loglevel=error` (não `--silent`, que escondia o próprio erro do npm e fazia uma falha de rede parecer falha do coder — três chamadas pagas desperdiçadas por spec) com o marcador `GATE_STEP_FAILED: install`; depois `npm run check`, `npm test` e, quando a árvore tem `biome.json`, `npx --no-install biome ci .` — o mesmo passo do CI, para que formatação errada volte ao coder no gate e não ao tester depois do CI.

**Simulador (`npm run pipeline:sim`, `scripts/pipeline-sim/`).** Roda o `scheduler.ts`/`ship.ts`/`policy.ts` reais contra um repositório descartável: `docker` falso (processos com ambiente reconstruído do zero, como um contêiner), agente OpenCode falso dirigido por plano, API do GitHub falsa sobre um repositório bare real. 24 cenários (L1–L23): caminho feliz e isolamento do token; CI ausente, cancelado, vermelho, sem permissão de Checks; PR fechado (e com `hold`); develop andando com e sem conflito; integrator deixando stash; interrupção em `gated` e `published`; branch remota velha; push humano na branch do PR; script de teste neutralizado; `ship.ts` adulterado; segredo; coder esgotado + reset humano; lock; rascunho do humano; registro inacessível; teste de aceite faltando; base quebrada; repositório errado. Os itens 13, 14 e o `--silent` foram achados por ele. Roda no CI (`.github/workflows/pipeline.yml`) em PRs que mexem em `scripts/`, sem segredo e sem rede.

**Sandbox real (`npm run pipeline:sandbox`, `scripts/pipeline-sim/sandbox.ts`).** Mesmo pipeline com Docker e GitHub Actions reais em `GabrielRainwalker/LearnOS-pipeline-sandbox`, agentes falsos (imagem `learnos-pipeline-fake`, nenhum modelo chamado). Credencial só por `LEARNOS_SANDBOX_GH_TOKEN`: nunca impressa, gravada ou passada em linha de comando; aborta se for igual ao `GH_TOKEN`/`GITHUB_TOKEN`; antes de tudo exige que a API devolva exatamente o sandbox, privado, e que o token **não** enxergue `GabrielRainwalker/LearnOS`; toda chamada de API e todo remote git é conferido contra o sandbox. Nenhum cenário precisa de *Administration* (desligar o workflow é *Actions: write*). Pré-requisito: lockfile completo no seed (PR #13).
