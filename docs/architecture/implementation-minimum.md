# Mínimo a construir

O que a V1 implementa de fato. A fronteira com o Hermes está em [hermes-learning-os-boundary.md](hermes-learning-os-boundary.md). O aceite continua em [../plans/learning-os-v1.md](../plans/learning-os-v1.md).

O Hermes está instalado neste Windows, commit `eb8d21f482142c236550762ebdb5df4004c39696`, perfil `learning-os`. O procedimento está em [../setup/hermes-setup.md](../setup/hermes-setup.md). A lista de verificação da fronteira ainda não passou: os itens que exigem plugin, a frase real de memória e a chamada com chave continuam abertos. Sem isso, o plugin não entra no aceite. Não atualizar o Hermes antes de refazer essa lista.

## Forma da V1

```text
Hermes (loop, sessão, provider, superfície)
+ perfil com toolsets reduzidos e skill pedagógica sem auto-escrita
+ um plugin Learning_OS
+ um armazenamento do plugin (estado do aprendiz e loja de evidência)
+ duas skills (protocolo e cristalografia)
+ um corpus mínimo de registros
+ um ciclo: ler, tentar fechado, errar 2θ, hint, acertar sob hint, slot vazio
```

## Componentes próprios

1. Plugin Hermes.
   - Ferramenta de `TutorTurn`.
   - `pre_tool_call` aplica o contrato do harness.
   - `pre_llm_call` relê o estado.
   - Verificador: ±0,02 nm em dhkl, ±0,05° em θ e 2θ.
   - Único escritor de slots.
   - Recusa `common` inválido, inclusive `lineage: unknown`.
2. Armazenamento do plugin, fora de `state.db` e de `MEMORY.md`.
   - Alvo, fase, visibilidade, hint level, tentativas, diagnóstico, slots, contadores, ponteiro de sessão.
   - `Source`, `Evidence`, `Claim`, `ClaimEvidence`, status de sustentação.
3. Skill do protocolo e skill de cristalografia, versionadas no repositório e carregadas como skills de projeto. O perfil não as reescreve.
4. Registros do corpus do aceite, escritos à mão. A sondagem de página real só acrescenta um asset `original_source_figure` se a confiança não for `failed`.

## Configuração, não código de runtime

- Um provider na configuração do Hermes.
- `SOUL.md` e context file do tutor.
- Toolsets desligados na V1: `memory`, `skills` (escrita), `delegation`, `session_search`, `web`, `cronjob`, `kanban`. Arquivo e visão só na sessão de leitura ou na sondagem, nunca na tentativa fechada.
- Superfície do Hermes, até a sondagem dizer o contrário.

## Ordem

1. Hermes instalado no commit `eb8d21f48`. A lista de verificação da fronteira continua aberta nos itens que exigem plugin, frase real de memória e chave do provider.
2. Perfil e toolsets. Confirmar que memória e skill pedagógica não se reescrevem.
3. Armazenamento vazio e o corpus escrito à mão, com um par `lineage: unknown` que não recebe `common`.
4. Verificador numérico, com 41,361° recusado como 2θ e 43,36° / 43,361° aceitos.
5. Plugin: schema, visibilidade, slot, `common`.
6. Sondagem da superfície. Renderizador mínimo só se ela falhar, e antes do tutor.
7. Skills do protocolo e de cristalografia.
8. Sessão de leitura sem a tentativa no mesmo transcript da tentativa fechada.
9. Fixture `ponder_bragg_2theta` no plugin, com stub no lugar do modelo: hint, 43,361° aceito, slot vazio, sem agenda, prosa de fluência ignorada.
10. Uma chamada real de tutor só depois do stub passar, e só se houver provider configurado. Ela não escolhe o modelo da arquitetura.

## Fora deste mínimo

Loop próprio, roteador de modelos, banco de sessão, memória de longo prazo, cron, kanban, MCP, gateway de mensagens, subagentes, pipeline de PDF, autor de diagrama, UI rica, outros domínios, agenda espaçada, porte de `learn` ou de `compasso`, filtro de prosa em `instruction`, e um segundo modelo vetando maestria.
