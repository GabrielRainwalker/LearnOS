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
