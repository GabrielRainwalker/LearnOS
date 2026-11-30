# ADR-015 — Chaves de API e escolha de modelo pela interface web

## Status

Accepted (2026-11-29, decisão do Gabriel: "arquivo do Pi (auth.json)")

## Context

Hoje o Gabriel precisa digitar `$env:KIMI_API_KEY = "..."` em cada terminal, e o site não deixa trocar o modelo. Na semana do ENADE isso causou erros 401, o tutor respondendo vazio no site e o modelo errado no PC. Ele pediu um campo na interface com a lista de modelos, a lista de provedores quando o mesmo modelo existe em mais de um, o campo da chave e a chave salva localmente.

O invariante 11 diz que chaves nunca entram no Git. O ADR-008 (gateway de modelos) diz que o Pi é quem fala com os provedores.

## Decision

1. **Onde a chave fica.** No `auth.json` do próprio Pi (`<agent-dir>/auth.json`, por padrão `~/.pi/agent/auth.json`), no formato que o `/login` do Pi já usa: `{ "<provedor>": { "type": "api_key", "key": "..." } }`. Não existe um segundo cofre do Learning_OS. O Pi já lê esse arquivo com precedência sobre variáveis de ambiente, e o terminal e o site passam a funcionar sem `$env:`.
2. **Proteção.** O arquivo fica fora do repositório e do perfil do aprendiz. A gravação é atômica (arquivo temporário e depois `rename`), com modo `0600` onde o sistema operacional permite. No Windows vale a permissão padrão da pasta do usuário. O Gabriel aceitou que a chave fique em texto puro na pasta do usuário. Cifrar com DPAPI fica como evolução possível, sem mudar esta interface.
3. **Quem escreve.** Somente o servidor web local, numa rota de classe nova, `config`, que escuta só em `127.0.0.1`, exige o token de sessão e aceita apenas `POST` com JSON. A rota mescla a nova chave com o arquivo existente, sem apagar outros provedores nem credenciais OAuth. Ela também remove uma chave quando o aprendiz pede.
4. **Quem lê.** Ninguém, a não ser o Pi. A interface mostra apenas "configurada · termina em 1234". Nenhuma rota, log, evento SSE, relatório ou mensagem devolve a chave. Os testes verificam isso com uma chave sentinela.
5. **Escolha de modelo.** A lista vem do catálogo do Pi: provedores embutidos mais o `models.json` do usuário. Escolher um modelo faz duas coisas: troca o modelo ao vivo (RPC `set_model`) e grava o padrão (`defaultProvider`/`defaultModel` no `settings.json` do Pi). Quando o mesmo modelo existe em mais de um provedor, o provedor é escolhido numa segunda lista. A lista não fica limitada às IAs já configuradas.
6. **Revisão humana.** Toda spec que mexe nessa rota ou no arquivo é `auto-merge: false`.

## Consequences

- O `$env:` continua funcionando, porque o Pi aceita as duas formas. O guia de uso passa a recomendar a interface.
- Uma chave colada errada aparece como erro do provedor no chat, que deixa de ficar vazio, e pode ser trocada na mesma tela.
