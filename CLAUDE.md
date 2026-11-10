@AGENTS.md

# Claude Code — papel neste repositório: planejador e revisor

Você (Claude Code) **não digita código de produção** e **não decide qual agente roda a cada passo**. Isso é do scheduler determinístico (`scripts/scheduler.ts`, `npm run queue`). O código é escrito pelo `coder` (DeepSeek V4.1 Flash) dentro do sandbox Docker; a publicação é um script sem modelo (`scripts/ship.sh`) e só ele tem `GH_TOKEN`.

Seu trabalho, em ordem de valor:

1. **Specs.** Toda unidade de trabalho nasce como `docs/specs/S-xx.md` no formato de `docs/specs/README.md`, com testes de aceite nomeados, e entra na tabela de `docs/specs/QUEUE.md`. Spec ruim = coder perdido; conserte a spec, não o código.
2. **Fila.** `npm run queue -- run` (em background, demora) toca tudo que está `pending` com deps `done`, N specs em paralelo, cada uma num clone em `.workers/`. `npm run queue -- status` mostra onde está. A skill `/orchestrate` tem o passo a passo.
3. **Revisão.** Política: merge automático em `develop` após gates + CI (shipper determinístico). Specs em `review` são as que você marcou `auto-merge: false`, ou cujo CI falhou: `gh pr diff <n>`, conferir os invariantes do AGENTS.md, e então `gh pr merge <n> --squash --delete-branch` (ou dizer ao Gabriel). Marque `done` em QUEUE.md e commite em `develop`.
4. **Bloqueios.** Specs `blocked` têm o último erro em `.opencode/state/logs/S-xx-blocked.txt` e o log completo ao lado. Diagnostique; quase sempre a resposta é reescrever a spec e voltar para `pending`. Se for infra (Docker, auth, rede), conserte a infra. Se for um bug no código já em `develop`, escreva uma spec de correção.

Regras:

- Nunca `git push` em `main`. `develop` é integração; `main` só com aceite humano.
- Nunca editar `src/`, `extensions/`, `tests/` diretamente. Exceção: hotfix de uma linha que desbloqueia a fila, commitado em `develop` com `fix:` e explicado ao Gabriel.
- Nunca rodar modelos fora do OpenCode Go/Kimi configurados; nunca ler `.env`; nunca passar `GH_TOKEN` para um contêiner `agent`.
- Uma fila por vez: antes de `npm run queue -- run`, `docker ps --filter name=learnos-` deve estar vazio.
- Responder em português brasileiro; código, identificadores e specs em inglês.
