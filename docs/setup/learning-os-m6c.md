# Milestone 6C — catálogo temporário de desenvolvimento

Somente a fase 6C: dois exercícios existentes, um harness, os mesmos pacotes,
SQLite e runtime Hermes. A ativação v4 para dados reais e a certificação completa
6D continuam bloqueadas. Não há integração real com Kimi, novos grants,
programação executável ou ampliação do conteúdo.

## Fluxo implementado

O catálogo em português mostra assunto, tópico, título, tipo de fonte, versões,
atividade, disponibilidade e estado persistido. Oferece Iniciar, Retomar ou Ver
resumo. O filtro por assunto é local, sem chamadas ao modelo. Os campos de resposta vêm dos dois formatos conhecidos e do pacote
confiável vinculado, nunca de schema enviado pelo browser ou PDF.

Salvar rascunho usa a operação existente. Ao trocar com alterações locais, o
diálogo oferece Salvar, Descartar apenas alterações locais ou Cancelar. Pausar
não encerra a sessão. Retomar recupera a mesma tentativa, produção confirmada,
rascunho, assistência e exposição; nenhuma tentativa nasce da navegação.
Sessões encerradas abrem somente seu resumo. As decisões numéricas, H0–H4,
intervenções suportadas, exposição prévia e mastery continuam no harness.

`catalog_session.py` é um adaptador da sessão existente. O journal da interface
(`surface.sqlite3`) recebe tabelas de navegação e vida do contexto. Não há outro
banco ou estado pedagógico. Uma conexão separada nesse mesmo journal evita que
transações de navegação e entrega compartilhem acidentalmente a conexão de
escrita. As duas conexões fecham antes da remoção dos diretórios de testes.

## Fronteiras HTTP e fechamento

- `GET /api/catalog`: somente descritores públicos permitidos e identidade de
  operação emitida pelo servidor. Não inclui source/hash privado, solução,
  verificadores, drafts, mastery, tokens de owner ou plano do modelo.
- `POST /api/catalog/select`: corpo exato `{"exercise":"<referência do catálogo>"}`.
- `POST /api/catalog/pause`: corpo vazio.
- `GET /api/catalog/navigation`: estado de entrega da identidade informada no
  header; não executa nem repete operações.
- As rotas existentes de produção, draft, progresso, fonte, continuar e encerrar
  permanecem as únicas operações de estudo. Não existem rotas de arquivos,
  soluções, transcripts ou alteração de pacotes nesse catálogo.

Loopback, Host/Origin, capability de sessão, header da janela controlada, limite
de corpo, CSP com hashes, ausência de assets externos e renderização por texto
permanecem obrigatórios. Autorizações são verificadas novamente depois de ler o
corpo. Leituras/delivery com dados do exercício são serializadas com a troca;
uma requisição antiga enfileirada não recebe dados do próximo exercício.
O HTML inicial estático permanece disponível durante uma geração para que F5
possa carregar os loops de reconciliação. Ele não contém dados da sessão; as APIs
de dados continuam protegidas e devolvem indisponibilidade enquanto o lock está ocupado.

A navegação é recusada durante geração, entrega pendente ou fechamento. Sua
identidade e destino são gravados antes de qualquer troca. O servidor revoga a
admissão do contexto anterior e a fonte Input; em seguida o coordenador existente
destrói o contexto Edge, popups, árvore de processos e handles. Só uma prova
privada de fechamento confirma a navegação. As capabilities são rotacionadas e
um contexto novo é aberto. O início independente continua exigindo separadamente
revogação da fonte e sua prova de fechamento; pausar nunca chama start_closed.

O journal registra PIDs e tempos de criação do contexto. Depois de crash, um PID
reutilizado não é confundido com o processo anterior. Um contexto anterior vivo
ou cuja identidade não pôde ser estabelecida bloqueia o reinício. Uma navegação
pendente recuperável volta ao catálogo com aviso, sem repetir geração, confirmar
troca incerta ou criar tentativa.

Na investigação foi reproduzido WinError 32: o serviço Windows BITS ainda
segurava um arquivo temporário do atualizador de componentes do Edge depois de
todos os processos Edge terminarem. O fechamento agora aguarda a liberação real
do arquivo dentro do orçamento original de 15 segundos. Não ignora a exceção,
não termina serviços e não concede prova se o lock persistir ou seu proprietário
não puder ser verificado. A interface `_release()` e seu teste anterior foram
preservados. As falhas iniciais estão nos artefatos de desenvolvimento separados.

## Ativação de desenvolvimento e integridade

`catalog_launcher.py` executa testes novos de sessão/catálogo e browser, os 361
testes selecionados na 6B, as matrizes anteriores de browser/renderer, sincronização
e latência. Usa o runner de processos existente, inventário explícito, sem skips,
limite de 600s por etapa e fingerprints consistentes. Os JSONs são diagnósticos;
somente o certificado efêmero criado pela execução atual pode autorizar o launcher.

A exceção v4 exige o tipo exato de controlador/permit e um diretório resolvido
sob TEMP cujo nome começa por `learning-os-m6c-`. Caminhos reais de estudo,
profiles, financeiros e referências são recusados. Um banco existente sem o
marcador de desenvolvimento é recusado antes de abri-lo. O marcador identifica o
seed; não certifica nem autoriza execução. O lock existente impede dois supervisores.

Na primeira execução, o seed usa apenas a página/exercício Kiselev já aprovado
no escopo e exige revisão humana pelo fluxo privado existente. Abrir página
original ou resolução registra exposição antes da entrega. Após fechar e verificar
a revisão, são preparadas as duas sessões Input pelos entry points existentes e
executada explicitamente a migração v3→v4 somente nesse diretório temporário.
Restart usa os mesmos registros, sem nova importação, aprovação ou tentativa.

## Comando para UAT manual

Execute a partir da raiz do projeto. Escolha um diretório TEMP novo na primeira
vez; repita **o mesmo valor** para testar restart. Não copie seu banco real.
O launcher de desenvolvimento executa novamente a verificação focada antes de
abrir a janela. Sem `-EnableDevelopmentCatalog`, somente verifica e encerra.

```powershell
$catalogState = Join-Path $env:TEMP 'learning-os-m6c-uat'
& .\scripts\start-learning-os-catalog-development.ps1 `
  -CorePython 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe' `
  -HermesSource 'C:\Users\GabrielD\AppData\Local\hermes\hermes-agent' `
  -HermesPython 'C:\Users\GabrielD\AppData\Local\hermes\tools\python-3.14.7+20260901-win32-x64\python.exe' `
  -HermesSitePackages 'C:\Users\GabrielD\AppData\Local\hermes\installs\c8c4b74a018bf7d9\environments\bfcada9252064f09a9112dc8fd97432a\venv\Lib\site-packages' `
  -BrowserNode 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe' `
  -BrowserNodeModules 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules' `
  -BrowserExecutable 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe' `
  -SourcePdf 'D:\4. Arquivos\BIBLIOTECA\LIVROS\MATEMATICA\Kiselev_Systematic_Course_of_Arithmetic.pdf' `
  -Poppler 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\poppler\Library\bin\pdftoppm.exe' `
  -StateDirectory $catalogState -EnableDevelopmentCatalog
```

1. Na primeira vez, revise o enunciado/tradução na janela privada e aprove apenas
   se os reconhecer. Abrir a resolução é opcional e registra exposição.
2. No catálogo, confira os dois cards. Selecione Kiselev, leia o enunciado e
   use **Fechar fonte e tentar**. Aguarde a substituição da janela.
3. Digite uma produção parcial e troque para Ponder. Teste Cancelar; depois
   Salvar e trocar. Ponder deve abrir sem o texto de Kiselev.
4. Feche a fonte Ponder, salve um rascunho e pause. Retome Kiselev e confira o
   rascunho confirmado. Teste Descartar após editar: apenas a edição local some.
5. Envie uma soma incorreta no formato suportado. Aguarde a H1; os botões voltam
   automaticamente. Troque e retorne: a H1 deve persistir. Continue e corrija.
   O resumo deve distinguir correção assistida e exposição prévia, sem mastery.
6. Use F5 antes/depois de salvar, pause e retome. Encerre/reinicie o launcher
   com o mesmo diretório para conferir identidade e estado. Não edite SQLite.
7. Encerre uma sessão e reabra por **Ver resumo**. Não deve surgir nova tentativa.
8. Durante processamento/fechamento, a troca deve ficar bloqueada. Em falha de
   fechamento, o launcher informa bloqueio; não tente reutilizar URLs antigas.

## Limitações e gates restantes

- É estado temporário de UAT: o sistema operacional pode removê-lo. Não é o
  destino para estudo real ou migração de dados pessoais.
- Crash durante a criação da janela antes de registrar sua identidade fica
  bloqueado por incerteza; não se presume fechamento nem se reseta evidência.
- Atualizações do Edge/BITS podem continuar causando recusa segura se mantiverem
  locks além do orçamento. Não há alteração de políticas/serviços do Windows.
- Uma execução anterior também encontrou falha intermitente do Edge antes de
  conectar ao DevTools (`0x3F0`), mesmo com diretório temporário explícito.
  O mesmo teste passou sem alterações na execução isolada e na retomada.
  O diagnóstico foi preservado; não há retry automático ou exceção de aprovação.
- Filtros Playwright controlam tráfego das páginas, não constituem firewall de
  todo o sistema operacional. O worker Hermes mantém sua fronteira de rede própria.
- Assistência fora da aplicação não é detectada. Não há inferência de compreensão
  conceitual, novas regras de mastery, revisão ou conteúdo.
- 6D ainda precisa da certificação completa do milestone e de autorização própria.
  Nenhuma chamada Kimi, grant ou ativação v4 real é permitida por este resultado.
- O launcher Windows normal sem repetir toda a certificação de desenvolvimento
  continua como requisito futuro V1; as exigências atuais não foram reduzidas.

## Retomada da verificação interrompida

A interrupção do limite de uso deixou 25 etapas concluídas e a etapa
`synchronization_browser_checks_4` em execução, no teste
`test_D_delayed_actual_worker_pending_refresh_and_duplicate_click`. Não havia
processos Learning_OS ativos na retomada. O scratch interrompido foi preservado
como evidência; seu registro `running` não foi contado como sucesso.

Foram revalidados os bytes atuais de aplicação, Hermes, dependências,
configuração e fontes, os 25 artefatos completos contra seu inventário e
fingerprint, e a integridade das evidências anteriores. Apenas as 11 etapas
restantes foram executadas novamente com os mesmos runners, inventários,
limites e verificações de cleanup. Os artefatos anteriores não incorporados ao
relatório interrompido foram arquivados antes da execução.

Esta retomada produz evidência diagnóstica offline; não cria certificado de
ativação em memória. `temporary_development_permitted` permanece `false` no
relatório retomado. O comando UAT acima continua exigindo sua própria execução
focada nova, completa e bem-sucedida antes de abrir qualquer sessão temporária.
Não existe opção de ativar a partir desses JSONs nem caminho de retomada no
launcher de produção.

## Resultado focado final — 22/10/2026

As 36 etapas obrigatórias desta fase terminaram: 25 resultados completos
revalidados e 11 etapas restantes executadas na retomada, sobre o mesmo conteúdo
certificado. Nenhuma etapa ausente ou interrompida foi contada como aprovação.

| Grupo | Testes Python | Checks browser/renderer | Etapas |
|---|---:|---:|---:|
| Inventário preservado da 6B, incluindo os 46 originais | 361 | 0 | 10 |
| Unidades e cenários novos de catálogo 6C | 39 | 278 | 6 |
| Browser de sessão anterior | 17 | 284 | 4 |
| Browser de ingestão anterior | 8 | 158 | 2 |
| Browser de sincronização anterior | 8 | 114 | 8 |
| Browser de latência anterior | 2 | 38 | 2 |
| Runtimes de sincronização anteriores | 2 | 0 | 2 |
| Matrizes originais e encaminhamento local + renderers | 0 | 126 | 2 |
| **Total** | **437** | **998** | **36** |

Resultado final: zero falhas, erros, skips, timeouts, erros de cleanup ou
descendentes restantes nas etapas concluídas. O scratch da interrupção anterior
permanece preservado separadamente; não foi tratado como cleanup bem-sucedido.
Os dez cenários novos A–J passaram: cards/formulários, drafts/pausa/restart,
cancelar/descartar, capabilities antigas/popups, H1/retry assistido, incompletude,
geração atrasada/F5, fechamento incerto, duplicação/ack perdido e falha do mock.
Isolamento de entrada do modelo e de saída ao aluno foram verificados por suas
matrizes distintas, usando Hermes real e HTTPS local onde aplicável.

Hermes: `eb8d21f482142c236550762ebdb5df4004c39696`.
Fingerprint da aplicação:
`7507dd1a683d1fa36da506687674249a73fb7201fe08647823c1e95714de0346`.
Todos os fingerprints de código, dependências, executáveis, configuração e
fontes coincidiram na conferência final. Estado real, journals financeiros,
ADRs, skills e evidências 6A/6B permaneceram byte a byte iguais ao baseline.

O relatório completo está em `learning-os-m6c-results.json`, com cada etapa em
`learning-os-m6c-stages/`. `learning-os-m6c-review.json` registra a revisão de
integridade e `learning-os-m6c-files.json` contém o manifesto exato com hashes.
São evidências focadas 6C; a certificação completa 6D não foi iniciada e a UAT
manual ainda precisa ser realizada pelo fluxo temporário acima.
