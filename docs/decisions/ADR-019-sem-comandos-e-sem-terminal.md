# ADR-019 — Sem comandos e sem terminal: botão envia comando, upload para a pasta de dados, lançador sem Electron

**Data:** 2026-12-10. **Status:** aceito. **Contexto:** V3.4 (`docs/plans/learning-os-v3.4.md`).

## Contexto

O aprendiz precisava lembrar 33 comandos com subcomandos e abrir um terminal para subir o sistema. O teste H13 de 10/12 mostrou que isso é a maior fonte de atrito, maior que os defeitos de tela.

## Decisões

1. **Botão envia comando.**
   - Todo controle da web monta a mesma linha de comando que a "/" e a manda por `/api/input`. Não existe rota da web que repita a regra de um comando.
   - O mapa `web/command-map.ts` liga comando, área e controle. Um teste garante que todo comando registrado aparece no mapa ou é `terminalOnly` com motivo.
2. **A "/" continua.** É o atalho. A paleta mostra o nome em português e a área de cada comando.
3. **Upload para a pasta de dados.**
   - Os arquivos que o aprendiz solta na web vão para `<data>/inbox/<data-hora>-<nome>`, com nome saneado.
   - Nunca vão para o repositório, nunca saem da máquina e nunca entram em Git (invariante 11).
   - A rota aceita PDF, PNG, JPEG, JSON (perfil) e `.ics`, até 300 MB, e exige o token de sessão.
4. **Lançador sem Electron.**
   - Um script PowerShell (`launcher/learning-os.ps1`) com ícone na bandeja via `System.Windows.Forms.NotifyIcon`. Não há dependência nova: Node e npm já existem na máquina.
   - Um atalho `.lnk` instalado por `npm run launcher:install`.
   - A instância registra `<data>/web-instance.json` (porta, token, pid), com permissão só do usuário. Um segundo clique reaproveita a instância. O arquivo some ao encerrar.
   - "Iniciar com o Windows" é opcional e desligado por padrão.
   - macOS e Linux ganham um `.command` ou `.desktop` simples, sem bandeja.

## Consequências

- Comandos novos precisam de lugar na web, ou o teste falha. Isso entra em `AGENTS.md` na S-197.
- O token de sessão continua por instância. O lançador abre a URL com o token, então o aprendiz não precisa copiá-lo.
- Electron ou Tauri ficam para quando houver motivo (notificação nativa, arquivo `.exe` assinado). Não é o caso agora.
