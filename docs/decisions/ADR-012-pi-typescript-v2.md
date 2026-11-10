# ADR-012 — V2 sobre o Pi, em TypeScript; Hermes retirado

## Status

Accepted (2026-11-10)

## Context

A V1 rodava como plugin do Hermes Agent. ~70 % do código (`surface/`, `app/`, scripts de certificação em 150 estágios) existia para satisfazer o runtime, não a pedagogia. Os atrasos vieram da rigidez e das exigências do Hermes, não do protocolo. O [ADR-004](ADR-004-hermes-runtime-substituivel.md) já dizia que o runtime é substituível.

O Pi (`@earendil-works/pi-coding-agent`) oferece o que o plugin Hermes fazia, com menos atrito: extensões em TypeScript carregadas sem build, eventos `tool_call` (veto), `before_agent_start` (reinjeção de estado), `context` (filtrar o que o modelo vê), `input` (transformar a mensagem do aprendiz), `turn_end`; skills no padrão Agent Skills; `AGENTS.md` como contexto; troca de modelo com `/model`; SDK para uma UI própria depois.

## Decision

1. O Learning_OS v2 é **um pacote Pi**: `extensions/learning-os` (autoridade), `skills/*` (julgamento), `prompts/*`. O workspace do aprendiz contém só `AGENTS.md` (identidade do tutor) e `.pi/settings.json`.
2. Linguagem única: **TypeScript**, Node ≥ 22.13, sem dependências de runtime em `src/` (`node:sqlite`, `node:test`). `src/` não importa nada do Pi.
3. A V1 em Python permanece na tag `v1-baseline-clean`. É removida da árvore de `v2/pi` em diante. Comportamento é portado; código, não.
4. Fechamento de fonte passa a valer também no **contexto do modelo** (hook `context`), fechando a pergunta aberta do ADR-010 sobre "o que o modelo ainda recebe".
5. Superfície: TUI do Pi (widget + status) até M4; UI web só depois, via SDK em modo RPC, reutilizando `src/`.
6. Modelos do tutor: qualquer provider do Pi (`models.json`); troca a qualquer momento. Nenhum modelo é a arquitetura (ADR-008 mantido).

## Consequences

- Os ADRs 001–011 continuam válidos; onde dizem "Hermes", leia "runtime (Pi)". O [ADR-004](ADR-004-hermes-runtime-substituivel.md) é superado neste ponto por este ADR.
- `docs/architecture/hermes-learning-os-boundary.md` e `implementation-minimum.md` passam a ser históricos; o mapa atual está em `Learning_OS_v2_Plano_Arquitetura_Pi.md` (projeto) e na seção 3 do plano.
- Desenvolvimento: specs em `docs/specs/`, executadas por agentes do OpenCode num sandbox Docker, orquestradas pelo Claude Code (`CLAUDE.md`). `main` só recebe releases com aceite humano; `develop` integra.

## Rejected

Portar Python linha a linha; manter dupla pilha Python + TS; embutir o SDK do Pi numa app própria antes de o ciclo pedagógico passar na TUI; usar OAuth de assinatura de terceiros em ferramentas não oficiais.
