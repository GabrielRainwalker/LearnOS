---
name: orchestrate
description: Toca a fila de specs do Learning_OS com o scheduler determinístico e os agentes do OpenCode no sandbox Docker; revisa o que ficou em review/blocked. Use com /orchestrate [S-xx ...] ou quando o Gabriel pedir para "tocar a fila", "implementar a próxima spec" ou "rodar os agentes".
---

# Orquestrar a fila

## Pré-condições (uma vez por sessão)

```bash
git switch develop && git pull --ff-only
docker image inspect learnos-sandbox:latest >/dev/null 2>&1 || docker compose -f docker/compose.yml build
docker ps --filter name=learnos- --format '{{.Names}}'     # deve estar vazio; senão: npm run queue -- clean
test -n "$GH_TOKEN" || echo "GH_TOKEN ausente: a fila roda, mas ship/merge falham → specs param em 'review' sem PR"
```

Se a auth do OpenCode Go não estiver no volume `learnos-opencode-data`, peça ao Gabriel para rodar uma vez, interativo: `docker compose -f docker/compose.yml run --rm agent opencode` → `/connect` → OpenCode Go → chave.

## Rodar

- Tudo que está pronto: `npm run queue -- run` (background; cada spec leva 15–40 min; 2 workers por padrão, `--workers 3` se o Go não estiver limitando).
- Specs específicas: `npm run queue -- run S-03 S-07`.
- Só abrir PR, sem merge automático: `--no-merge`.
- Merge automático de tudo que passar nos gates: `LEARNOS_AUTO_MERGE=1 npm run queue -- run` (ou `auto-merge: true` por spec em QUEUE.md). Sem isso, specs param em `review` com PR aberto.

Enquanto roda, não edite `docs/specs/QUEUE.md` à mão nem inicie outra fila. Acompanhe com `npm run queue -- status` e `tail -f .opencode/state/logs/S-xx-*.log`.

## Depois

1. `review` → `gh pr diff <n>`; checar a lista NEVER do AGENTS.md e que os testes de aceite da spec existem. OK → `gh pr merge <n> --squash --delete-branch`, marcar `done` em QUEUE.md e no `status:` da spec, `git commit -am "docs(specs): S-xx done" && git push origin develop`. Problema → comentar no PR (`gh pr comment`), reescrever a spec, marcar `pending`; a próxima fila refaz num clone limpo.
2. `blocked` → ler `.opencode/state/logs/S-xx-blocked.txt` e o log completo. Classificar: spec ambígua (reescrever e voltar a `pending`) · infra (consertar e voltar a `pending`) · bug em develop (spec de correção, dep para a bloqueada). Nunca "destravar" editando `src/` à mão.
3. Specs `pending` cujas deps estão `review`: fazer o merge das deps primeiro; o scheduler só considera `done`.

## Nunca

- Escrever código em `src/`, `extensions/`, `tests/`.
- `git push` em `main`; merge sem gates verdes; pular o reviewer.
- Passar `GH_TOKEN` para um contêiner `agent`. Só `scripts/ship.sh` (contêiner `shipper`) publica.
- Rodar duas filas ou editar QUEUE.md enquanto uma fila roda.
