# Milestone 6D — integração e certificação offline final

Escopo: os dois exercícios existentes, pacotes confiáveis, migração temporária
v3→v4, catálogo/pausa/retomada e regressões completas. Nenhum exercício, verificador,
regra pedagógica, slot ou mecanismo de aprovação foi acrescentado. Não há
execução de código do aluno, ativação real v4 ou integração com provedor real.

## Pré-requisito 6C

Antes de alterar código, foram conferidos os 64 arquivos do manifesto 6C,
todos os 36 artefatos completos contra seus inventários e snapshots e todos os
fingerprints atuais de aplicação, Hermes, dependências, ferramentas, configuração
e fontes. Os 437 testes Python e 998 checks browser/renderer da 6C estão completos;
o teste interrompido não foi contado como sucesso. Integridade histórica também
conferiu. `learning-os-m6d-prerequisite.json` registra essa verificação, sem criar
certificado de ativação nem transformar JSON em autoridade.

## Alterações e fronteiras

- `milestone6_certification.py` incorpora integralmente o inventário anterior
  de 632 testes, os testes 6A/6B/6C e os novos testes de fronteira/certificação.
  Reutiliza `run_stage`, `validate_stage`, `validate_aggregate`, Jobs e cleanup
  existentes; não substitui o loop Hermes nem os verifiers.
- Os dez cenários de catálogo usam Edge real e o Hermes instalado com HTTPS
  local quando há geração. As matrizes antigas de browser/renderer, contabilização,
  autorização, segundo/terceiro grants, timeout, restart e isolamento continuam
  obrigatórias. Testes de grants operam somente em estado sintético.
- A certificação executa 101 etapas sequenciais, limite original de 600s por
  etapa, inventário exaustivo, sem skips e sem reuso de resultados anteriores.
  Cada etapa confere o snapshot; bytes completos são revalidados ao final.
- Relatórios são novos (`learning-os-m6d-results.json`, `learning-os-m6d-stages/`).
  Evidências antigas, estado real e journals financeiros são apenas lidos para
  hashes. Nenhuma conexão SQLite é aberta nesses bancos reais.
- O runner não aceita caminho de estado, sobrescrita de relatório nem flags de
  ativação. Não devolve permit de UI e não chama qualquer smoke launcher.
- O contrato de programação está em
  `docs/architecture/programming-domain-boundary.md`. É especificação inativa:
  registro continua com exatamente dois pacotes. Código pode ser texto opaco,
  nunca módulo, comando ou programa executado. Jobs e processos Python não são
  apresentados como sandbox para código hostil.
- Dois testes adicionais migram cópias SQLite de progresso v3 sintético,
  preservando tentativas/drafts/exposição e bytes da origem. Injeção de falha
  prova rollback e restart. As 39 regressões anteriores de migração continuam.

## Execução reproduzível da certificação completa

Na raiz do repositório, configure os caminhos explícitos:

```powershell
$m6Paths = @{
  CorePython = 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\python\python.exe'
  HermesSource = 'C:\Users\GabrielD\AppData\Local\hermes\hermes-agent'
  HermesPython = 'C:\Users\GabrielD\AppData\Local\hermes\tools\python-3.14.7+20260901-win32-x64\python.exe'
  HermesSitePackages = 'C:\Users\GabrielD\AppData\Local\hermes\installs\c8c4b74a018bf7d9\environments\bfcada9252064f09a9112dc8fd97432a\venv\Lib\site-packages'
  BrowserNode = 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\bin\node.exe'
  BrowserNodeModules = 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\node\node_modules'
  BrowserExecutable = 'C:\Program Files (x86)\Microsoft\Edge\Application\msedge.exe'
  SourcePdf = 'D:\4. Arquivos\BIBLIOTECA\LIVROS\MATEMATICA\Kiselev_Systematic_Course_of_Arithmetic.pdf'
  Poppler = 'C:\Users\GabrielD\.cache\codex-runtimes\codex-primary-runtime\dependencies\native\poppler\Library\bin\pdftoppm.exe'
}
& .\scripts\certify-learning-os-m6.ps1 @m6Paths
```

Esse comando somente certifica e encerra. Resultado ausente, incompleto, etapa
com falha/skip/timeout, processo não drenado ou fingerprint divergente recusa
aprovação. Não existe opção de transformar um resultado antigo em nova execução.

## UAT manual exclusivamente isolada

Depois de uma certificação final aprovada, utilize o launcher temporário 6C
existente, com os mesmos caminhos acima e um diretório novo sob TEMP:

```powershell
$catalogState = Join-Path $env:TEMP 'learning-os-m6c-uat-milestone6'
& .\scripts\start-learning-os-catalog-development.ps1 @m6Paths `
  -StateDirectory $catalogState -EnableDevelopmentCatalog
```

O launcher preserva sua certificação focada nova antes de abrir o catálogo. Esta
6D não remove esse gate. Não copie o banco real para o diretório temporário.
Antes de repetir o launcher, guarde uma cópia dos relatórios e da pasta de etapas
`learning-os-m6c*`: o runner 6C existente grava os resultados da nova execução
nesses caminhos. Não apague evidências anteriores nem copie bancos privados
para Git. Os relatórios 6D usam caminhos separados e não são regravados por ele.
Na primeira execução, revise e aprove humanamente o material existente; abrir
resolução/página com resposta registra exposição antes da entrega.

1. Confira os dois cards, metadados e filtro de assunto. Cada exercício deve
   abrir seu próprio formulário e fonte aprovada.
2. Feche a fonte para tentar; aguarde destruição/recriação da janela. Fonte,
   popups e capabilities antigos não podem ser reutilizados.
3. Salve um draft em Kiselev. Troque para Ponder: teste Cancelar e depois Salvar
   e trocar. O segundo exercício não pode conter produção ou hint do primeiro.
4. Salve um draft em Ponder, pause e retome Kiselev. Teste Descartar apenas uma
   edição local não salva. Tentativa, draft confirmado e exposição persistem.
5. Envie resposta incorreta suportada, aguarde H1, troque/retorne e continue.
   Corrija e confira a distinção de assistência/exposição; não deve haver crédito
   de independência ou mastery pela correção assistida.
6. Teste resposta incompleta, F5 e reinício do launcher no mesmo diretório TEMP.
   Retomada não cria tentativa artificial nem repete envio/modelo automaticamente.
7. Encerre e reabra por Ver resumo. Não deve aparecer uma nova tentativa.
   Durante geração/fechamento, troca fica bloqueada; falha incerta permanece segura.
8. Não há exercício de programação nem botão de execução. Texto com aparência
   de código continua dado; não tente executar código fora da aplicação como
   parte dessa UAT.

## Limitações e aceite

A conclusão automatizada não substitui revisão manual do usuário. O estado TEMP
pode ser removido pelo Windows. Falhas de Edge/BITS e identidade incerta de janela
continuam recusando fechamento/retomada; não há retries automáticos adicionados.
O scratch da interrupção histórica 6C permanece como evidência, fora dos resultados
de cleanup desta execução. Assistência externa não é detectada e acerto numérico
não demonstra compreensão conceitual. Não há novos exercícios, revisão agendada,
seleção adaptativa, executor de código, novos grants ou provider real.

A migração/ativação do banco real exige aprovação separada, mesmo com testes
aprovados. O launcher normal Windows sem certificação completa em cada startup
permanece requisito futuro V1; nenhum gate atual foi reduzido. Milestone 7 não é
iniciado por este resultado.

## Resultado final — 22/10/2026

A execução completa, iniciada do zero, terminou com código de saída 0:

| Inventário executado | Testes Python | Checks browser/renderer | Etapas |
|---|---:|---:|---:|
| Regressões anteriores completas, incluindo os 46 originais | 632 | 720 | 86 |
| Contratos, migração e integrações 6A/6B | 87 | 0 | 5 |
| Catálogo e ciclo de vida 6C | 39 | 278 | 7 |
| Novas fronteiras e certificação 6D | 14 | 0 | 3 |
| **Total** | **772** | **998** | **101** |

Zero falhas, erros, skips, timeouts de etapa, erros de cleanup ou descendentes
restantes. Cenários negativos de timeout/crash continuam sendo executados e
avaliados como testes; não são timeouts da certificação. Todas as etapas
efetivamente executaram, sem carregamento de aprovação anterior ou retry da
suíte. A execução focada anterior passou 120 testes, incluindo os 14 novos.

Hermes: `eb8d21f482142c236550762ebdb5df4004c39696`.
Fingerprint inicial/final da aplicação:
`2ac054387b497118e273834b22af4be3b5f85ab755468a4eace792852b9300cd`.
Todos os demais fingerprints de dependências, executáveis, configuração e
fontes coincidiram. Estado real, journals financeiros, evidências 6A/6B/6C,
skills e ADRs permaneceram byte a byte intactos. Nenhum arquivo existente foi
alterado nesta 6D; verifiers, política e implementação 6C foram reutilizados.

Entrada do modelo e saída ao aluno passaram em suas matrizes independentes,
incluindo Hermes real/HTTPS local, bloqueio de caminhos alternativos, saída
privada e renderização. Os cenários de seleção, pausa, drafts, restart, fonte
fechada, capabilities antigas, replay, assistência e falha do mock passaram.
As cópias temporárias migraram e recuperaram rollback sem alterar sua origem
sintética nem qualquer banco real. Execução de código do aluno segue ausente.

`learning-os-m6d-results.json` contém o resultado agregado e fingerprints;
`learning-os-m6d-stages/` guarda cada etapa com inventário, tempos, processos,
códigos de saída e cleanup; `learning-os-m6d-review.json` registra a revisão
final; `learning-os-m6d-files.json` é o manifesto exato com hashes.

A automação 6D está aprovada para este snapshot offline. O aceite humano do
Milestone 6 permanece pendente da UAT isolada e revisão do usuário. Este resultado
não autoriza migração do banco real, provedor real, execução de código ou
Milestone 7, nem substitui os gates do launcher temporário.
