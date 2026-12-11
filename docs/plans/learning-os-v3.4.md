# Learning_OS V3.4 — plano: sem comandos e sem terminal

**Data:** 2026-12-10. **Base:** V3.3 em develop (S-162…S-172), com as correções do H13 na fila (S-193…S-196). **Decisões:** ADR-019.

## 1. O que o Gabriel pediu (10/12)

"Esses comandos de / … é complicado lembrar e entender essa quantidade de comandos. Elas não deveriam fazer parte de dada área do sistema? Ao invés do /import, na aba Biblioteca deveria ter um lugar para arrastar e soltar." E, desde a V3.2: parar de abrir terminal para abrir o sistema.

**Meta da versão:** um aprendiz faz tudo o que o Learning_OS oferece sem digitar uma barra e sem abrir um terminal. A "/" fica como atalho para quem quiser.

## 2. Inventário (develop em `a36e9b0`)

São 33 comandos registrados. Os botões que já existem enviam comandos por trás (estudar, capítulos, gerar perguntas, simulado, treino, regras, rotina, hoje, aprofundar, fontes, notas, mapa, orçamento, backup restaurar, sync status, digitalizar, edital).

Sem controle na web hoje:
- **Biblioteca:** `/library import`, `reextract`, `figures`, `classify`, `review`; `/figure approve|revoke`.
- **Provas:** `/bank import|build|generate|remove`; `/profile` (trocar e adicionar perfil); `/exam` em parte (`remediate`, `retest` vêm do treino).
- **Aprofundar:** `/explore`, `/investigate`, `/synthesize`, `/synthesis`, `/approve-synthesis`, `/reject-synthesis`.
- **Progresso:** `/progress`, `/usage`, `/coverage`, `/portfolio`, `/rubric`.
- **Percursos:** `/next`, `/route`.
- **Revisões e lembretes:** `/remind ics|auto|status`.
- **Configurações:** `/backup` (criar, listar, verificar), `/sync export|import|conflict`.
- **Idiomas:** `/listening`, `/video`.

## 3. Specs

| Spec | O quê |
|---|---|
| S-197 | **Mapa de comandos** (`web/command-map.ts`): cada comando e subcomando registrado tem uma área e um controle, ou está marcado `terminalOnly` com motivo. Um teste falha quando surge comando sem lugar. A paleta da "/" mostra o nome em português, a área e "abrir na área". |
| S-198 | **Biblioteca sem comandos:** arrastar e soltar ou "Abrir arquivo" (PDF e imagens), com upload para a pasta de dados e importação com progresso. Menu por fonte: reprocessar texto, figuras (galeria com aprovar ou retirar), classificar, idioma, revisar itens, remover. |
| S-199 | **Provas sem comandos:** "Importar prova" (arrastar o PDF da prova e do gabarito), "Montar banco" com estimativa de custo e confirmação, gerar recortes (S-196), gerar questões, remover banco, perfis (trocar, adicionar de um arquivo, escolher entre os que vêm com o sistema). |
| S-200 | **Aprofundar, Progresso, Percursos e Idiomas sem comandos:** explorar e investigar, sínteses (gerar, aprovar, rejeitar com motivo), progresso, uso, cobertura, portfólio, rubricas, próximo alvo, rota por fase, listening e vídeo. |
| S-201 | **Revisões e Configurações sem comandos:** lembretes (.ics, automático e status), backup (criar, listar, verificar, restaurar), sincronizar (exportar, importar, conflito) e orçamento. |
| S-202 | **Abrir sem terminal:** atalho na área de trabalho e no menu Iniciar, ícone na bandeja (abrir, encerrar, iniciar com o Windows), uma instância só, navegador aberto sozinho e "Encerrar" também em Configurações. |
| S-203 | **UAT V3.4:** seção 24 do `uat:auto` mais o H15 (um dia de uso sem digitar "/" nem abrir terminal). |

## 4. Ordem

- A S-197 vem primeiro: o mapa é a base do teste das outras.
- **Pares que colidem:**
  - S-198 e S-199 (`web/server.ts`, por causa da rota de upload genérica): a S-198 cria a rota, e a S-199 depende dela;
  - S-200 e S-201 (`app.js`): a S-201 depende da S-200.
- A S-202 não toca a web além de `web/server.ts` (rota de encerrar e arquivo de instância). Ela depende da S-193, que ajusta portabilidade no Windows, e vai em paralelo às de área.
- A S-203 fecha a versão.
- **Merge humano:**
  - S-202, porque cria `launcher/` e mexe em `scripts/` para instalar o atalho;
  - S-197, porque muda a paleta de que todo mundo depende;
  - S-203, porque é o UAT.

  As de área param em review para eu conferir no navegador.

## 5. Decisões do planejador (ADR-019)

- **Um caminho só:** botão envia comando. O botão monta o mesmo comando que a "/" e usa o mesmo extension handler, então não existe lógica duplicada na web. O que é diálogo vira diálogo da S-180 (corrigido na S-194).
- **Upload:** o arquivo vai para a pasta de dados do aprendiz (`<data>/inbox/`), nunca para o repositório. A importação recebe o caminho dessa pasta. O limite é 300 MB por arquivo, e a rota exige o token de sessão.
- **Abrir sem terminal sem Electron:** o lançador é um script do Windows (PowerShell com `NotifyIcon`, sem dependência nova) que sobe `npm run web` escondido e abre o navegador. Num segundo clique, ele só abre a URL da instância que já está rodando (`<data>/web-instance.json` com porta e token, legível só pelo usuário). Não há processo residente quando o sistema está fechado.

## 6. Itens humanos

- **H15:**
  1. Abrir pelo atalho.
  2. Importar um livro arrastando.
  3. Dividir em capítulos, gerar perguntas e estudar.
  4. Importar uma prova arrastando e fazer um treino.
  5. Gerar o .ics.
  6. Fazer backup.
  7. Exportar para o notebook.
  8. Encerrar pela bandeja.

  Tudo isso sem digitar "/" e sem terminal.
