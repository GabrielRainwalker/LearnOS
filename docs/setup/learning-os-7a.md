# Learning_OS 7A — evidência por execução e contrato offline

Escopo exclusivo 7A, checkpoint `bc9ac37`. Não há novo grant real, alteração
financeira, renovação de preços, migração real ou ativação de provedor. Os testes
de autorização utilizam somente journals e credenciais sintéticos temporários.
7B/7C/7D continuam bloqueadas. O UAT humano de restart permanece pendente.

## Discrepâncias históricas

O manifesto 6D diverge em 102 entradas: agregado e 101 arquivos de etapas. Nenhum
arquivo de implementação diverge do manifesto. O agregado atual contém os mesmos
objetos dos arquivos atuais de etapas; 100 tempos de etapas diferem da revisão
histórica. O manifesto/revisão têm horário local 22/10/2026 13:59; o agregado
atual, 16:34. Esses horários são evidência auxiliar, não prova criptográfica.

O mecanismo foi identificado: `milestone6_certification.certify` escreve as etapas
e o agregado em caminhos fixos, inclusive no finally, sem publicar manifesto.
O script temporário de revisão final gera o manifesto separadamente, depois dos
resultados. Nova execução pode substituir os 102 arquivos sem atualizar a revisão
ou o manifesto. CRLF→LF não explica nenhum dos 102 hashes. Os tempos diferentes
também afastam uma mudança exclusivamente de serialização.

Não existe registro confiável da invocação que substituiu esses arquivos, de seu
operador, nem dos bytes originais de todas as etapas. Portanto, regeneração é a
explicação sustentada pelo mecanismo e pelas execuções diferentes; a invocação
histórica exata e eventual concorrência não podem ser provadas. O manifesto
histórico permanece inválido. Seus hashes não foram corrigidos. Os números 772,
998 e 101 são alegações históricas, não certificação nova da aplicação 7A.

## Publicação nova

`phase7a_certification` grava exclusivamente em
`docs/setup/learning-os-7a-runs/<UUID>/`. O plano fixa inventário, escopo e snapshot;
o UUID acompanha o spec, o processo filho e sua telemetria. As etapas mantêm os
Jobs, deadlines e cleanup existentes. Arquivos são criados exclusivamente, nunca
substituídos. O agregado é finalizado uma única vez, seguido do manifesto de todos
os artefatos finais e, por último, do selo com hash do manifesto. Uma interrupção
deixa um run incompleto e inválido; não existe promoção automática de resultados.

`run_evidence.verify_run` confere inventário fechado, hashes, UUIDs, snapshot,
estágios, telemetria e igualdade entre agregado e arquivos. Arquivos extras,
ausentes, alterados, etapas incompletas e publicação parcial são recusados.
Falhas preservam frames sanitizados, sem conteúdo do modelo, segredo ou locals.
Arquivos de evidência nunca criam um permit de ativação. Isso detecta corrupção e
sobrescrita acidental; não é defesa contra um administrador que substitua código
confiável, manifesto e selo simultaneamente.

A execução 7A é explicitamente **focada**, não a certificação completa 6D. Executa
todas as suítes unitárias anteriores, baseline original, domínio/Hermes v4,
contrato novo, casos de forwarding/timeout/replay e todas as dez rotas do catálogo
no Edge, mais as matrizes originais de segurança browser/renderer. O inventário
completo anterior é preservado no relatório, separado do inventário executado.
Nenhum teste anterior foi removido, renomeado ou convertido em sucesso salvo.

## Compatibilidade do provedor, somente mocks

Documentação oficial consultada em 22/10/2026:

- [Chat Completions](https://platform.kimi.ai/docs/api/chat): endpoint Open Platform,
  modelo `kimi-k3`, ferramentas e usage/cache. `required` não garante uma única
  chamada; a aplicação continua exigindo exatamente uma.
- [Reasoning effort](https://platform.kimi.ai/docs/guide/use-reasoning-effort):
  `low`, `high`, `max`, default `max`; o request efetivo fixa `low`.
- [Context caching](https://platform.kimi.ai/docs/guide/context-caching): cache é
  automático. O contrato confere leitura/escrita e contagens sem duplicar reasoning.

Limites existentes: corpo 2.560 bytes, completion 1.024 incluindo reasoning,
sem streaming, retry ou fallback. A medição é do wire HTTP efetivamente recebido
pelo HTTPS mock, serializado pelo SDK instalado durante `AIAgent.run_conversation`,
com estado Ponder v4 sintético. Não é estimativa de tokens ou garantia de invoice.
Produções maiores continuam recusadas integralmente, sem truncamento. Uma resposta
que esgote o limite, recuse ou omita a ferramenta/argumentos é retida.

Duas correções estreitas: uma recusa explícita não pode coexistir com uma ação
aceita; o DTO sanitizado deve preservar o ID qualificado pelo pacote já autorizado,
em vez de removê-lo e causar rejeição no worker v4. Texto canônico, H0–H4, verifier,
estado e autoridade do harness permanecem iguais. Nenhum texto arbitrário é
normalizado em instrução válida.

Essa compatibilidade offline não prova que 1.024 tokens bastarão para todas as
respostas reais. Truncamento continua falhando fechado. Preços expirados, ausência
de teto absoluto demonstrado de invoice e grants consumidos não foram alterados.

## Comandos

Na raiz do projeto, os parâmetros continuam explícitos:

```powershell
$paths7a = @{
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
& .\scripts\certify-learning-os-7a.ps1 @paths7a
```

O comando acima somente testa e encerra. Cada execução recebe diretório novo.
Um run sem `complete.json` validado não é certificado. O relatório declara
`full_certification: false` e não libera UI, grants ou real state.

## UAT humano: fechamento e restart completos

Foi localizado somente o marcador de estado de desenvolvimento já existente:
`$env:TEMP\learning-os-m6c-uat-milestone6`. A implementação 7A não abriu seus bancos.
Use exatamente esse estado existente; não crie outro, não copie o banco real,
não importe material novamente. O launcher novo recusa diretório sem marcador,
bancos ausentes ou versão diferente de v4, sem inicializar/migrar nada.

```powershell
$catalogState = Join-Path $env:TEMP 'learning-os-m6c-uat-milestone6'
& .\scripts\restart-learning-os-offline-uat.ps1 @paths7a `
  -StateDirectory $catalogState -EnableDevelopmentCatalog
```

1. Esse launcher executa novamente **todos** os testes focados obrigatórios do
   catálogo 6C antes da UI. Evidência vai para UUID novo, preservando arquivos 6C e
   6D. JSON antigo não ativa a sessão. O runtime é exclusivamente mock HTTPS local.
2. Abra a sessão ativa. Anote domínio/exercício, estado, assistência, quantidade
   de tentativas e exposição no resumo. Salve explicitamente um draft identificável
   sem solução. Não precisa submeter outra tentativa para provar restart.
3. Guarde uma aba/URL antiga apenas para testar revogação. Encerre o supervisor
   com Ctrl+C; confirme que todas as janelas Edge pertencentes a ele fecharam.
   Aguarde o retorno do PowerShell. Não reutilize contexto do Edge antigo.
4. Repita exatamente o comando com o mesmo `$catalogState`. A certificação nova
   continua obrigatória. Retome o exercício sem reenviar a produção.
5. Confirme draft salvo, tentativas/identidades, assistência e exposição iguais;
   nenhuma nova tentativa, instrução ou geração automática no restart. O catálogo
   e navegação não devem gerar chamadas. Reabrir URL/capability antiga deve negar.
6. Fonte só pode reabrir numa fase autorizada; tentativa independente exige
   revogação no servidor e destruição comprovada do contexto anterior. Fechamento
   incerto deve bloquear, sem iniciar tentativa. Não apague locks ou owner records
   para contornar bloqueio; reporte o status.
7. Informe se tudo preservou e se algum fechamento foi incerto. Testes automáticos
   de restart não substituem essa confirmação humana. Não há aceite humano ainda.

## Próximos gates

7B não foi iniciada. Restam a confirmação humana e a limitação de proveniência
histórica. Antes de qualquer dispatch futuro, continuam indispensáveis revisão
financeira, teto de invoice exigido pelo usuário e autorização específica separada.
Uma quarta autorização real continua proibida. Nenhum teste pago é proposto aqui.
