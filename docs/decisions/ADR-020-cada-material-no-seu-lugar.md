# ADR-020 — Cada material no seu lugar: histórico por material, só padrões básicos em conjunto

**Data:** 2026-12-11. **Status:** aceito. **Contexto:** V3.5 (`docs/plans/learning-os-v3.5.md`).

## Decisões

1. **O material é a unidade de organização da web.** Material é cada fonte importada (livro, apostila) e cada concurso. O pertencimento é derivado, nunca duplicado:
   - um alvo pertence aos materiais de `Target.sourceIds`;
   - uma tentativa ou sessão pertence ao material do seu alvo.
2. **O histórico vem da LearnerStore, não do transcript** (invariante 6). A view `material.history` lê sessões, tentativas, diagnósticos e lacunas pelos alvos do material. O transcript do Pi não é fonte de histórico.
3. **Específico fica no material; básico cruza materiais.**
   - **Específico:** os diagnósticos, lacunas e erros de um alvo aparecem só na página e no Estudar daquele material.
   - **Básico:** a recorrência por habilidade transversal (S-69/S-70) é a única visão que junta materiais. Ela fica em Progresso › Padrões que se repetem, e cada padrão diz em quais materiais apareceu.
   - Nenhuma regra nova de diagnóstico: continuam as quatro (invariante 7).
4. **Uma conversa por material.** Escolher um material em Estudar abre uma sessão do Pi própria para ele (RPC `new_session`, se existir; se não existir, uma sessão nova do Learning_OS com a conversa visível limpa) e manda `/study <material>`. Voltar ao material retoma a última sessão dele (`Harness.resume`).
5. **A fonte fechada continua mandando.** O histórico e a estante seguem `visibilityForPhase` (invariante 3): com a fonte fechada, mostram títulos, datas, contagens e diagnósticos, nunca texto da fonte nem chave.
