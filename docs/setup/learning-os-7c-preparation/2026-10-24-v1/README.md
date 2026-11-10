# Preparação 7C — proposta não aprovada, sem dispatch

Preparado em 24/10/2026. Este pacote não cria grant, ticket real, reserva real,
store financeiro M7, credencial ou transporte ao vivo. Nenhum código de produção,
ADR, harness, domínio, skill, perfil ou journal histórico foi alterado.

## Evidência histórica e grau de certeza

O journal original mantém SHA-256
`6c93730a5f88eadc74b9663c4bd95f3e0372d02997024182389b086dd73164a7`.
A reserva `5b18463b09564d57bad48cb4988d807d` permanece `unresolved`, motivo
`provider_timeout`, com 44.070 micro-USD e custo/usage nulos. A autorização está
consumida. Os dois outros journals permanecem consumidos, com registros settled
históricos estimados de 6.378 e 6.543 micro-USD, sem recálculo.

Em 14/10/2026, a reserva foi criada às 19:33:46.613428 UTC e a intenção de dispatch
registrada às 19:33:46.620506 UTC. A intenção local não prova que bytes HTTP saíram
do computador. O consumo da autorização comprova que o child passou por essa
etapa; não comprova carregamento bem-sucedido de credencial ou envio. Os registros
retiveram timeout, mas não seu subtipo, HTTP status ou quantidade de usage.

Classificação: **dispatch indeterminado; obrigação não reconciliada; hold
corretamente preservado**. Pode ter ocorrido processamento faturável. Os tempos
são compatíveis com o antigo timeout HTTP de 3s, mas não provam se a falha ocorreu
em conexão/TLS, escrita, espera de headers, corpo ou deadline do subprocesso.
Os timeouts atuais maiores não recuperam evidência do evento passado.

O relato humano de ausência no dashboard não é confirmação de não envio nem
liquidação final. As imagens/contagens registradas para a segunda chamada não
reconciliam a primeira. Não foi localizado documento do provedor que encerre a
responsabilidade do primeiro request. A investigação original e seus hashes
estão em `learning-os-unresolved-smoke-evidence.json` e
`learning-os-unresolved-smoke-diagnosis.md`, preservados.

## Tratamentos conservadores possíveis, nenhum aplicado

1. **Manter bloqueio atual:** reter integralmente 44.070 e não admitir outra
   reserva enquanto o resultado histórico estiver incerto. É o comportamento
   atual, inclusive após aprovação geral de risco.
2. **Reconciliar por evidência:** obter export/atestado do provedor abrangendo
   organização, projeto, intervalo UTC, request, usage e liquidação final. Ausência
   temporária no dashboard não basta. Uma eventual decisão do proprietário deve
   ser registrada separadamente e referenciar os hashes históricos; este pacote
   não oferece operação de settlement ou alteração dos journals.
3. **Aceitar exposição adicional sem reconciliar o passado:** decisão prospectiva
   explícita do proprietário, mantendo a reserva e seu status, carregando seu
   valor integral em todos os budgets. Exigiria aprovar e implementar separadamente
   uma mudança de tratamento de concorrência histórica: distinguir uma pendência
   antiga de uma nova operação ativa, sem afirmar que o provedor parou ou que a
   dívida é zero. Esse mecanismo NÃO existe aqui e o gate atual continua negando.

Os números conhecidos são controles de admissão, não teto da dívida. O carry
atual é 56.991 micro-USD (44.070 + 6.378 + 6.543). Somar uma nova estimativa máxima
de 50.000 levaria a 106.991: restariam 143.009 no budget estimado de sessão e
893.009 no diário. O contador conservador carregaria as três chamadas históricas:
com uma quarta, 4/18. Esses cálculos não removem `historical_unresolved` nem
estabelecem limite de invoice. O custo efetivo da primeira chamada continua
desconhecido, podendo exceder a reserva sob Path B.

## Preços e fontes atuais — pendentes de revisão humana

`public-sources.json` registra nove URLs públicas, horário UTC, HTTP 200, tamanho
e SHA-256 dos bytes da entidade HTTP, obtidos entre **13:32:16 e 13:32:20 UTC de
24/10/2026** (10:32 em São Paulo). Nenhuma API de inferência, saldo autenticado,
conta, login ou token estimator foi chamado. Os corpos HTML não foram arquivados;
os hashes identificam os downloads observados, sem permitir reconstruí-los nem
constituir assinatura/garantia do provedor. O DOM renderizado foi observado
separadamente na janela indicada em `pricing-observation.json`.

Tabela `kimi-k3`, por 1.000.000 tokens: input $3, output $15, cache read $0,30,
write 5m $3 e write 1h $6. O novo modelo K3.1 Pro também aparece na documentação,
mas NÃO é substituído por ele. Modelo proposto: `kimi-k3`; endpoint fixo:
`https://api.moonshot.ai/v1/chat/completions`.

Fontes:

- [Pricing](https://platform.kimi.ai/docs/pricing/chat): valores, unidade MTok,
  tributos excluídos e escrita de cache por TTL.
- [K3](https://platform.kimi.ai/docs/guide/kimi-k3-quickstart): identificador,
  endpoint, reasoning sempre ativo, low/high/max e default max.
- [Chat](https://platform.kimi.ai/docs/api/chat): input total, output incluindo
  reasoning, categorias de cache e ausência de eco do TTL.
- [Caching](https://platform.kimi.ai/docs/guide/context-caching): TTL padrão 5m,
  alternativa 1h e hit sem nova escrita, renovando o TTL original.
- [Balance](https://platform.kimi.ai/docs/api/balance): unidade de saldo USD,
  dinheiro podendo ficar negativo. Essa página foi apenas lida, não sua API.
- [Termos](https://platform.kimi.ai/docs/agreement/modeluse): pagamento, impostos,
  mudanças de preço e documentos de contratação. Não fixa ISO monetário explícito
  no texto consultado.

**Moeda:** USD é documentado como unidade do saldo. A tabela apresenta `$`; a
aplicabilidade contratual desses preços à conta internacional ainda exige revisão.
O draft mantém currency nulo, sem inferir uma regra contratual inexistente.
**Tributos/rounding:** taxa aplicável à conta, mínimo de cobrança e arredondamento
não demonstrados. Os 6% mencionados no FAQ fiscal não foram atribuídos à conta.
Sob Path B, hipóteses conservadoras podem ser aceitas com divulgação e revisão;
não devem ser inseridas como regras confirmadas nem como valor zero silencioso.

`prompt_tokens` inclui cache read/write e restante não cacheado, categorias
mutuamente exclusivas. `completion_tokens` inclui reasoning e resposta; não se
soma reasoning novamente. Ausência de breakdown não significa zero. O esquema
de resposta não garante todo breakdown opcional em toda situação. O request deve
guardar TTL usado, pois Chat não o devolve. Usage não comprova invoice quitada.

`price-policy-draft.json` tem tarifas observadas e hashes das fontes derivadas,
mas **review, currency, tax_bound, granularity e provider_rounding permanecem
incompletos**. A política existente deve recusá-lo. Não foi instalado como preços
ativos nem alterado o snapshot 7B. Validade de revisão proposta: até
**25/10/2026 13:32:16 UTC / 10:32:16 de São Paulo**, no máximo 24h da coleta.
Mudança de fonte/preço/modelo/hipótese exige versão/hash novo e nova revisão;
vencimento bloqueia. Provável necessidade de atualização antes da futura chamada.

## Exceção prospectiva, ainda sem aprovação

`exception-proposal.json` propõe uma única chamada adicional, cronologicamente
a quarta, além dos três grants consumidos. Reconhece expressamente a proibição
histórica. Não basta renomear smoke como diagnóstico para contorná-la: é necessária
aprovação explícita de uma exceção prospectiva a essa restrição, em registro novo.

Escopo: Ponder existente, fonte/domínio v1, estado sintético isolado v4, H1
`crystallography_v1@1/hint:H1`, K3/low, uma chamada, sem retries/fallback,
estimativa máxima US$0,05. Vincula a política Path B por SHA-256. Expira em
25/10/2026 às 10:32:16 de São Paulo. `approved_by`, `approved_at` e registro
executável estão nulos. Não liquida o hold e não permite uso do quarto launcher
histórico. O registro executável futuro teria prazo curto vinculado ao ticket
(até 300s), não uma autorização reutilizável durante a janela inteira desta minuta.

## Formulário proposto de autorização individual — NÃO preenchido/aprovado

O relatório selado do ensaio contém corpo exato observado no SDK/HTTPS mock,
SHA-256, bytes, modelo, endpoint, fonte/package/version, exercício, estado
sintético e fingerprints completos. É um espécime reprodutível no protocolo,
não um ticket real: o estado TEMP é destruído e seus IDs não devem ser reutilizados.

Antes de uma eventual confirmação, um novo pacote deve preencher:

| Campo | Conteúdo exigido |
|---|---|
| Decisão | Autorizar UM diagnóstico real, separadamente do aceite geral e da exceção |
| Exercício/operação | Ponder `ponder-item-1`, `crystallography_v1@1/hint:H1` |
| Estado | Novo estado sintético isolado v4, source closure verificada |
| Corpo | Bytes completos, tamanho e SHA-256 do request final do SDK |
| Bindings | Session/request/attempt state, fonte/source/package, domínio e versões |
| Runtime | Hermes eb8d21f482142c236550762ebdb5df4004c39696 e fingerprints atuais |
| Provedor | Endpoint Open Platform fixo e `kimi-k3`, sem fallback |
| Limites | low, 1.024 completion, 2.560 bytes, non-stream, uma ferramenta, zero retries |
| Preços | Snapshot fresco revisado, hashes e validade, hipóteses declaradas |
| Custo | Estimativa conservadora <= US$0,05 e impacto em sessão/dia/carry |
| Aprovações | Referências à Path B, exceção prospectiva e decisão histórica separada |
| Confirmação | Humano nomeado, timestamp, hash de todo o pacote e ticket único |
| Dispatch | Aprovação persistida, reserva atômica e consumo antes do envio |
| Incerteza | Timeout/erro nunca reenvia; reserva e identidade ficam preservadas |

Disclosure: a responsabilidade real pode superar a estimativa; saldo pré-pago,
budget do projeto e controles locais não impedem necessariamente dívida, impostos,
cache ou cobranças atrasadas. Não há estimativa aprovada neste pacote. A conta
ilustrativa do relatório usa tarifas observadas, hipótese USD e imposto ZERO
somente para mostrar headroom: não é orçamento aprovado nem regra tributária.

## Bloqueio técnico adicional: escopo somente H1

O harness já autoriza H1 para o gap numérico do fixture; o mock default Ponder
selecionava H2. O ensaio novo responde com ID H1, validado pelo Hermes e harness.
Contudo, o request atual contém outros IDs autorizados pelo mesmo estado. O
binding financeiro registra a operação desejada, mas isso não certifica, por si,
um filtro de resposta exclusivamente H1. Uma futura integração real deve recusar
qualquer outro ID antes de aplicar a ação, mesmo que o harness permita esse outro
hint em termos pedagógicos. Não se altera a pedagogia nem o runtime aqui; esse
requisito fica explicitamente bloqueante, não marcado como implementado.

## Verificação focada e limites de certificação

`tests.learning_os.prepare_7c` executa baseline original 46, todos os financeiros
7B/revisão, novos testes de preparação, Hermes real com HTTPS local e as duas
matrizes browser/renderer originais (126 checks). Usa RunEvidence, fingerprint
antes/depois, deadlines originais, Job/cleanup e diretório UUID novo. Não há flags
de autorização, dispatch ou estado real. O inventário completo 907/998/108 anterior
é verificado por selo/hashes e preservado, NÃO anunciado como reexecutado inteiro.
Os resultados focados novos são registrados separadamente e não autorizam 7C.

Alterações desta tarefa limitam-se a testes/runner offline, documentos de
preparação e regras Git para preservar seus bytes. Nenhum arquivo de produção
financeiro, transporte, harness ou browser foi modificado.

O primeiro run focado reteve corretamente o novo callback H1 porque ele herdou
usage sintético de 1.400 tokens do fixture genérico. O callback não passava pelo
ajuste padrão smoke do mock. Corrigiu-se apenas esse payload para a contagem
sintética curta existente (291 completion, incluindo 13 reasoning), sem aumentar
o limite de 1.024. O run incompleto e a rejeição `output_limit` foram preservados;
não são evidência de sucesso nem de uma resposta real da Kimi.
