# Modelos em uso (2026-11-10)

Todos os agentes de desenvolvimento usam o **OpenCode Go** (provider `opencode-go`, $10/mês). O tutor usa a sua chave Moonshot. Nenhum modelo é a arquitetura (ADR-008): trocar é editar `opencode.json` ou `models.json`.

| Papel | Agente | Modelo | Cota mensal no Go | Por quê |
|---|---|---|---|---|
| Implementação | `coder` | `opencode-go/deepseek-v4.1-flash` | $100 | maior cota do plano; forte em código |
| Testes/correção mínima | `tester` | `opencode-go/deepseek-v4.1-flash` | (mesma) | mesma cota, prompt restrito |
| Rebase/conflitos | `integrator` | `opencode-go/deepseek-v4.1-flash` | (mesma) | só roda em conflito |
| Revisão (read-only) | `reviewer` | `opencode-go/glm-5.3-flash` | $60 | modelo diferente do coder = segundo par de olhos |
| **Escalação** | `coder-pro` | `opencode-go/deepseek-v4-pro` | **$15** | só depois de o flash esgotar os retries; cota pequena → raro por desenho |
| Publicação | `scripts/ship.sh` | nenhum | — | determinístico, único com `GH_TOKEN` |
| Planejamento/revisão humana-assistida | Claude Code | assinatura Claude | — | fora do OpenCode (regra da Anthropic) |
| Tutor (Pi) | `/model` | `moonshot/kimi-k3` (sua chave) · `opencode-go/*` opcional | — | troca a qualquer momento; o harness não muda |

Cotas do Go são em dólares de uso: 20 % do mensal a cada 5 h, 50 % por semana. DeepSeek exige região **Global** nas configurações de privacidade do workspace.

Escalação (`scripts/scheduler.ts`): coder (flash) → retry com o erro → **coder-pro** uma vez → `blocked`. `LEARNOS_ESCALATE=0` desliga. Alternativas de escalação se o V4 Pro acabar: `opencode-go/kimi-k3.1-pro` ($15), `opencode-go/glm-5.3` ($15), `opencode-go/qwen3.8-max` ($15).
