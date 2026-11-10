# Instalação do Hermes para o Learning_OS

Como instalar e conferir o Hermes neste Windows, e como entrar no perfil `learning-os`. O contrato pedagógico continua em [../architecture/hermes-learning-os-boundary.md](../architecture/hermes-learning-os-boundary.md). O perfil em si está em [learning-os-hermes-profile.md](learning-os-hermes-profile.md).

## O que esta máquina tem

Verificado em 2026-09-30, depois da instalação, sem `hermes update`.

| Item | Valor |
| --- | --- |
| Versão do CLI | Hermes Agent v0.21.5+4991.geb8d21f (2026.9.24) |
| Commit | `eb8d21f482142c236550762ebdb5df4004c39696` |
| `git describe` | `v0.21.4+canary.20260930T070235Z-86-geb8d21f48` |
| Método | script oficial do Windows, `install.ps1 -NonInteractive` |
| Python do Hermes | 3.14.7, gerenciado pelo instalador |
| OpenAI SDK | 2.24.0 |
| Código | `%LOCALAPPDATA%\hermes\hermes-agent` |
| CLI | `%LOCALAPPDATA%\hermes\bin\hermes.exe` |
| Home pessoal | `%LOCALAPPDATA%\hermes` |
| Perfil Learning_OS | `%LOCALAPPDATA%\hermes\profiles\learning-os` |

`hermes version` não é comando. A versão é `hermes --version`.

Na hora da verificação o CLI avisou que o checkout estava 3 commits atrás do remoto. Não atualizar até refazer a lista de compatibilidade da fronteira. Um update troca o código compartilhado e pode mudar hooks, toolsets e o formato de `config.yaml`.

O instalador não gravou `HERMES_HOME` nas variáveis do usuário. O home pessoal mesmo assim é `%LOCALAPPDATA%\hermes`: é o diretório padrão desta instalação nativa no Windows.

## Pré-requisitos

- Windows 10 ou 11, PowerShell, sem administrador.
- Git. Se faltar, o instalador baixa um Git pinado.
- Rede para clonar `https://github.com/NousResearch/hermes-agent.git` e baixar uv, Python, Node e dependências.
- Uma chave estática do provedor escolhido. Ela não entra neste repositório.

O Python do sistema não é o runtime do Hermes. O instalador cria o ambiente dele.

## Instalação

Num PowerShell novo:

```powershell
& ([scriptblock]::Create((irm https://hermes-agent.nousresearch.com/install.ps1))) -NonInteractive
```

`-NonInteractive` pula o wizard de provedor e o gateway. O home pessoal fica com o `config.yaml` de fábrica (`model.provider: auto`, modelo de exemplo `anthropic/claude-opus-4.6`) e sem chave de API.

Abra outro terminal, ou recarregue o PATH do usuário:

```powershell
$env:Path = "$(Join-Path $env:LOCALAPPDATA 'hermes\bin');" +
  [System.Environment]::GetEnvironmentVariable('Path','User') + ';' +
  [System.Environment]::GetEnvironmentVariable('Path','Machine')
```

Não apague `%LOCALAPPDATA%\hermes` para “reinstalar”. Esse diretório mistura código, binários e dados. O desinstalador é `hermes uninstall`.

## Verificação da instalação

```powershell
Get-Command hermes
hermes --version
git -C "$env:LOCALAPPDATA\hermes\hermes-agent" rev-parse HEAD
hermes profile list
```

O esperado depois desta fase:

- `Get-Command hermes` aponta para `%LOCALAPPDATA%\hermes\bin\hermes.exe`.
- A versão e o commit batem com a tabela acima, até um update deliberado.
- `profile list` mostra `default` com o marcador de perfil ativo, e `learning-os` ao lado. O marcador não pode estar em `learning-os`.

## Perfil e isolamento

O Learning_OS não usa o home pessoal. O perfil tem `config.yaml`, `.env`, `SOUL.md`, sessões, memória e `state.db` próprios.

```powershell
hermes profile create learning-os --no-skills --description "Learning_OS V1 bootstrap. Isolated from the personal Hermes profile."
```

`--no-skills` não semeia o catálogo empacotado e não o sincroniza neste perfil no `hermes update`. Nesta versão a skill `hermes-agent` continua: ela é essencial e o código recusa desligá-la. As outras skills empacotadas ficam no perfil `default`.

Não rode `hermes profile use learning-os`. Isso tornaria o Learning_OS o Hermes de todo comando `hermes` sem `-p`.

Não defina `HERMES_HOME` permanente, e não aponte `HERMES_HOME` para este repositório. Sessão e segredo ficariam no código.

O instalador também cria `%USERPROFILE%\.local\bin\learning-os.bat`. Nesta máquina essa pasta não está no PATH. O arranque suportado é o script do repositório ou `hermes -p learning-os`.

O template sem segredo está em [../../learning_os/hermes/config.example.yaml](../../learning_os/hermes/config.example.yaml). O `SOUL.md` versionado está em [../../learning_os/hermes/SOUL.md](../../learning_os/hermes/SOUL.md). Os dois arquivos vivos estão no home do perfil, não no Git.

Nesta máquina os overrides já foram aplicados com `hermes -p learning-os config set`. O curator do perfil está em pausa (`hermes -p learning-os curator pause`).

## Provedor e modelo

O primeiro ambiente usa o provider nativo `kimi-coding` e o modelo `kimi-for-coding`. Isso não escolhe o modelo da arquitetura. GLM (`zai`), MiMo (`xiaomi`) e StepFun (`stepfun`) também são providers de primeiro nível neste commit. Não há roteador próprio.

Ao gravar `model.provider: kimi-coding`, esta versão apagou o `model.base_url` que apontava para OpenRouter. Não reponha essa URL.

A chave ainda não está no perfil. A chamada de prova devolveu:

```text
No usable credentials found for provider 'kimi-coding'. Set KIMI_API_KEY, KIMI_CODING_API_KEY.
```

Grave uma das duas variáveis só no `.env` do perfil:

```text
%LOCALAPPDATA%\hermes\profiles\learning-os\.env
```

O nome é `KIMI_API_KEY` ou `KIMI_CODING_API_KEY`. O valor não aparece neste documento.

Os nomes, sem valores, estão em [.env.example](../../.env.example).

Não use `hermes setup --portal` neste perfil. O refresh de alguns logins OAuth é gravado no `auth.json` da raiz e compartilhado entre perfis.

## Toolsets

Desligados no perfil: `memory`, `delegation`, `session_search`, `web`, `cronjob`, `kanban`.

Ligados pelo default do CLI, e usados na verificação: `file` e `vision` (`vision_analyze`). Também seguem ligados, porque esta fase não os desligou: `terminal`, `skills`, `browser`, `clarify`, `code_execution`, `computer_use`, `connections`, `image_gen`, `todo`, `tts`. O veto de arquivo na tentativa fechada espera o plugin.

Memória pedagógica desligada: `memory.memory_enabled: false`, `memory.user_profile_enabled: false`, `memory.nudge_interval: 0`.

Escrita de skill: `skills.write_approval: true`. Escrita do agente fica em estágio. Ninguém aprova o estágio nesta fase. `skills.create_dir` não aponta para o repositório.

MCP: nenhum servidor, no perfil e no default. API server e gateway de mensagens não foram iniciados.

`terminal.cwd` é o caminho absoluto deste workspace. `terminal.home_mode` é `auto`: o isolamento é o home do perfil, não um `HOME` separado de git ou ssh.

## Skills

As skills pedagógicas são de projeto, no Git:

```text
.hermes/skills/learning-protocol/SKILL.md
.hermes/skills/crystallography/SKILL.md
```

O Hermes só descobre skill de projeto se o diretório, ou um ancestral, tiver `.git`. Este workspace ganhou `git init` e nenhum commit.

Confiança, gravada só no perfil:

```powershell
hermes -p learning-os skills trust "c:\Users\GabrielD\Documents\2. Áreas\Educação\Agent"
hermes -p learning-os skills list
```

A lista do perfil mostra `learning-protocol` e `crystallography`. A lista do `default` não mostra essas duas. Os arquivos não foram copiados para `profiles\learning-os\skills\`.

O curator não reescreve skill de projeto. `skill_manage` ainda pode editar skill num diretório gravável; `write_approval` estagia essa escrita.

## Como iniciar

Na raiz do workspace:

```powershell
.\scripts\start-learning-os.ps1
```

O script não altera PATH nem `HERMES_HOME`. Ele chama `hermes -p learning-os` com o diretório corrente neste repositório.

Equivalente:

```powershell
hermes -p learning-os
```

Com a chave no `.env` do perfil, a prova de uma frase:

```powershell
hermes -p learning-os --cli chat --oneshot -Q -q "Diga apenas: Learning_OS" --max-turns 1
```

Sem a chave, o comando termina com o erro de credencial acima. Isso não é falha do CLI.

## Segredos

- Chave só em `%LOCALAPPDATA%\hermes\profiles\learning-os\.env`.
- `.gitignore` na raiz ignora `.env`, `auth.json` e `state.db`.
- Não commitar o home do Hermes.
- O `.env` pessoal em `%LOCALAPPDATA%\hermes\.env` não recebeu chave nesta fase.

## Problemas neste Windows

- Comando `hermes` ausente: o PATH do usuário ainda não foi recarregado. Use o caminho completo de `hermes.exe` ou abra outro terminal.
- `UnicodeEncodeError` no console: o Hermes desta versão força UTF-8. `HERMES_DISABLE_WINDOWS_UTF8=1` volta ao código de página antigo e não é o ajuste normal.
- Caminho com acento e espaço (`2. Áreas\Educação`): `terminal.cwd` e `skills trust` usam o caminho absoluto. O terminal do Hermes passa por Git Bash. Se um comando de arquivo falhar só nesse caminho, o sintoma fica no log, não num segundo home.
- `hermes update` no meio do bootstrap: não rodar. O aviso de “3 commits behind” não é um upgrade obrigatório.
- Alias `learning-os` não encontrado: `%USERPROFILE%\.local\bin` não está no PATH. Use o script ou `hermes -p learning-os`.
- Computer Use pediu UAC no fim da instalação e ficou adiado. Não faz parte deste perfil pedagógico. Não rode `hermes computer-use install` para destravar o tutor.
- Skill de projeto invisível: falta `.git` na árvore, ou `hermes -p learning-os skills trust` não foi feito neste perfil.
