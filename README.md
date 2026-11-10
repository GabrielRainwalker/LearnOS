# Learning_OS v2

Harness pedagógico determinístico, empacotado como extensão do [Pi](https://pi.dev). O tutor (LLM) propõe; o harness transiciona, esconde a fonte, registra tentativas e recusa o que viola o contrato. Baseado no Compasso (4 etapas, 4 gargalos), no manual v1.0 e nos ADRs em `docs/decisions/`.

A V1 (Hermes, Python) está preservada na tag `v1-baseline-clean`. A v2 porta o comportamento, não o código — ver [ADR-012](docs/decisions/ADR-012-pi-typescript-v2.md).

## Estrutura

| Pasta | O que é |
|---|---|
| `src/core` | máquina de estados, validação do `TutorTurn`, política de hint/slots — sem Pi, sem I/O |
| `src/packs` | pacotes de domínio (verificador, slots, cues, templates) — `crystallography` é o de referência |
| `src/state` | persistência (`node:sqlite`) — S-03 |
| `extensions/learning-os` | a ponte com o Pi: tools, hooks, comandos, widget |
| `skills/` | protocolo do tutor e pacotes em Markdown (o lado do julgamento) |
| `examples/learner-workspace` | como um aprendiz usa: `AGENTS.md` do tutor + `.pi/settings.json` + `models.json` |
| `docs/specs` | fila de trabalho para os agentes de código |
| `docker/`, `opencode.json`, `scripts/` | sandbox e agentes de desenvolvimento |

## Desenvolver

```bash
npm install            # só devDependencies (typescript, tsx, @types/node)
npm run check          # tsc
npm test               # node:test — inclui o fixture canônico ponder_bragg_2theta
```

Fluxo com agentes: `CLAUDE.md` (Claude Code orquestra) → `docs/specs/QUEUE.md` → `scripts/run-spec.sh S-xx` (OpenCode no Docker: coder → tester → reviewer → shipper) → PR em `develop`. `main` só com aceite humano.

## Usar o tutor

Ver `examples/learner-workspace/README.md`. Troque o modelo do tutor a qualquer momento com `/model`; a pedagogia não muda.
