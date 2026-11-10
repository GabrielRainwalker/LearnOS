---
name: orchestrate
description: Executa a fila de specs do Learning_OS com os agentes do OpenCode no sandbox Docker. Use com /orchestrate [S-xx] ou quando o Gabriel pedir para "tocar a fila", "implementar a próxima spec" ou "rodar os agentes".
---

# Orquestrar a fila de specs

Pré-condições (verifique uma vez por sessão):

```bash
docker compose -f docker/compose.yml ps >/dev/null 2>&1 || docker compose -f docker/compose.yml build
git fetch origin && git branch -a | grep -q develop || echo "crie develop: git checkout -b develop v2/pi && git push -u origin develop"
```

Se a autenticação do OpenCode Go ainda não foi feita no contêiner, peça ao Gabriel para rodar uma vez, interativo:
`docker compose -f docker/compose.yml run --rm agent opencode` → `/connect` → OpenCode Go → colar a chave. A auth fica no volume `learnos-opencode-data`.

Para o `shipper` abrir PRs, o host precisa exportar `GH_TOKEN` (token GitHub com escopo `repo`) antes de rodar os scripts; o entrypoint do contêiner roda `gh auth setup-git` com ele. Sem `GH_TOKEN`, coder/tester/reviewer funcionam e o shipper falha no push.

## Loop

1. `cat docs/specs/QUEUE.md`. Próxima spec = primeira `pending` cujas `deps` estão `done`. Se o Gabriel passou um id (`/orchestrate S-04`), use esse.
2. Abra `docs/specs/S-xx.md`. Checklist obrigatório: Goal (1 frase) · Files touched · Public interface · Acceptance tests (nomes de teste reais em `tests/`) · Non-goals · Deps. Faltou algo → escreva você, commit em `develop` com `docs(specs): ...`.
3. Marque a spec `running` em QUEUE.md (edite a linha). Rode:
   ```bash
   bash scripts/run-spec.sh S-xx 2>&1 | tee /tmp/run-S-xx.log
   ```
   Isso demora (coder: 15–40 min é normal; cada agente tem timeout de 45 min via `OC_TIMEOUT`). Leia o log inteiro quando terminar; não interrompa.
   Antes de rodar, `docker ps --filter name=learnos-` deve estar vazio. Se houver um `learnos-coder` pendurado de uma rodada anterior: `docker logs --tail 40 learnos-coder` para ver onde travou, depois `docker rm -f learnos-coder`. Nunca rode duas specs ao mesmo tempo.
4. Resultado:
   - **PR aberto** → `gh pr diff <n>`; confira os invariantes do AGENTS.md (lista NEVER) e que os testes de aceite da spec existem e passam (`npm test` na branch). OK → marque `review` em QUEUE.md e diga ao Gabriel o número do PR em uma linha. Se a spec tem `auto-merge: true` → `gh pr merge <n> --squash --delete-branch` e marque `done`.
   - **reviewer FAIL / testes vermelhos** → leia o motivo. Se a causa é spec ambígua, corrija a spec e volte ao passo 3 (máximo 2 reexecuções). Se a causa é o modelo travado no mesmo erro, rode só `bash scripts/oc.sh tester "..."` com o erro colado. Terceira falha → pare e reporte: spec, erro, hipótese, o que você mudaria.
5. Repita enquanto houver `pending` com deps satisfeitas, ou até o Gabriel mandar parar. Uma spec por vez; nunca duas em paralelo no mesmo worktree.

## O que você nunca faz aqui

- Escrever código em `src/`, `extensions/`, `tests/` com suas próprias mãos. Se o coder não consegue, a spec está ruim — conserte a spec.
- `git push` em `main`. Merge em `develop` sem `auto-merge: true` ou sem o Gabriel dizer.
- Pular o reviewer.
- Ler `.env`.
