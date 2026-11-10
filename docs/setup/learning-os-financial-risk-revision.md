# Revisão financeira explícita — Path B, somente offline

Em 23/10/2026 o proprietário aprovou expressamente substituir o requisito de
teto externo absoluto por aceitação de risco residual. O registro versionado é
`learning-os-financial-risk-v1.json`, vinculado aos fingerprints financeiros.
Não é assinatura do fornecedor, aprovação de preços, autorização de chamada ou
exceção histórica. Não autoriza 7C e não cria um quarto grant.

## Decisão e controles

Budgets locais são preventivos, não tetos garantidos de invoice. Budget de
projeto, saldo pré-pago e auto-recarga desligada não demonstram ausência de
dívida. A responsabilidade real pode ultrapassar a estimativa local. Tributos,
arredondamento, cache, contabilização atrasada e dispatch indeterminado permanecem
riscos expressamente aceitos. Aceitar esses riscos não autoriza chamada alguma.

Continuam obrigatórios: US$0,05/request estimado, US$0,25/sessão estimado,
US$1/dia estimado, 18 requests/dia, concorrência 1, 3 RPM, zero retries/fallback,
corpo 2.560 bytes, completion 1.024 incluindo reasoning, `low`, sem streaming,
uma ferramenta autorizada e ticket consumível uma única vez. Estimativa que
ultrapasse qualquer budget bloqueia, sem truncar conteúdo ou elevar limites.

`invoice_preflight` antigo permanece como verificador negativo para auditoria e
regressão; não é mais chamado pelo gate M7. Nenhuma garantia foi fabricada.
Os entrypoints reais verificam a política e continuam recusando: sem aprovação
individual, `individual_approval_required`; mesmo com um DTO alegando todas as
aprovações, `real_authorization_unavailable`. Não recebem cliente HTTP, não leem
credenciais e não registram transport real.

## Decisões por chamada e persistência

O ensaio novo é restrito a stores sintéticos nomeados em TEMP. Reutiliza o ledger
7B e a tabela append-only `m7_audit`, sem schema/banco adicional. A aprovação é
atômica com o status da proposta; o checkpoint externo cobre ambas. O registro
contém a política e seu hash, binding completo da proposta por hash, preços,
estimativa, ticket, histórico e exceção prospectiva. Não contém texto do modelo,
corpo do request, raciocínio ou segredo. A confirmação humana sintética nomeia o
hash de toda essa decisão. Uma confirmação de outro ticket não serve.

Antes de reservar e consumir, revalida política, preços, prazo, exceção, bytes
exatos e aprovação persistida. Usa as mesmas transações, quotas e controles de
concorrência/rate limit anteriores. Consumo precede forwarding. Crash, timeout
ou restart preservam consumo e incerteza; não existe redispatch automático.
Rollback isolado do DB é detectado pelo checkpoint. Alteração maliciosa simultânea
de todos os arquivos e código por administrador continua fora dessa garantia.

## Histórico e possível exceção futura

Os três journals e grants consumidos são preservados byte a byte, inclusive o
hold original US$0,044070 e os registros US$0,006378 e US$0,006543. Nada é
reconciliado, liberado, reprecificado ou renomeado. A proibição do quarto smoke
continua vigente em todos os launchers históricos.

Uma eventual exceção exigiria **outra aprovação explícita do proprietário**, em
registro prospectivo separado, com versão, revisor, expiração, hash dos journals,
hash da política, hash da proposta e escopo de um único diagnóstico. O registro
deve declarar que não modifica autorizações passadas e não ignora unresolved.
Somente exemplos sintéticos desse registro foram criados nos testes; a política
real guarda `prospective_exception: null` e nenhum writer real foi exposto.

O histórico unresolved ainda bloqueia reserva por política de incerteza e
concorrência. O aceite geral de risco não remove esse bloqueio. Revisão futura
deve reunir evidência do provedor e uma decisão separada do proprietário sobre
reconciliação ou mudança prospectiva de accounting. Não há reset, release ou
override automático. Uma eventual mudança deve preservar o journal original e
ser novamente implementada/testada antes de qualquer proposta real.

## Preços: o que ainda falta

O snapshot observado da 7B e seus quatro arquivos de fonte não foram alterados.
Ele está incompleto e não revisado: currency, granularity/rounding e tax_bound
estão nulos; review está nulo e a validade máxima é 24h. Não se transforma a
aceitação de risco em preenchimento automático desses campos.

Antes de futura admissão: obter snapshot novo, fontes verificáveis, modelo e
endpoint corretos, moeda compatível com os budgets USD, todas as tarifas
aplicáveis (incluindo cache/TTL), datas e revisão humana vinculada ao hash.
Preços ausentes ou vencidos continuam bloqueando. O campo tax_bound da 7B é
headroom da estimativa da aplicação, não prova de teto tributário externo.

Não é necessário provar invoice absoluta sob Path B. Rounding, imposto variável,
diferença entre bytes e tokens, cache e atrasos podem ser riscos residuais após
revisão de hipóteses conservadoras explicitamente documentadas. Contudo, a
implementação atual não admite nulos ou presume valor zero: o review deve
identificar regras conhecidas ou distinguir as hipóteses de admissão das regras
do provedor. Se isso exigir mudar o schema de preços, essa mudança deve ser
aprovada e testada separadamente, sem inventar tarifas nem aumentar budgets.

O estimate existente reserva input cheio mais pior escrita 1h, completion máxima
e headroom revisado. UTF-8 bytes + allowance não é tokenização exata. Usage não
prova invoice; o hold inteiro permanece até evidência de liquidação.

Fontes oficiais já revisadas, sem acesso a conta:

- https://platform.kimi.ai/docs/guide/org-best-practice — budget pode atrasar
  aproximadamente 10min e projetos compartilham saldo.
- https://platform.kimi.ai/docs/api/balance — dinheiro negativo pode indicar dívida.
- https://platform.kimi.ai/docs/pricing/chat — tributos e cache.
- https://platform.kimi.ai/docs/agreement/modeluse — obrigações de pagamento.

## Workflow humano proposto, ainda indisponível para execução real

1. Resolver/revisar separadamente o bloqueio histórico e aprovar eventual exceção
   prospectiva, sem alterar os grants passados.
2. Aprovar implementação 7C separadamente; recertificar código/ambiente e manter
   a autorização de chamada distinta dessa aprovação de implementação.
3. Revisar snapshot de preços fresco e completo. Criar proposta a partir do
   estado autorizado do harness, exercício, operação, versão de fonte/domínio,
   corpo serializado, modelo/endpoint, fingerprints e estimativa conservadora.
4. Mostrar ao humano riscos, limites, estimativa, validade, identificador e hash
   do ticket. Solicitar confirmação específica desse único ticket; aceitar risco
   geral ou aprovar o milestone não conta como essa confirmação.
5. Persistir a aprovação; reservar transacionalmente; revalidar estado, bytes e
   todos os gates; consumir antes do único envio pelo forwarder existente.
6. Persistir resultado/uso/incerteza. Não reenviar em falha. Não usar relatório
   JSON, flag de UI ou texto do modelo como autoridade financeira.

Nenhum comando de chamada real é fornecido nesta revisão.

## Certificação offline

Com os mesmos parâmetros explícitos `$paths7a` do guia 7A:

```powershell
& .\scripts\certify-learning-os-risk.ps1 @paths7a
```

O runner executa o inventário completo 6D mais os testes 7A/7B e os novos testes
de risco, em partitions determinísticas com o mesmo snapshot. Reutiliza todos os
validadores e deadlines; evidência fica em UUID novo sob
`learning-os-risk-revision-runs/`. Arquivos antigos não são sobrescritos.
`RunEvidence` mantém `full_certification: false` como flag conservadora de escopo
e não concede ativação: o campo `all_prior_mandatory_tests_executed` identifica a
execução de todo o inventário, independentemente dessa flag. Aprovação de testes
não cria grants ou autoridade real.

A primeira tentativa de integração sob sandbox bloqueou leitura do código
Hermes instalado e houve erros de cleanup de DB no setup incompleto. A repetição
com acesso ao runtime instalado passou os cinco testes HTTPS focados. Esses
resultados preliminares não substituem o run final com telemetria e cleanup.
Um primeiro run agregado foi invalidado pelo detector de alteração de snapshot
durante a correção do runner (separação dos artefatos gerados do snapshot de
entradas). Foi preservado sem selo de sucesso; nenhum resultado dele é promovido.
