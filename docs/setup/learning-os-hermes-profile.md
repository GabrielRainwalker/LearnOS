# Perfil Hermes do Learning_OS

O que o perfil `learning-os` é, e o que ele ainda não faz. Instalação e comandos: [hermes-setup.md](hermes-setup.md). Fronteira de capacidade: [../architecture/hermes-learning-os-boundary.md](../architecture/hermes-learning-os-boundary.md).

## Identidade

Um tutor. O Hermes executa o turno. O Learning_OS é a pedagogia.

O domínio carregado é cristalografia quantitativa: dhkl cúbico, Lei de Bragg, θ e 2θ. Não há pacote genérico de matemática e não há segundo domínio. [ADR-001](../decisions/ADR-001-nucleo-e-pacotes-de-dominio.md).

Três textos carregam isso, em papéis diferentes:

- `SOUL.md` do perfil, copiado de [../../learning_os/hermes/SOUL.md](../../learning_os/hermes/SOUL.md). Identidade. Não guarda slot.
- `.hermes.md` na raiz do workspace. Entra no contexto da sessão. Diz que texto de fonte é dado e que `learn/`, `compasso/` e `p_pdf_plan/` não se alteram.
- Skills de projeto `.hermes/skills/learning-protocol` e `.hermes/skills/crystallography`. Política curta, com ponte para `docs/`. Não escrevem maestria.

O plugin do `TutorTurn` não está instalado. Até lá, a skill é instrução, não portão. A sessão não deve afirmar que um slot foi gravado ou que uma ferramenta foi vetada.

## Isolamento

| Peça | Onde vive |
| --- | --- |
| Binário e código | `%LOCALAPPDATA%\hermes`, compartilhado |
| Config, `.env`, `SOUL.md`, sessão, memória | `%LOCALAPPDATA%\hermes\profiles\learning-os` |
| Skills pedagógicas | `.hermes/skills/` deste repositório |
| Chave | `.env` do perfil, fora do Git |

Entrada: `.\scripts\start-learning-os.ps1` ou `hermes -p learning-os`. O perfil ativo do comando `hermes` sem `-p` continua `default`.

`hermes profile use` não foi executado.

O home pessoal não recebeu o `SOUL.md` do tutor, a lista de skills pedagógicas nem a chave. A confiança do diretório do projeto está em `skills.trusted_project_dirs` do perfil. No `default`, essa lista está vazia.

## Toolsets e o que o Hermes já faz

Desligados: `memory`, `delegation`, `session_search`, `web`, `cronjob`, `kanban`.

Memória interna desligada. Curator do perfil em pausa. `skills.write_approval: true`.

Arquivo e visão ficam ligados. `vision_analyze` existe no toolset `vision` deste commit. Uma chamada real de visão não rodou: não há chave, e não se mediu se `kimi-for-coding` vê imagem.

MCP não está configurado. API server e gateway não foram iniciados. Delegação não entra na V1 ([ADR-007](../decisions/ADR-007-um-tutor.md)).

O provider do perfil é `kimi-coding`, modelo `kimi-for-coding`. É a configuração do primeiro ambiente. [ADR-008](../decisions/ADR-008-gateway-de-modelos.md) continua: nenhum modelo é a pedagogia, e não há roteador.

## Material de fonte

`terminal.cwd` é a raiz deste workspace. O agente, quando houver modelo, pode ler `docs/` e `p_pdf_plan/ponder_test.txt` pelas ferramentas de arquivo. Não há pipeline de PDF. Texto de fonte é dado. Não resumir o material no lugar da leitura.

O plugin ainda não veta escrita. A proteção desta fase é a instrução em `.hermes.md` e a conferência, depois do trabalho, de que `learn/`, `compasso/` e `p_pdf_plan/` não mudaram.

## O que continua sendo código do Learning_OS

Não está neste perfil:

- ferramenta `TutorTurn`;
- `pre_tool_call` do harness e `pre_llm_call` que relê o estado;
- armazenamento do aprendiz e loja de evidência;
- verificador numérico;
- escrita de slots;
- veto de arquivo e de visão na tentativa fechada.

Os hooks existem no Hermes instalado. O plugin que os usa não.

## Mapeamento do `learn`

Conceitos. Nenhum arquivo do Pi foi copiado. `learn/` não foi modificado.

| Peça do Pi | No Hermes | No Learning_OS |
| --- | --- | --- |
| `learn/skills/teach` | Skill de projeto, carregada sob demanda | `learning-protocol`: uma ação, quatro gargalos, fonte fechada, hint, sem gravar fluência. Não é o ciclo probe, plan, teach, nem o quiz |
| `learn/skills/visualize` | Fora da V1 | A regra de não desenhar quando a equação basta fica para quando houver diagrama. Não é esta fase |
| `learn/extensions/quiz.ts` | Não portar | Revela o gabarito. O harness recusa esse comportamento |
| `learn/extensions/ask-user-question.ts` | A conversa do Hermes | A produção do aprendiz é a mensagem seguinte. O toolset `clarify` existe e não é o protocolo |
| `learn/extensions/md-log.ts` | Sessão em `state.db` | Sem log paralelo |
| `learn/extensions/visual-tools/` | Ferramentas de arquivo e de visão | `safe_bash`, tmux e as ferramentas do Pi ficam de fora |
| `learn/agents/researcher.md` | `web` e `delegate_task` | Os dois toolsets estão desligados. Curso com material fornecido não usa a web como fonte |
| `learn/agents/mermaid-maker.md`, `svg-maker.md` | `delegate_task`, desligado | Contexto isolado é a ideia. A definição de agente do Pi não se porta. Classe de figura continua do Learning_OS, depois da V1 |

Ficam de fora por serem do Pi: API `@mariozechner/pi-coding-agent`, subagente em tmux, LaTeX pensado para Obsidian, modelo cravado no front matter do researcher.
