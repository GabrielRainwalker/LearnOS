# ADR-021 — Módulos por área no site, e sessão parada vira sessão suspensa

**Data:** 2026-12-14. **Status:** aceito. **Contexto:** V3.6 (`docs/plans/learning-os-v3.6.md`).

## 1. Um arquivo por área, nenhum arquivo central que toda spec precise tocar

- **Cliente:** `web/public/app.js` vira só o ponto de entrada. A moldura fica em `web/public/shell/`: cabeçalho, banners, conversa, roteador, coluna de contexto e material. Cada área tem `web/public/areas/<área>.js` e, se precisar, `web/public/areas/<área>.css`, carregado pelo roteador quando a área abre.
- **Servidor:**
  - as rotas ficam em `web/routes/<grupo>.ts`, registradas numa tabela;
  - as views ficam num registro (`web/views/registry.ts`), em que cada `views/<área>.ts` exporta os seus ids;
  - o mapa de comandos fica em `web/command-map/<área>.ts`.
- **Regra para specs futuras:** uma spec de área lista só os arquivos da sua área. Quem precisar mexer na moldura, no registro ou nas regras de design faz uma spec própria.

## 2. Sessão parada há mais de 12 h é suspensa

- Ao iniciar, e a cada nova sessão do Pi, a extensão suspende o exercício ou treino ativo sem atividade há mais de 12 h. Suspender é soltar o exercício (como o `/explore` faz) e gravar `suspendedAt`.
- Sem exercício ativo, a fonte volta a ficar visível pela regra de fase (invariante 3), e o resto do sistema deixa de ficar fechado.
- **Retomar uma tentativa fechada depois de uma suspensão marca o item como exposto** (taint, como uma dica acima de H0). O aprendiz pode ter lido a fonte enquanto estava suspensa, então aquele item não preenche mais vaga (invariante 1). Ele segue com um item novo (vary).
- Treino diagnóstico e simulado: o simulado continua sujeito ao prazo (S-104). O treino diagnóstico suspenso é retomado na mesma questão, registrada como "retomada após pausa". Nada disso preenche vaga.
