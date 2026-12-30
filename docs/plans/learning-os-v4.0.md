# Learning_OS V4.0 — plano: migrar a interface para React, uma área por vez

**Data:** 2026-12-29. **Status:** aceito pelo Gabriel em 29/12, com Revisões como piloto e Estudar em seguida (ADR-024). Nenhuma spec de migração entra na fila antes do portão de entrada (seção 2). **Pesquisa:** relatório "Learning_OS: spec do navegador do CI e se vale trocar de stack" (29/12).

## 1. Decisão

Chegar aos poucos em React + Vite + Tailwind + shadcn/Base UI, uma área por vez, com o servidor, a extensão do Pi e o `src/` intactos. Nunca uma reescrita total.

**O relatório recomenda não migrar agora** e medir por algumas semanas antes. Este plano segue a parte principal (navegador no CI primeiro, piloto pequeno, critério de saída) e diverge no destino, por dois motivos próprios deste projeto:
- `web/public` já tem cerca de 26 mil linhas de JS à mão, com versões próprias de lista, menu, diálogo e chips. Cada uma precisa de teclado, foco e acessibilidade mantidos por nós.
- O Gabriel quer esse destino, e a migração por área permite parar em qualquer ponto.

**O que a migração não resolve:** sobreposição, altura da página e espaçamento são erros de layout e aconteceriam em React também. Quem pega isso é o navegador no pipeline (S-274 e S-275).

## 2. Portão de entrada

A migração só começa com tudo isto pronto:
1. S-272 a S-279 mergeadas. **Feito em 30/12.**
2. `browser (chromium)` verde no develop e incluído em `.github/required-checks.txt`. **Feito em 30/12 (#315).**
3. O Gabriel usou o Estudar em dias reais, com o tutor funcionando, por cerca de uma semana. Migrar antes disso copiaria para o React um fluxo ainda não validado.

## 3. Ordem

| Passo | Área | Linhas hoje | Por quê |
|---|---|---|---|
| 0 | Fundação, sem tela | — | Vite, tokens V3.7 no Tailwind, componentes base, montagem dentro do roteador atual |
| 1 | **Revisões (piloto)** | 444 | A menor área. Tem linha, chips, interruptor e botões: prova toda a fundação com risco baixo |
| 2 | **Estudar** | 2.198, mais 2.218 em `shell/stream.js` e `shell/material.js` | A mais usada, e a mais acoplada: leitor, conversa ao vivo e campo de mensagem |
| 3 | Início, Progresso | 861 e 1.195 | Uso diário |
| 4 | Caderno, Percursos, Aprofundar, Idiomas, Biblioteca | 658 a 1.983 cada | Uma por vez |
| 5 | Concursos, Configurações | 3.064 e 3.661 | As maiores |
| 6 | Moldura (menu, cabeçalho, paleta) | — | Por último. Aqui saem `ui.js` e o CSS antigo |

**Por que não começar por Estudar:** se algo falhar no primeiro passo, precisamos saber se o problema é a fundação ou a tela. Em Estudar os dois se misturariam.

## 4. Riscos deste repositório

- **Token em cada arquivo.** O servidor exige `?t=<token>` até nos arquivos estáticos (S-110), e um `import` gerado pelo Vite não leva o token: receberia 401. Proposta: um pacote único, sem divisão em pedaços, carregado pelo mesmo mecanismo de hoje (`module-suffix.js`).
- **Etapa de build.** Hoje basta `git pull` e abrir. Alguém precisa gerar o pacote. Proposta: o atalho gera quando o código estiver mais novo que o pacote, e mostra um aviso claro se falhar.
- **Dois estilos convivendo.** O reset do Tailwind mudaria as telas antigas. Fica desligado até o passo 6, e as classes novas valem só dentro da área migrada.
- **Testes.** Os testes de `tests/web` que leem a estrutura antiga da área são reescritos na mesma spec. Os de `tests/browser` precisam passar antes e depois.
- **Regra de dependências.** O `src/` continua sem dependências. React, Vite e Tailwind ficam só em `web/`, e o `AGENTS.md` muda na spec da fundação.

## 5. Regras

1. Uma área por vez. Durante a migração, ela não ganha função nova.
2. O PR que migra uma área apaga o código antigo dela.
3. Os invariantes não mudam: fonte fechada, dica, maestria e registro continuam no servidor.
4. O visual V3.7 continua: papel, filetes, Newsreader e Instrument Sans. Os componentes do shadcn são adaptados a ele.
5. Do LearnHarness aproveitamos ideias, não código (AGPL-3.0).

## 6. Critério do piloto

Revisões em React segue adiante se:
- os testes de `tests/browser` passam nos dois tamanhos de janela;
- o spec fecha em no máximo duas voltas de revisão;
- abrir pelo atalho depois de um `git pull` funciona sem nenhum comando a mais;
- o Gabriel usa a tela por alguns dias e prefere a nova.

Se dois desses falharem, o PR é revertido e a decisão é revista antes do Estudar.

## 7. Fora deste plano

- Trocar o servidor, usar Next.js ou Electron.
- Áreas novas.
