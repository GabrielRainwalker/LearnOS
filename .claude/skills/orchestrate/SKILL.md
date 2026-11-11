---
name: orchestrate
description: Toca a fila de specs do Learning_OS com o scheduler determinístico e os agentes do OpenCode no sandbox Docker; retoma specs interrompidas e trata as que pararam em review/blocked. Use com /orchestrate [S-xx ...] ou quando o Gabriel pedir para "tocar a fila", "implementar a próxima spec" ou "rodar os agentes".
---

# Orquestrar a fila

## Pré-condições (uma vez por sessão)

```bash
git switch develop && git pull --ff-only
docker image inspect learnos-sandbox:latest >/dev/null 2>&1 || docker compose -f docker/compose.yml build
docker ps --filter name=learnos- --format '{{.Names}}'     # deve estar vazio
test -n "$GH_TOKEN" || echo "GH_TOKEN ausente: nada será publicado"
npm run queue -- run --dry-run                              # mostra o que começa e o que retoma (e de qual fase)
```

Auth do OpenCode Go ausente no volume `learnos-opencode-data` → peça ao Gabriel: `docker compose -f docker/compose.yml run --rm agent opencode` → `/connect` → OpenCode Go → chave.

## Rodar

- `npm run queue -- run` (background; 15–40 min por spec; 3 workers). Começa `pending` com deps `done` e **retoma** `running`/`paused` da fase salva — implementação e testes já feitos não são descartados.
- Específicas: `npm run queue -- run S-12 S-13`. Só abrir PR: `--no-merge`.
- Acompanhe com `npm run queue -- status` e `tail -f .opencode/state/logs/S-xx-*.log`. Não edite QUEUE.md enquanto roda.
- Interromper (Ctrl+C) é seguro: contêineres são removidos, o estado fica; a próxima execução retoma.

O que acontece sem você (não intervenha):
- PR fechado → novo PR. Branch atrás do develop sem conflito → rebase + gate. CI travado → cancel/re-run; sem run → commit vazio de retrigger. Rede/API → backoff. Branch remota velha de tentativa anterior → arquivada em `archive/*`.
- Conflito, commits remotos inesperados, teste que quebra após integração ou no CI → integrator/tester → gate → reviewer.
- Publicação, CI e merge **nunca** devolvem a spec ao coder.

## Depois

1. `paused` → nada a fazer; rode a fila de novo mais tarde (era rede, API ou CI do GitHub).
2. `review` → PR aberto, merge exige humano (infra/permissões ou auto-merge off). `gh pr diff <n>`; resuma ao Gabriel o que muda em gates/permissões e pergunte. Aprovado e checks obrigatórios verdes → `gh api -X PUT repos/{owner}/{repo}/pulls/<n>/merge -f merge_method=squash -f sha=<head>`; marque `done` em QUEUE.md e no `status:` da spec; commit em `develop`.
3. `blocked` → `cat .opencode/state/logs/S-xx-blocked.txt`.
   - `assisted/*_exhausted`, `coder_exhausted` → reescreva a spec (mais concreta, interface exata, testes nomeados) e volte para `pending`: retoma da fase salva. Se o trabalho salvo estiver ruim, `npm run queue -- clean S-xx` antes.
   - `human/ci_absent` → verifique GitHub Actions (minutos, indisponibilidade, workflow desativado); resolvido, volte para `pending` (reusa o PR). Nunca faça merge sem CI.
   - `human/possible_credential_leak` → pare tudo e avise o Gabriel; não faça push; o token pode precisar ser revogado.
   - `human/risk_of_losing_commits`, `destructive_operation` → mostre ao Gabriel o diff (`git -C .workers/s-xx log --oneline develop..HEAD`, `git -C .workers/s-xx stash list`) e espere decisão.
4. Specs `pending` cujas deps estão `review`/`blocked` não andam: resolva as deps primeiro.

## Nunca

- Escrever código em `src/`, `extensions/`, `tests/`.
- Merge sem todos os checks de `.github/required-checks.txt` verdes no head do PR, nem "compensar" CI com testes locais (só com autorização explícita do Gabriel naquele PR, registrada em comentário).
- `git push` em `main`; pular o reviewer; passar `GH_TOKEN` para um contêiner `agent`.
- Apagar `.workers/` ou `.opencode/state/` "para limpar" — é a retomada.
