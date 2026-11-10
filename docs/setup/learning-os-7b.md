# Learning_OS 7B — preços, accounting e proposta por chamada

Implementação exclusivamente offline. A autorização do usuário confirma UAT
humano da 7A em 8/8; nenhum relatório histórico foi editado para registrar isso.
7C/7D não foram iniciadas. Não existe novo grant real ou launcher de dispatch M7.

## Evidência oficial observada em 23/10/2026

O [pricing oficial](https://platform.kimi.ai/docs/pricing/chat) renderizado no
browser mostrou, para `kimi-k3`, por 1.000.000 tokens:

| Item | Preço exibido |
|---|---:|
| Input | $3.00 |
| Output | $15.00 |
| Cache read | $0.30 |
| Cache write 5min | $3.00 |
| Cache write 1h | $6.00 |

A tabela não apareceu no leitor markdown; a captura identifica explicitamente
que os números foram transcritos do DOM renderizado. Os snapshots JSON guardam
fatos observados, URLs e UTC de registro; são evidência derivada, não uma resposta
assinada do provedor ou cópia completa da página. Seus SHA-256 estão no snapshot
de política e no fingerprint financeiro da certificação. Nenhuma API autenticada,
estimativa remota de tokens, console de billing ou conta do usuário foi acessada.

O símbolo monetário exibido é `$`, sem código ISO explícito na tabela consultada.
Não foi inferido USD como evidência suficiente para ativação financeira. A tabela
exclui tributos e remete à jurisdição. O [FAQ de billing](https://platform.kimi.ai/docs/guide/account-and-payments)
menciona também uma invoice de entidade chinesa com taxa de 6%; não foi assumido
que ela se aplica a esta conta. Currency, limite tributário aplicável, incremento
mínimo/rounding de billing e revisão humana permanecem desconhecidos/pendentes.
Qualquer campo obrigatório desconhecido deixa a política **incompleta**.

O [Chat Completions](https://platform.kimi.ai/docs/api/chat) documenta
`https://api.moonshot.ai/v1/chat/completions`, usage input/output, cache read/write
e TTL padrão 5m. Leituras, escritas e restante não cacheado particionam o input.
O TTL não é ecoado na resposta; o request deve mantê-lo vinculado. O tratamento
M7 usa uma soma deliberadamente conservadora de input + cache write, não afirma
ser a fórmula exata da invoice. Campos de cobrança/usage desconhecidos são
recusados. Ausência de breakdown não é cache grátis.

[Thinking](https://platform.kimi.ai/docs/guide/use-thinking-models) conta no
consumo input/output; não é somado novamente a completion. A contagem opcional
`reasoning_tokens` ausente fica desconhecida. K3 sempre raciocina e defaulta max;
continuam explícitos low, não streaming, ferramenta obrigatória, output 1.024,
corpo 2.560 bytes, zero retries e nenhum fallback.

O [Tier0](https://platform.kimi.ai/docs/pricing/limits) renderizado documenta
concurrency 1, RPM 3, TPM 500.000 e TPD 1.500.000. Isso não é inspeção da tier real
da conta. Permanecem as restrições locais mais estritas: estimativa de US$0,05
por request, US$0,25/sessão, US$1/dia e 18 requests/dia, além de concurrency 1 e
3 RPM. Valores e limites históricos não foram regravados.

## Teto de invoice: não provado

Os [budgets de projeto](https://platform.kimi.ai/docs/guide/org-best-practice)
podem atualizar com cerca de dez minutos de atraso; cobranças nesse intervalo
continuam devidas. Alertas, balance pré-pago, limites locais, cartões e uso de
cache não demonstram teto externo do request completo ou de dispatch incerto.
Não há verificador aceito de garantia externa nesta fase.

`invoice_preflight` rejeita **sempre** com `invoice_cap_unproven`, inclusive JSON
com booleanos `proven`, supostas assinaturas ou budgets. `authorize_real` e
`dispatch_real` não carregam credenciais, não recebem client HTTP e não despacham.
Não existe flag para contornar essa condição. Implementar a 7B não autoriza uma
quarta chamada paga e não altera a proibição histórica do quarto grant.

## Política versionada e revisão

`learning-os-7b-price-policy.json` é um snapshot **observado e não aprovado**.
A validade máxima é 86.400 segundos desde 23/10/2026 15:31:45 UTC, portanto até
24/10/2026 12:31:45 no horário de São Paulo. Política vencida não admite reserva.
Revisão humana deve nomear o revisor, UTC e hash exato de todos os dados do
snapshot, inclusive versão, expiração, fonte e hipóteses. Aprovação geral do
milestone não vale como revisão desses preços. Nenhuma revisão real foi criada.
Novo preço ou nova revisão exige versão nova; registros persistidos não aceitam
update/delete. Um booleano não é revisão.

O estimate usa UTF-8 bytes + 1.024 de allowance como **hipótese de admissão**, não
tokenização exata. Reserva input cheio mais pior cache write 1h, e output máximo
1.024, sem desconto de cache. Nos fixtures sintéticos com revisão e tributo zero,
o máximo de 2.560 bytes estima 47.616 micro-USD. Headroom de tributo conhecido é
incluído; se exceder 50.000, bloqueia, sem aumentar budget. Isso não prova invoice.

## Persistência e autorização individual

O único root de produção previsto é `.learning-os-m7-accounting/`, com anchor
adjacente `.learning-os-m7-accounting.identity.json`. Não depende do diretório de
estudo TEMP. Nenhum root real M7 foi inicializado nesta tarefa. Não há inicialização
automática: a API local exige intenção específica de criar o store de propostas;
ela não cria uma autorização nem uma reserva financiada.

O store reutiliza a tabela `kimi_reservations` existente, sem anexar/copiar ou
migrar os journals antigos. Verifica os três journals por hashes fixados e SQLite
read-only/immutable, com os grants consumidos e os registros correspondentes.
Exposição histórica estimada conservadora: 56.991 micro-USD, incluindo o hold
original não resolvido de 44.070. Nenhuma linha é reconciliada, liberada ou reprecificada.
A restrição histórica de incerteza/concurrency impede uma reserva nova enquanto
esse hold estiver não resolvido. Trocar de sessão, data ou TEMP não apaga o hold.

Identidade do ledger, identidade do arquivo, schema e estado lógico são vinculados
ao anchor. Cada commit possui checkpoint externo substituído atomicamente. Journal
ausente, substituído, truncado ou restaurado in-place sem seu checkpoint válido
falha fechado. Um crash entre commit SQLite e atualização do anchor bloqueia a
reabertura: não há reseal automático, reset ou reparo silencioso. Recuperação dessa
situação exige investigação futura; os bytes e a reserva são preservados.
Rollback malicioso simultâneo de todo estado/anchor por administrador local não
é uma propriedade provada por este mecanismo local.

`prepare_proposal` recebe um Harness real do supervisor, confere source closure,
binding v4 e estado atual, request/schema exatos e ID canônico autorizado. Vincula
sessão, exercício lógico/catalog ID, versão/hash/package da fonte, pacote de domínio,
request ID/state, SHA dos bytes serializados, ação, modelo/endpoint, snapshot de
preços, fingerprints, evidência financeira, expiração de até 300s e estimativa.
Não aceita estado ou maestria model-authored. Replays idênticos devolvem o mesmo
ticket; identidades conflitantes falham. Um ticket `proposed` não é um grant.

A aprovação/consumo exercitados por testes são APIs privadas restritas a fixtures
nomeados sob TEMP, com confirmação explícita por chamada sintética. Não estão
registradas na UI, no Hermes nem em launcher real. Reserve, ticket e audit têm
transações; concorrência permite um vencedor. Consumo ocorre antes do forwarding.
Restart após reserva/consumo converte em incerteza e não reenvia. Cancelamento ou
expiração antes da reserva não pode liberar consumo já ocorrido. Usage sem invoice
mantém o hold inteiro; estimativas não substituem o valor reservado pendente.

## Verificação e comandos seguros

`phase7b_certification` executa o inventário focado 7A inteiro, todos os unitários
anteriores e novos testes financeiros e Hermes/HTTPS local. Não se anuncia como
certificação completa das 101 etapas 6D. Usa `RunEvidence` da 7A, UUID por execução,
manifesto após os artefatos finais, selo e validação independente. Novos arquivos
de evidência e snapshots têm `-text` no Git para preservar bytes.

Reutilize os parâmetros `$paths7a` do guia 7A:

```powershell
& .\scripts\certify-learning-os-7b.ps1 @paths7a
```

O comando somente certifica e encerra. Consulta de prontidão apenas leitura:

```powershell
& $paths7a.CorePython -B -X utf8 -m learning_os.surface.m7_readiness
```

Nenhum comando dessa fase autoriza, inicializa accounting real, acessa keys ou
despacha requests reais. Nos testes, o runtime é o AIAgent instalado com gate e
forwarder existentes, nunca um loop falso. A composição financeira sintética
adiciona restrições e mantém também o accounting sintético original do transporte.

## Bloqueios e decisões futuras

7C não é liberada. Permanecem: teto externo de invoice não provado; snapshot
incompleto e sem revisão humana; hold histórico não resolvido; proibição do quarto
grant e ausência intencional de autorização/dispatch real M7. Não basta aceitar
risco local ou fornecer um booleano. Qualquer mudança nesses requisitos ou
reconciliação histórica exige decisão explícita separada. Nenhum teste pago é
proposto ou executado. As 102 discrepâncias históricas 6D permanecem preservadas,
sem serem convertidas em certificação nova.
