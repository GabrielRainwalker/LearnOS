# Learning_OS — Plano V3.1: provas e concursos, figuras nas questões, modelos e chaves pela interface

**Data:** 2026-11-29. **Base:** `main` = v3.0.1, `develop` sem pendências (S-118 foi a última).
**Origem:** uso real na semana do ENADE 2026 (24–28/11). Os bancos foram montados fora do sistema e importados com `/bank import`. O estudo foi feito com `/exam`, e os problemas estão nas seções 1 e 2.

## 1. Pedido do Gabriel (2026-11-29)

- **Modelos e chaves:** lista de modelos sem limitar às IAs já configuradas, lista de provedores quando o modelo tem mais de um, campo da chave de API e a chave salva no PC.
- **Figuras nas questões:** tanto nas questões do livro que têm figura quanto nas das provas e concursos.
- **`/exam`, `/exam submit` e `/progress`:** precisam melhorar. No terminal o `/progress` "não ficava salvo".
- **Aba Provas/Concursos com sub-abas,** inclusive a que mostra os bancos, e a IA montando o banco a partir das provas, como ele já fez por fora com bom resultado.

**Decisões (AskUserQuestion, 2026-11-29):**
- **H1 — Chaves:** no `auth.json` do Pi (ADR-015).
- **H2 — Ordem:** provas primeiro, depois figuras e construtor de banco, depois configuração, depois as telas.
- **H3 — Banco montado pela IA:** é importado **direto**, sem tela de revisão. Em troca, o construtor grava o JSON ao lado e lista os problemas encontrados, e o `/bank import --replace` permite corrigir e reimportar.

## 2. O que deu errado no uso (diagnóstico do planejador)

| Sintoma | Causa no código (develop) | Spec |
|---|---|---|
| O `/progress` mostra "nenhum padrão de erro recorrente" depois de simulados. | O `/progress` só lista `recurring(closedAttemptsForRecurrence())`, que são diagnósticos recorrentes. Tentativas de simulado não têm diagnóstico, e o resultado do simulado não é guardado em lugar nenhum: o relatório é calculado e mostrado uma vez. | S-119, S-120 |
| O `/exam` interrompido não volta. | O pack `exam.simulation` vive só dentro de `commands/adaptive/exam.ts` e não está no registro de packs, por isso o `Harness.resume` e o `/study-resume` não o reconstroem. O prazo também não é rearmado. | S-121 |
| As discursivas ficam "pendentes" para sempre. | Sem `helper.rubric` configurado, a correção não roda, e não há comando para corrigir depois. | S-122 |
| Não dá para corrigir um banco importado. | `addBank` recusa `bank_exists`, e não existem `remove` nem `replace`. | S-123 |
| Uma questão fica irrespondível sem a figura ou o código. | O esquema do banco é só texto. | S-124 (ADR-014) |
| A extensão não carrega fora do `pi -e .`. | O `settings.json` do workspace aponta para `git:…@v2/pi`, um branch que não existe mais. | S-130 |
| O tutor aparece vazio no site e o `/model` não funciona lá. | A web não mostra a mensagem de erro do provedor e só envia `prompt`. | S-131, S-132 |
| `$env:` é necessário em cada terminal. | A chave vem só de variável de ambiente. | S-131 (ADR-015) |

## 3. Faixas e ondas

```
Faixa A — simulados     S-119 resultados gravados + histórico → S-120 /progress → S-121 retomada → S-122 opções, recorreção, modelo padrão
Faixa B — bancos        S-123 show/remove/replace → S-124 figuras nas questões (ADR-014) → S-125 perfis de prova (edital) e /exam --profile
Faixa C — construtor    S-126 páginas → rascunho de questões → S-127 gabarito, padrão, habilidades, edital, /bank build → S-128 recorte de figuras
                        S-129 /bank generate (questões inéditas no estilo da banca)
Faixa D — modelos       S-130 inicializador (npm run study) e extensão sempre carregada → S-131 backend de config (review) → S-132 página de config e erros no chat
Faixa E — telas         S-133 área Provas (sub-abas) → S-134 simulado no site
Fecho                   S-136 figura de livro aprovada como estímulo (review) ┃ S-135 UAT V3.1 + H12 (review)
```

São 18 specs (S-119…S-136). As faixas A, B e D começam juntas (onda 0: S-119, S-123 e S-130, sem arquivo em comum). A faixa C começa depois da S-122, porque os helpers do construtor usam o modelo padrão definido nela. Os arquivos compartilhados são `exam.ts`, `bank.ts`, `evidence-store.ts` e `web/server.ts`. Nesses pontos, as faixas são ligadas por `deps` ou serializadas pelo despacho com detecção de conflito (S-53).

## 4. Ordem forçada

- **Migrações learner:** 0015 = S-119 (`exam_results`).
- **Migrações evidence:**
  - 0008 = S-124 (`question_figures`);
  - 0009 = S-125 (`exam_profiles` + `question_banks.profile_id`);
  - 0010 = S-127 (`bank_builds`, rascunhos retomáveis);
  - 0011 = S-136 (`stimulus_approvals`), por isso a S-136 depende da S-127.
- **`commands/adaptive/exam.ts`:** S-119 → S-121 → S-122 → S-124 → S-125.
- **`commands/sources/bank.ts`:** S-123 → S-124 → S-127 → S-129.
- **`web/server.ts` (tabela de rotas):** S-130 → S-131 → S-133 → S-134.
- **`scripts/uat/scenarios.ts`:** só a S-135.

## 5. Decisões técnicas do planejador

- **Nota de simulado nunca credita slot** (invariante 1). `exam_results` é um registro de desempenho, não de maestria. O `/progress` mostra as duas coisas separadas.
- **Modelo padrão dos helpers.** Quando `helper.rubric`, `helper.extract` ou `helper.vision` não estiverem configurados, o helper usa o modelo atual da sessão e avisa isso no relatório, em vez de deixar a correção pendente. Toda chamada continua passando pelo portão de orçamento.
- **Construtor de banco.**
  - **Texto:** o Poppler extrai o texto (modo padrão do `pdftotext`, que acerta as duas colunas). Página sem texto vai para o helper de visão.
  - **Montagem:** o modelo só **estrutura**, com JSON validado.
  - **Gabarito:** nunca é inventado. Ele vem do PDF de gabarito. Sem gabarito, a questão entra sem chave, ou seja, só como prática.
  - **Orçamento:** o construtor tem limite próprio (`--max-usd`, padrão US$ 2). Mostra a estimativa antes, para no limite e guarda o rascunho para retomar.
- **Questões geradas** (`/bank generate`): banco separado, `origin: ai_generated`. Cada questão passa por uma resolução independente, numa segunda chamada sem a chave, que precisa concordar com a chave. Questões parecidas demais com as originais são recusadas (n-gramas, limiar na spec).
- **Perfil de prova.** O edital vira um perfil com seções, quantidade de questões, tempo, número de alternativas e objetos de conhecimento. `/exam --profile` monta a prova no formato do edital, por exemplo o ENADE 2026: FG com 15 questões e CE com 30 + 1 discursiva.
- **Telas.** As abas novas seguem o estilo atual do site. O redesenho do canvas (Claude Design) é a V3.2 e reaproveita estas rotas e visões.

## 6. Revisão humana (`auto-merge: false`)

S-130 (`package.json` e a forma como o Pi é iniciado), S-131 (rota `config` e `auth.json`), S-136 (política de visibilidade, invariante 3) e S-135 (UAT).

## 7. Itens humanos

- **H12:** montar um banco de uma prova real com `/bank build`, fazer um simulado pelo site com figura, ver o histórico em Provas › Simulados, trocar o modelo e a chave pela página de configuração e fechar o terminal no meio de um simulado e retomar.
